import { SITE } from "@aihot/industry/site";
import { useEffect } from "react";
import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/changelog";
import { loadOr404, withLang } from "../lib/api.server";
import { pageMeta } from "../lib/seo";
import { beijingWeekday } from "../lib/format";
import { localeAppPath, localeFromPath, useLocale } from "../lib/i18n";
import { copy } from "../lib/i18n/pages/changelog";
import { setChangelogSeen } from "../lib/local-state";
import { AsideCard, ReadingLayout } from "../components/ui/Page";
import { MissingEnglishNotice } from "../components/ui/ChineseNotice";
import { IconChevronRight } from "../components/icons";
import { Inline } from "../features/changelog/text";
import { MajorRelease } from "../features/changelog/MajorRelease";

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

interface Release {
  date: string;
  time: string;
  /**
   * Written by whoever adds the entry (`industry/changelog.json`), so it is not a closed set: a fixed
   * union rotted the moment 修复/扩充/精简 appeared — those dots rendered `class="… undefined"` (no colour)
   * and the sidebar could not filter them at all (measured 2026-10-05).
   */
  kind: string;
  title: string;
  body: string[];
  /** 仅中文接口带英文副本（英文接口直接返回英文字段，不带这篇文章的中文）。 */
  en?: { title: string; body: string[] };
  major?: boolean;
  /** 按发布顺序编号的站点版本（2.0.0 = 2026-10-24 重大更新），API 层注入。 */
  version?: string;
}

export async function loader({ request }: { request: Request }) {
  // 5xx 按约定报 503（并且不会被缓存成一个假的"没有更新"），而不是把加载器的异常抛成 500。
  const locale = localeFromPath(new URL(request.url).pathname);
  const data = await loadOr404<{ latestVersion: string; releases: Release[] }>(withLang("/api/site/changelog", locale), { signal: request.signal });
  // 类型筛选走查询参数而不是组件里的 state：这一页是读者会收藏、会互相转发的地址，
  // 「只看修复」必须在他把链接发出去之后仍然有效，也必须在不执行脚本的阅读器上可用。
  return { ...data, kind: new URL(request.url).searchParams.get("kind") };
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeFromPath(location.pathname);
  return pageMeta({
    title: copy[locale].metaTitle,
    description: copy[locale].metaDescription(SITE.name),
    path: "/changelog",
    image: "/og/pages/changelog.png",
    locale,
  });
}

/**
 * 本站的更新只有这五种类型（2026-10-13 把原先 11 种并到这里：扩充/新增→新增、变更/下线/精简/数据/体验→更新或优化）。
 * 认不出的类型仍然给一颗点，只是灰色——侧栏与正文的颜色不能依赖这张表是否齐全（`kind: string` 的注释记着那次事故）。
 */
const KIND_DOT: Record<string, string> = {
  更新: "bg-accent", Update: "bg-accent",
  新增: "bg-hot", Added: "bg-hot",
  优化: "bg-ok", Improved: "bg-ok",
  公告: "bg-amber", Notice: "bg-amber",
  修复: "bg-ink-2", Fix: "bg-ink-2",
  调整: "bg-ink-2", Adjusted: "bg-ink-2",
};
const kindDot = (kind: string) => KIND_DOT[kind] ?? "bg-ink-2";

function ReleaseBody({ lines }: { lines: string[] }) {
  const blocks: Array<string | string[]> = [];
  for (const line of lines) {
    const last = blocks.at(-1);
    if (!line.startsWith("- ")) blocks.push(line);
    else if (Array.isArray(last)) last.push(line.slice(2));
    else blocks.push([line.slice(2)]);
  }
  // `wrap-anywhere` is load-bearing, not decoration: a release note quotes real paths
  // (`packages/backend/src/reports/compose.ts:135`), which is one unbreakable Latin run. The bullet is a
  // flex child, so its `min-width: auto` was min-content — 364px on a 390px screen — and /changelog
  // scrolled sideways at 390px (scrollWidth 400 vs clientWidth 390). `overflow-wrap: anywhere` is the one
  // value that also shrinks min-content; `break-word` does not. Verified in the real browser at 390px.
  // The measure is the site's own token rather than 52em: at this 13.5px the old cap measured 47 Han
  // characters to a line, over the 42 the rest of the site's prose holds.
  const text = "measure mt-3 text-[14px] leading-[1.9] text-ink-3 wrap-anywhere sm:text-[15px]";
  return blocks.map((b, i) =>
    Array.isArray(b) ? (
      <ul key={i} className={`${text} space-y-1`}>
        {b.map((li, j) => (
          <li key={j} className="flex gap-2">
            <span className="mt-[11px] size-1 shrink-0 rounded-full bg-ink-4" aria-hidden="true" />
            <span>
              <Inline text={li} />
            </span>
          </li>
        ))}
      </ul>
    ) : (
      <p key={i} className={text}>
        <Inline text={b} />
      </p>
    ),
  );
}

export default function ChangelogPage() {
  const data = useLoaderData<typeof loader>();
  const locale = useLocale();
  const c = copy[locale];
  useEffect(() => setChangelogSeen(data.latestVersion), [data.latestVersion]);
  // The filter offers the kinds the file actually contains, newest first: adding a new kind to
  // `industry/changelog.json` then needs no code change to be colour-marked and filterable.
  // 没写 kind 的条目不进这张表：2026-11-05 起的一批条目漏了 kind 字段，不过滤的话 Set 里会
  // 混进一个 undefined，与手写的 null 一样落进下面 `k ?? "all"` 的键里，侧栏也跟着多出一颗
  // 同计数的「全部」假行。这类条目仍照常出现在时间线里（灰点，与「认不出的类型」同一口径），
  // 只是不设单独的类型行——补齐 kind 是数据侧的事，页面不该为它长出第二颗「全部」。
  const kinds = [...new Set(data.releases.map((r) => r.kind).filter((k): k is string => !!k))];
  const kind = data.kind && kinds.includes(data.kind) ? data.kind : null;
  // 一个已经不存在的类型（旧书签、别人转过来的老链接）不静默退回"全部"：那一屏看起来像"这一类没有更新"，
  // 而真相是这一类被并掉了。说清楚，并给回全部的路。
  const retired = data.kind && !kind ? data.kind : null;
  const groups = new Map<string, Release[]>();
  for (const r of data.releases) if (!kind || r.kind === kind) groups.set(r.date, [...(groups.get(r.date) ?? []), r]);
  // 每个重大更新（major）一张置顶专题卡，最新在最上；有时间线卡片有专属组件，其余按通用重大更新卡渲染。
  // Keep groups intact for month counts and stable date links.
  // 专题卡不跟着类型过滤走：`groups` 已按当前 kind 过滤，用它取 major 会让 3.0/2.0 卡在
  // `/changelog?kind=fix` 里消失、只剩固定的 1.0 卡。专题卡是版面骨架，永远从全量取。
  const majors = data.releases.filter(release => release.major);
  // Month → the newest date shown in it (the jump target) and how many entries it holds.
  const months = new Map<string, { first: string; count: number }>();
  for (const [date, releases] of groups) {
    const month = months.get(date.slice(0, 7)) ?? { first: date, count: 0 };
    month.count += releases.length;
    months.set(date.slice(0, 7), month);
  }

  const aside = (
    <>
      <AsideCard title={c.byKind} className="hidden lg:block">
        <nav aria-label={c.byKind} className="-mx-2 -mb-1">
          {[null, ...kinds].map((k) => (
            <Link
              key={k ?? "all"}
              to={k ? { search: `?kind=${encodeURIComponent(k)}` } : { search: "" }}
              aria-current={kind === k ? "page" : undefined}
              className={`flex w-full items-center gap-2.5 rounded-control px-2 py-2 text-left text-[13.5px] transition-colors ${kind === k ? "bg-bg-sunk font-medium text-ink dark:bg-bg-muted/60" : "text-ink-2 hover:bg-bg-sunk hover:text-ink"}`}
            >
              <span className={`size-1.5 rounded-full ${k ? kindDot(k) : "bg-ink-2"}`} aria-hidden="true" />
              <span className="flex-1">{k ? (c.kindLabels[k] ?? k) : c.all}</span>
              <span className="num text-[12px] text-ink-4">{k ? data.releases.filter((r) => r.kind === k).length : data.releases.length}</span>
            </Link>
          ))}
        </nav>
      </AsideCard>
      <AsideCard title={c.byMonth} className="hidden lg:block">
        <nav aria-label={c.byMonth} className="-mx-2 -mb-1">
          {[...months.entries()].map(([month, m]) => {
            const [y, mo] = month.split("-").map(Number) as [number, number];
            return (
              <a key={month} href={`#d-${m.first}`} className="flex items-center justify-between rounded-control px-2 py-2 text-[13.5px] text-ink-2 transition-colors hover:bg-bg-sunk hover:text-ink">
                {c.monthLabel(String(y), String(mo))}<span className="num text-[12px] text-ink-4">{c.monthCount(String(m.count))}</span>
              </a>
            );
          })}
        </nav>
      </AsideCard>
      <AsideCard title={c.feedbackTitle}>
        <p className="text-[13px] leading-[1.75] text-ink-3">{c.feedbackBody}</p>
        <Link to={localeAppPath("/feedback", locale)} prefetch="intent" className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">
          {c.feedbackCta} <IconChevronRight size={14} />
        </Link>
      </AsideCard>
    </>
  );

  return (
    <ReadingLayout aside={aside}>
      <header className="pb-6">
        <h1 className="text-[26px] font-bold leading-[1.3] text-ink">{c.headline}</h1>
        <p className="mt-2 text-[14px] text-ink-3">{c.intro}</p>
      </header>
      {/* 更新条目有英文版时渲染英文；只有中文页里缺英文的条目才标注。英文接口不再下发没有英文的条目。 */}
      {locale === "zh" && data.releases.some((r) => !r.en) && <MissingEnglishNotice className="mt-1" />}
      {/* 三个大版本的专题卡，固定 3.0 → 2.0 → 1.0（最新在最前）：3.0/2.0 来自 changelog 的
          major 条目（groups 本就按日期倒序），1.0 是建站回顾、时代开启点在站内首条，固定排最后。 */}
      {majors.map((major) => <div key={`${major.date}-${major.time}`} className="mb-6 scroll-mt-6"><MajorRelease date={major.date} time={major.time} /></div>)}
      <div className="mb-6 scroll-mt-6"><MajorRelease date="2026-10-01" time="22:40" /></div>
      {retired && (
        <p className="mb-5 rounded-control bg-bg-sunk px-4 py-3 text-[13px] leading-[1.7] text-ink-2">
          {c.retiredNotice(retired)}
        </p>
      )}
      <div className="space-y-4">
        {[...groups.entries()].map(([date, releases]) => {
          const remaining = releases.filter(release => !majors.includes(release));
          if (!remaining.length) return null;
          // 日期标题：中文沿用 dateHeading 的输出，词进字典（星期以 beijingWeekday 的中文输出为键）。
          const [y, m, d] = date.split("-").map(Number) as [number, number, number];
          const h = { label: c.dateLabel(String(y), String(m), String(d)), weekday: c.weekdayNames[beijingWeekday(date)] };
          return (
            <section key={date} id={`d-${date}`} className="scroll-mt-6 space-y-4">
              <div className="card px-5 sm:px-7">
              <h2 className="flex items-baseline gap-3 border-b border-line-soft py-5">
                <time dateTime={date} className="text-[20px] font-bold text-ink sm:text-[22px]">
                  {h.label}
                </time>
                <span className="text-[12px] text-ink-4">{h.weekday}</span>
              </h2>
              <ol>
                {remaining.map((r) => (
                  // key 里带上 version（API 按发布顺序注入的序号）：数据里存在整条重复的条目
                  // （2026-11-15 17:40「后台读超时再试一次」逐字写了两遍，只有 6.0.4/6.0.5 之分），
                  // date+time+title 撞车，React 报 duplicate key。去重是数据侧的决定，页面先保证键唯一。
                  <li key={`${r.date}-${r.time}-${r.title}-${r.version ?? ""}`} className="grid gap-x-8 gap-y-3 border-b border-line-soft py-6 last:border-b-0 sm:grid-cols-[88px_minmax(0,1fr)]">
                    <div className="flex items-center gap-3 sm:block">
                      <span className="mono block text-[12.5px] text-ink-3">{r.time}</span>
                      <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-4 sm:mt-1.5">
                        <span className={`size-1.5 rounded-full ${kindDot(r.kind)}`} aria-hidden="true" />
                        {c.kindLabels[r.kind] ?? r.kind}
                      </span>
                    </div>
                    <article className="min-w-0 sm:border-l sm:border-line sm:pl-8">
                      <h3 className="text-[16px] font-bold leading-[1.5] text-ink sm:text-[17px]">
                        {r.title}
                        {r.version && <span className="mono ml-2 align-middle text-[12px] font-normal text-ink-4">v{r.version}</span>}
                      </h3>
                      <ReleaseBody lines={r.body} />
                    </article>
                  </li>
                ))}
              </ol>
              </div>
            </section>
          );
        })}
      </div>
    </ReadingLayout>
  );
}
