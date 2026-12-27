import { useMemo } from "react";
import { data as routeData, Link, useLoaderData, useNavigation, useSearchParams } from "react-router";
import type { Route } from "./+types/all";
import type { PoolResponse } from "@aihot/contracts/site";
import { isCategoryKey, isChannelKey } from "@aihot/contracts/taxonomy";
import { beijingDate, isDay, isMonth } from "@aihot/contracts/time";
import { loadOr404, queryString, SSR_BUDGET_MS, withLang } from "../lib/api.server";
import { collectionPageLd, listPath, pageMeta } from "../lib/seo";
import { localeAppPath, localeFromPath, useLocale } from "../lib/i18n";
import { copy } from "../lib/i18n/pages/all";
import { CategoryTabs, SearchField } from "../features/feed/Filters";
import { PillTabs } from "../components/ui/Tabs";
import { Pagination } from "../features/feed/DayList";
import { InfiniteDayList } from "../features/feed/InfiniteDayList";
import { DateCalendar, type CalendarDay } from "../features/calendar/DateCalendar";
import { beijingTime, todayOf } from "../lib/format";
import { EmptyState } from "../components/ui/Page";
import { RingMark } from "../components/Logo";
import { useLivePublicData } from "../lib/use-live-public-data";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const channelParam = url.searchParams.get("channel") ?? "all";
  const categoryParam = url.searchParams.get("category");
  const channel = isChannelKey(channelParam) ? channelParam : "all";
  // 分类键是词表里那七个之一。写错的、或已经被删掉的键（`geoedu` 于 2026-10-09 删除）以前会被**静默忽略**：
  // 页面照常显示 40 张无过滤的卡片，翻页链接还带着那个不存在的键；而 `/api/v1/items?category=…` 回 400、
  // `/feed/category/<key>.xml` 回 404——同一个参数在三个出口三种说法（2026-10-11 评审波实测）。
  if (categoryParam && !isCategoryKey(categoryParam)) throw new Response("Not found", { status: 404 });
  const category = categoryParam && isCategoryKey(categoryParam) ? categoryParam : null;
  const tag = url.searchParams.get("tag")?.trim() || null;
  const q = url.searchParams.get("q")?.trim().slice(0, 200) || null;
  const tab = url.searchParams.get("tab") === "relevance" ? "relevance" : null;
  // 日历选的那一天，以及日历正看着的那一个月。两个都按上面 `category` 那条规矩办：认不出来就 404，
  // 不安静地当成"没有筛选"——否则读者点 3 月却看到 10 月的卡片，比报错更难查。
  const dateParam = url.searchParams.get("date");
  if (dateParam && !isDay(dateParam)) throw new Response("Not found", { status: 404 });
  const date = dateParam && isDay(dateParam) ? dateParam : null;
  const monthParam = url.searchParams.get("month");
  if (monthParam && !isMonth(monthParam)) throw new Response("Not found", { status: 404 });
  const month = (monthParam && isMonth(monthParam) ? monthParam : null) ?? date?.slice(0, 7) ?? beijingDate(Date.now()).slice(0, 7);
  // Legacy deep-paging parameters (deep, anchorAt) still open a normal page.
  const page = Math.min(Math.max(Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 1), 50);
  const locale = localeFromPath(url.pathname);
  const [data, calendar] = await Promise.all([
    loadOr404<PoolResponse>(
      withLang(`/api/site/pool${queryString({ channel: channel === "all" ? null : channel, category, tag, q, tab, page: page > 1 ? page : null, date })}`, locale),
      // 排队页跟着这一页的语言：`/en/all` 的搜索撞上 503 不能被送到中文繁忙页。redirect() 收的是
      // 应用路径（React Router 自己拼 basename），所以 /en 前缀留在这里，不是 publicPath。
      // 收录池是这一页的主数据（首页那边才是配菜）：按首屏预算等它，别让 1.5 秒的配菜预算
      // 把一次冷读判成「暂时不可用」。
      { signal: request.signal, busyRedirect: locale === "en" ? "/en/all/search-busy" : "/all/search-busy", budgetMs: SSR_BUDGET_MS },
    ),
    // 日历的数据必须跟着这一屏的筛选走：卡片数的是"这些条件下哪几天有东西"，
    // 拿全站的条数去解释一份分类筛选下面的空列表，就是给同一个事实两个答案
    // （2026-10-11 上线当天实测：`/all?category=histgeo&date=2026-01-15` 卡片说 4 条、列表 0 条）。
    // 搜索页整张不画：搜索结果问的是"哪些条目含这个词"，与"哪几天有内容"不是一个问题。
    // 拿不到也不画——一张"本月 0 条"的空卡排在满屏结果上面，比没有卡更糟。
    q ? null
      : loadOr404<{ month: string; days: CalendarDay[] }>(
          withLang(`/api/site/calendar${queryString({ month, channel: channel === "all" ? null : channel, category, tag })}`, locale),
          { signal: request.signal },
        ).catch(() => null),
  ]);
  // 缓存与索引策略跟着「这一页会不会变」走（2026-11-05 深夜现场：SemrushBot 按
  // `/all?category=…&date=…&month=…&tag=…` 的笛卡尔积逐个爬，每个组合都是一次冷 SSR + 日历查询，
  // 把 891MB 的机器压到首页 8 秒）。历史日期是死内容，给一天；今天与无日期给 5 分钟（读者重复打开应当命中边缘缓存）。
  const today = beijingDate(Date.now());
  const past = Boolean(date && date < today);
  const cache = past
    ? "public, max-age=0, s-maxage=86400, stale-while-revalidate=600"
    : "public, max-age=0, s-maxage=300, stale-while-revalidate=60";
  const headers: Record<string, string> = { "Cache-Control": cache };
  // 组合筛选页不放进搜索引擎的索引：它们对读者有用，对索引只是同一批条目的一万种切法。
  if ((category || tag || date || q) && page === 1) headers["X-Robots-Tag"] = "noindex, follow";
  return routeData({ data, calendar, date, month }, { headers });
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeFromPath(location.pathname);
  const c = copy[locale];
  const f = loaderData?.data.filters;
  const q = f?.q;
  const page = loaderData?.data.page ?? 1;
  return pageMeta({
    // The <h1> says `#tag` when a tag filtered the list (line 74); the tab title did not, so a tag page
    // announced itself as 「全部地理动态」 to tabs and search engines alike (real-browser pass, 2026-10-04).
    title: q ? c.searchTitle(q) : f?.tag ? c.tagTitle(f.tag) : c.title,
    description: c.metaDescription,
    path: listPath("/all", { channel: f && f.channel !== "all" ? f.channel : null, category: f?.category, tag: f?.tag, q, tab: f?.tab === "relevance" ? "relevance" : null, page: page > 1 ? page : null, date: loaderData?.date ?? null }),
    image: "/og/pages/all.png",
    noindex: !!q,
    locale,
    jsonLd: page === 1 && loaderData
      ? collectionPageLd({
          name: q ? c.searchTitle(q) : c.title,
          description: c.metaDescription,
          path: listPath("/all", { channel: f && f.channel !== "all" ? f.channel : null, category: f?.category, tag: f?.tag }),
          locale,
          items: loaderData.data.items.slice(0, 20).map((it) => ({ name: it.title, path: `/items/${it.id}` })),
        })
      : undefined,
  });
}

function pageHref(params: URLSearchParams, page: number, locale: "zh" | "en") {
  const sp = new URLSearchParams(params);
  sp.delete("deep");
  sp.delete("anchorAt");
  sp.delete("search");
  if (page <= 1) sp.delete("page");
  else sp.set("page", String(page));
  const s = sp.toString();
  // noscript 分页的去处也随页面语言：/en/all 的无脚本读者不能被翻到中文列表。
  const base = localeAppPath("/all", locale);
  return s ? `${base}?${s}` : base;
}

export default function AllPage() {
  const { data: initial, calendar: initialCalendar, date, month } = useLoaderData<typeof loader>();
  const locale = useLocale();
  const c = copy[locale];
  const [params] = useSearchParams();
  const bundle = useMemo(() => [initial, initialCalendar] as const, [initial, initialCalendar]);
  const calendarParams = new URLSearchParams({ month });
  if (initial.filters.channel !== "all") calendarParams.set("channel", initial.filters.channel);
  if (initial.filters.category) calendarParams.set("category", initial.filters.category);
  if (initial.filters.tag) calendarParams.set("tag", initial.filters.tag);
  // 轮询也是 /en 的一路数据：不带上语言，60 秒后这一屏会静默变回中文投影。
  if (locale === "en") calendarParams.set("lang", "en");
  const poolParams = new URLSearchParams(params);
  if (locale === "en") poolParams.set("lang", "en");
  const [data, calendar] = useLivePublicData(bundle, initial.page === 1 && !initial.filters.q && !date
    ? [`/api/site/pool?${poolParams}`, `/api/site/calendar?${calendarParams}`] : null);
  const navigation = useNavigation();
  const f = data.filters;
  const busy = navigation.state === "loading" && navigation.location?.pathname === "/all";
  // 搜索表单带过去的筛选里**故意没有 `date`**：搜索问的是"哪些条目含这个词"，把它锁在已选的那一天里
  // 会让读者以为搜索坏了，而搜索页又不画日历（没有可反悔的入口）。所以从日期页发起搜索＝回到全部日期。
  const keep = { channel: f.channel === "all" ? null : f.channel, category: f.category, tag: f.tag };
  // 触底追加时用的查询串：与这一屏的 loader 同参数（去掉 page / deep / anchorAt / search）。
  const listQuery = (() => {
    const sp = new URLSearchParams(params);
    sp.delete("page");
    sp.delete("deep");
    sp.delete("anchorAt");
    sp.delete("search");
    // 触底续读同样要英文投影，否则往下滚几屏又变成中文标题。
    if (locale === "en") sp.set("lang", "en");
    return sp.toString();
  })();
  // 日历的两种走法：点某一天 = 带着当前筛选去看那一天；换月份 = 只看那一月的日历，不留在旧的那一天上。
  const listHref = (over: Record<string, string | null>) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries({ channel: f.channel === "all" ? null : f.channel, category: f.category, tag: f.tag, date, month, ...over })) {
      if (v) sp.set(k, v);
    }
    const q = sp.toString();
    // 日历与"看全部日期"的去处随页面语言带前缀（locale 由页面传入 DateCalendar 的 href 闭包）。
    const base = localeAppPath("/all", locale);
    return q ? `${base}?${q}` : base;
  };
  const dayHref = (d: string) => listHref({ date: d, month: d.slice(0, 7) });
  const monthHref = (m: string) => listHref({ date: null, month: m });
  // 日期的界面写法随语言走：中文「2026 年 2 月 3 日」，英文「February 3, 2026」；词在字典里（copy.dayLabel）。
  const cnDate = (d: string) => c.dayLabel(String(Number(d.slice(0, 4))), String(Number(d.slice(5, 7))), String(Number(d.slice(8, 10))));
  const searchTabHref = (tab: "time" | "relevance") => {
    const sp = new URLSearchParams(params);
    sp.delete("page");
    if (tab === "relevance") sp.set("tab", "relevance");
    else sp.delete("tab");
    // 排序切换片与空态里的「试试相关度」都走这里：/en/all 的搜索结果不能被带回中文列表。
    return `${localeAppPath("/all", locale)}?${sp}`;
  };
  const title = f.q ? c.searchTitle(f.q) : f.tag ? c.tagTitle(f.tag) : null;
  // The same clock the rest of the site prints times with (`/hot` shows 16:31 for this same concept);
  // `toLocaleTimeString("zh-CN")` rendered it as 下午04:31 here and nowhere else.
  const updated = beijingTime(data.freshness);

  return (
    <div className="pb-6">
      {/* Desktop, as on 精选: the title, then one filter row with the search field aligned on the right. */}
      <div className="hidden lg:block">
        <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{title ?? c.title}</h1>
        <div className="mb-5 mt-4 flex items-center justify-between gap-4">
          <CategoryTabs base="/all" category={f.category} channel={f.channel} layoutId="all-cat-desk" className="min-w-0" />
          <SearchField variant="track" defaultValue={f.q ?? ""} keep={keep} />
        </div>
      </div>

      {/* Phones: title with today's count, the search bar, then the same filter row as 精选. */}
      <div className="lg:hidden">
        <div className="flex items-baseline justify-between pb-3 pt-5">
          <h1 className="text-[22px] font-bold text-ink">{title ?? c.title}</h1>
          {!f.q && (
            <span className="text-[12.5px] text-ink-4">
              {c.todayPre}
              <span className="num">{data.todayCount}</span>
              {c.todayPost(data.todayCount)}
            </span>
          )}
        </div>
        <SearchField variant="bar" defaultValue={f.q ?? ""} keep={keep} autoFocus={params.get("search") === "1"} />
        {/* 2026-11-04 站长退回：这条品牌+切换行把日历挤到了第二屏，手机上"全部"那一屏
            原本就是标题 → 搜索 → 分类 → 月历。切换只留在首页那一屏（两段本来就是同一个列表表面），
            这里不再重复一遍。 */}
        <div className="-mx-4 mt-3 border-b border-line-soft px-4 pb-3">
          <CategoryTabs base="/all" category={f.category} channel={f.channel} layoutId="all-cat-mobile" size="sm" className="min-w-0" />
        </div>
      </div>

      {f.q && (
        <div className="mb-3 mt-3 flex flex-wrap items-center justify-between gap-2 lg:mt-0">
          <PillTabs
            size="xs"
            layoutId="all-search-sort"
            label={c.searchSortLabel}
            active={f.tab}
            items={(["time", "relevance"] as const).map((t) => ({ key: t, label: t === "time" ? c.sortTime : c.sortRelevance, to: searchTabHref(t) }))}
          />
          <span className="text-[12px] text-ink-4">
            {c.foundPre}
            <span className="num">{data.total >= 2000 ? "2000+" : data.total}</span>
            {c.foundMid(data.total)}
            <span className="num">{updated}</span>
          </span>
        </div>
      )}

      {calendar && (
        <DateCalendar className="mb-4" month={month} days={calendar.days} selected={date} today={todayOf(data.generatedAt)} dayHref={dayHref} monthHref={monthHref} />
      )}
      {date && (
        <p className="-mt-1 mb-3 text-[12px] text-ink-4">
          {c.viewingDayPre}
          {cnDate(date)}
          {c.viewingDayPost}
          <Link to={listHref({ date: null, month: null })} className="ml-1 inline-flex min-h-9 items-center font-medium text-accent hover:underline">{c.viewAllDates}</Link>
        </p>
      )}

      {/* A section heading for the list itself. The cards are <h3>, and on every other board the level
          above them is a real section title ("精选", "最新"); here the page title <h1> sat straight on
          top of <h3>, which Lighthouse reads as a skipped level (the heading-order audit) and a screen
          reader reading by headings reads as "no list section". Hidden, because the design has no label
          at this spot — the page title above already says what the list is. */}
      {/* 读取层已经投影过英文字段；只有这一屏真有条目回退中文时才说这一句。中文页永不渲染。 */}
      {locale === "en" && data.items.some((item) => item.textLocale !== "en") && <p className={`text-[12.5px] text-ink-4 mt-1`}>{c.chineseNotice}</p>}

      <h2 className="sr-only">{f.q ? c.listHeadingSearch : c.listHeadingAll}</h2>
      <div className={`transition-opacity duration-200 ${busy ? "opacity-50" : ""}`}>
        {data.items.length === 0 ? (
          <div className="mt-2 lg:card">
            <EmptyState
              title={c.emptyTitle}
              action={
                f.q && f.tab === "time" ? (
                  <Link to={searchTabHref("relevance")} className="text-[13px] font-medium text-accent hover:underline">
                    {c.emptyTryRelevance}
                  </Link>
                ) : undefined
              }
            >
              {f.q ? c.emptySearch : date ? c.emptyDay : c.emptyDefault}
            </EmptyState>
          </div>
        ) : (
          // 2026-11-04：站长要求"像精选页一样一直往下拉"，分页器换成触底自动续。
          // 首屏仍是 SSG/SSR 出来的这一页，追加只在浏览器里发生；<noscript> 里保留分页链接。
          // key 绑在查询串上：客户端路由换 q/分类/日期时组件会被重新挂载，
          // 不能把上一屏的条目留在 state 里——2026-11-23 验收里 /en/all?q=earthquake
          // 页头写 Found 1、列表还画着上一屏的 2 张卡，就是这份残留。
          <InfiniteDayList
            key={listQuery}
            initialItems={data.items}
            initialPage={data.page}
            pageCount={data.pageCount}
            query={listQuery}
            today={todayOf(data.generatedAt)}
            todayCount={f.q ? null : data.todayCount}
            showTags
          />
        )}
      </div>
      <noscript>
        <Pagination page={data.page} pageCount={data.pageCount} href={(p) => pageHref(params, p, locale)} />
        {data.page >= 50 && <p className="mt-4 text-center text-[12px] text-ink-4">{calendar ? c.pageCapWithCalendar : c.pageCapWithoutCalendar}</p>}
      </noscript>
    </div>
  );
}

export function SearchBusy() {
  // 这个导出已无调用点（忙碌页已迁到 routes/search-busy.tsx）；保留时也按页面语言折算去处，
  // 免得日后有人复用时把 /en 读者送去中文列表。
  const locale = useLocale();
  const c = copy[locale];
  return (
    <div className="mx-auto max-w-sm py-24 text-center">
      <RingMark className="mx-auto mb-5 size-10 text-accent" spinning />
      <h1 className="text-[20px] font-bold text-ink">{c.busyTitle}</h1>
      <p className="mt-2 text-[14px] leading-relaxed text-ink-3">{c.busyBody}</p>
      <div className="mt-6 flex justify-center gap-2.5">
        <Link to={localeAppPath("/all", locale)} className="inline-flex h-9 items-center rounded-full bg-accent px-4 text-[13.5px] font-medium text-accent-contrast hover:bg-accent-ink">{c.busyBrowseAll}</Link>
        <Link to={localeAppPath("/", locale)} reloadDocument className="inline-flex h-9 items-center rounded-full border border-line-strong bg-surface px-4 text-[13.5px] text-ink-2 hover:border-ink-4">{c.busyBackSelected}</Link>
      </div>
    </div>
  );
}

// React Router 只把 loader 的头当成「建议」：没有这个导出时，服务端的公共读缓存判定看到的是空头，
// 于是所有页面（包括历史日期）都退回 `private, no-store`。这里把 loader 算好的那份原样交出去。
export const headers: Route.HeadersFunction = ({ loaderHeaders }) => {
  const out: Record<string, string> = {};
  for (const name of ["Cache-Control", "X-Robots-Tag"]) {
    const value = loaderHeaders.get(name);
    if (value) out[name] = value;
  }
  return out;
};
