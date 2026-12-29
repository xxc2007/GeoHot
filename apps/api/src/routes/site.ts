import { PublicReadBusyError } from "@aihot/backend/publication/read-budget";
// First-party site API (/api/site/*). Not public, not versioned, never called /api/v2.
// Reads through the same public read layer as v1; no cookies are read or set.
import { FEATURES } from "@aihot/industry/features";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ARTICLE_ID_PATTERN, isCategoryKey, isChannelKey, type CategoryKey, type ChannelKey } from "@aihot/contracts/taxonomy";
import { InvalidCursorError } from "@aihot/backend/lib/cursor";
import { exportMarkdown, loadItemDetail, siteItemDetail } from "@aihot/backend/publication/detail";
import { loadPool, SearchBusyError } from "@aihot/backend/publication/pool";
import { monthMarks } from "@aihot/backend/publication/calendar";
import { beijingDate, isDay, isMonth } from "@aihot/contracts/time";
import { loadTimeline } from "@aihot/backend/publication/timeline";
import { loadStoryFollowups } from "@aihot/backend/publication/followups";
import { loadDevelopments, loadGroupReports } from "@aihot/backend/publication/groups";
import { loadTopicTags } from "@aihot/backend/publication/topics";
import { loadHotStrip } from "@aihot/backend/events/hot-read";
import { changelogForLang, loadChangelog, siteMeta, withVersionNumbers } from "@aihot/backend/site/meta";
import { loadMakerAvatar } from "@aihot/backend/site/contact";
import { loadSiteStats } from "@aihot/backend/site/stats";
import { itemAvailability } from "@aihot/backend/publication/availability";
import { listTopicSummariesFor, loadTopicPage, topicGroups } from "@aihot/backend/publication/topics";
import { registerFeedback } from "./feedback.ts";

import { listStoryArchive, loadHot, loadStoryDetail, resolveStory } from "@aihot/backend/publication/stories";
import { listReports, loadReport, reportNavigation, loadReportNavigation, loadReportMonth, type ReportKind } from "@aihot/backend/publication/reports";
import type { SiteLang } from "@aihot/contracts/site";
import { isSiteLang } from "@aihot/backend/publication/english-policy";
import { loadSiteCodexResetPage, loadSiteCodexResetDay } from "@aihot/backend/publication/monitor";
import { codexResetVersion } from "@aihot/backend/monitor/read";
import { cached } from "@aihot/backend/lib/cache";
import { MicroCache } from "@aihot/backend/lib/micro-cache";
import { onPublicationPurge } from "@aihot/backend/publication/cache-purge";
import { rm } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { readPoolSnapshot, writePoolSnapshot } from "../pool-snapshot.ts";
import { looseQuery, sendJsonWithEtag, sendProblem } from "../http/respond.ts";

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

const codexVersion = cached(() => codexResetVersion(), { freshMs: 5_000, maxStaleMs: 5_000 });

class BadRequest extends Error {}

/**
 * Cache until the earliest pending release in scope (an absolute deadline shared with any proxy or CDN in
 * front). The header itself is the caller's to send — `sendJsonWithEtag` writes `Cache-Control` from the
 * value this returns, so setting it here too only ever left a branch (`no-cache`) that no reader saw.
 */
export function cacheUntil(reply: FastifyReply, defaultSeconds: number, refreshAt: string | null, now = Date.now()) {
  let seconds = defaultSeconds;
  if (refreshAt) seconds = Math.max(0, Math.min(seconds, Math.floor((Date.parse(refreshAt) - now) / 1000)));
  reply.header("X-Accel-Expires", `@${Math.floor(now / 1000) + seconds}`);
  return seconds > 0 ? `public, max-age=${seconds}, s-maxage=${seconds}` : "no-cache";
}

// 2026-11-08：首页时间线在收据锁排队时会读到 2 秒以上、严重时直接 503。读者不该等后台干活，
// 所以把最近一次成功的时间线留十分钟：真读不出来就把上一次的给读者（带 x-aihot-stale 标记），
// 页面至少是「几分钟前的首页」，而不是空白或错误页。
const POOL_STALE_MS = 30 * 60_000;
const poolStale = new Map<string, { body: unknown; at: number }>();
// 2026-11-08：列表页每次冷读都要 Postgres 算一遍（实测 0.6–1.1 秒，其中 2.7 万行扫描 + 每行一次
// readiness 探针）。同一页在 45 秒内被重复打开是常态（读者回退、手机切页、爬虫按分类组合走），
// 而列表在 45 秒内几乎不会变。所以给自己留一份：45 秒内直出，3 分钟内先给旧的再后台刷新，
// 键数封顶 80 个（翻页与筛选的组合再多也不会把内存吃掉）。
// 2026-11-15：这一屏的取数在主库上要几十秒（'WITH listed …' 是 2.7 亿行 publications 上的
// 相关子查询）。原来 45 秒就过期、3 分钟就当陈旧，等于让一台只有 ~250 IOPS 的机器不停重算，
// 后台一开就雪崩（io.full=99、首页 503）。改成 5 分钟新鲜、30 分钟可用：读者看到的仍是
// 当天内容，机器不再自我加压。
const POOL_FRESH_MS = 5 * 60_000;
const POOL_SERVE_MS = 30 * 60_000;
const poolCache = new MicroCache<{ data: Awaited<ReturnType<typeof loadPool>> }>({
  freshMs: POOL_FRESH_MS,
  staleMs: POOL_SERVE_MS,
  maxEntries: 80,
});
const poolRefreshing = new Set<string>();

/**
 * 把一页收录池写进「落盘底稿」并在后台刷新。
 *
 * 2026-11-14：重启之后第一个手机读者会看到「正在取收录池…」——内存里的两份（45 秒 / 3 分钟）
 * 是空的，冷查询在主库忙时要几十秒。底稿按 key 落在 `.data/pool-snapshot/`，进程起来后
 * 第一次请求就能直出，页面上不会再出现那句加载字样。
 */
function refreshPool(key: string, args: Parameters<typeof loadPool>[0]): void {
  if (poolRefreshing.has(key)) return;
  poolRefreshing.add(key);
  void loadPool(args)
    .then((fresh) => {
      poolCache.write(key, { data: fresh });
      poolStale.set(key, { body: fresh, at: Date.now() });
      void writePoolSnapshot(key, fresh);
    })
    .catch(() => {})
    .finally(() => poolRefreshing.delete(key));
}
const TIMELINE_STALE_MS = 10 * 60_000;
const timelineStale = new Map<string, { body: unknown; at: number }>();
const timelineRefreshing = new Set<string>();

/**
 * 后台换一份新的时间线。
 *
 * 读者手上那一份已经交出去了（内存或落盘底稿），这一步只负责把下一份准备好：
 * 成功就同时更新内存与落盘，失败就什么都不做——绝不能让后台刷新把响应拖住。
 */
function refreshTimeline(key: string, filters: FilterParams, cursor: string | null, limit: number, unfiltered: boolean): void {
  if (timelineRefreshing.has(key)) return;
  timelineRefreshing.add(key);
  void loadTimeline({ ...filters, cursor, limit })
    .then((fresh) => {
      const body = { ...fresh, hot: null, hotAsOf: null, generatedAt: new Date().toISOString() };
      timelineStale.set(key, { body, at: Date.now() });
      void writePoolSnapshot(`tl:${key}`, fresh);
    })
    .catch(() => {})
    .finally(() => timelineRefreshing.delete(key));
}

export function siteHandler(fn: Handler): Handler {
  return async (req, reply) => {
    const startedAt = performance.now();
    try {
      return await fn(req, reply);
    } catch (error) {
      if (error instanceof BadRequest) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: error.message });
      if (error instanceof InvalidCursorError) return sendProblem(req, reply, { status: 400, code: "invalid_cursor", detail: error.message });
      if (error instanceof SearchBusyError || error instanceof PublicReadBusyError) {
        // 2026-11-04：这一类 503 以前不写日志（只有兜底那一条才有），于是"读者到底为什么被拒"
        // 全靠猜。现在每次拒绝都留一行 warn，带上是哪个出口、等了几毫秒、retryAfter 多少。
        req.log.warn(
          { path: req.url.split("?")[0], ms: Math.round(performance.now() - startedAt), kind: error.constructor.name, retryAfter: error.retryAfter },
          "public read rejected",
        );
        // 搜索排队与「列表本身读不出来」是两件事，两者同为 503 但前端要分得开：
        // 只有 search_busy 才该被跳成「搜索有点忙」，列表失败不该说成搜索（2026-11-05）。
        const searchBusy = error instanceof SearchBusyError;
        return sendProblem(req, reply, {
          status: 503,
          code: searchBusy ? "search_busy" : "read_busy",
          detail: searchBusy ? "search busy" : "read busy",
          retryAfter: error.retryAfter,
        });
      }
      req.log.error({ err: error, path: req.url.split("?")[0] }, "site api error");
      return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "temporarily unavailable", retryAfter: 10 });
    }
  };
}

export interface FilterParams {
  channel: ChannelKey;
  category: CategoryKey | null;
  tag: string | null;
  topic: string | null;
  topicTags: string[] | null;
  /** 显式 `?lang=en`，缺省 zh；非法值 400（不用 Accept-Language，共享缓存不会被串味）。 */
  lang: SiteLang;
}

/** 站点读取语言：只认 `lang=zh|en`，其他值 400 点名。 */
export function parseLang(q: Record<string, string>): SiteLang {
  const raw = q.lang ?? "zh";
  if (!isSiteLang(raw)) throw new BadRequest("invalid lang");
  return raw;
}

export async function parseFilters(q: Record<string, string>): Promise<FilterParams> {
  const lang = parseLang(q);
  const channel = q.channel ?? "all";
  if (!isChannelKey(channel)) throw new BadRequest("invalid channel");
  const category = q.category ?? null;
  if (category !== null && !isCategoryKey(category)) throw new BadRequest("invalid category");
  const tag = q.tag?.trim() ? q.tag.trim().slice(0, 60) : null;
  // tag 早就截到 60，topic 却原样透传给 loadTopicTags：`?topic=` 能带 8KB 直接进 DB 查询。
  const rawTopic = q.topic?.trim() || null;
  if (rawTopic && rawTopic.length > 60) throw new BadRequest("invalid topic");
  const topic = rawTopic;
  let topicTags: string[] | null = null;
  if (topic) {
    topicTags = await loadTopicTags(topic);
    if (!topicTags) throw new BadRequest("unknown topic");
  }
  return { channel, category: category as CategoryKey | null, tag, topic, topicTags, lang };
}

export function registerSite(app: FastifyInstance) {
  // 2026-11-16 hotfix: when the repair script (or admin review) pulls an article from public or restores
  // one, the in-process list caches and the on-disk snapshots must drop the old response immediately —
  // otherwise the ordinary /items/:id URL keeps serving the polluted page for up to s-maxage.
  onPublicationPurge(() => {
    poolCache.clear();
    poolStale.clear();
    timelineStale.clear();
    void rm(path.join(config.dataDir, "pool-snapshot"), { recursive: true, force: true }).catch(() => {});
  });

  app.get("/api/site/meta", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, siteMeta(), { etagPrefix: "meta", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  // Public event archive (/stories): paginated, cached 5 minutes in-process and at the edge.
  app.get("/api/site/stories-archive", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const lang = parseLang(q);
    const page = Number(q.page);
    if (q.page !== undefined && (!/^\d+$/.test(q.page) || page < 1 || page > 400)) throw new BadRequest("invalid page");
    const data = await listStoryArchive({ page: page || 1, pageSize: 30, lang });
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "stories-archive", cacheControl: "public, max-age=60, s-maxage=300, stale-while-revalidate=600" });
  }));

  if (FEATURES.codexResetMonitor) registerCodexReset(app);

  app.get("/api/site/timeline", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = await parseFilters(q);
    const lang = filters.lang;
    // 40 is the ceiling the loader already allowed; showing 20 of 53 curated items left the first screen
    // half empty for no reason (measured 2026-10-03: +12 KB raw / +6 KB gzip on the SSR payload).
    const limit = Math.min(Math.max(Number(q.limit) || 40, 1), 40);
    const unfiltered = filters.channel === "all" && !filters.category && !filters.tag && !filters.topic && !q.cursor;
    const staleKey = JSON.stringify({ ...filters, cursor: q.cursor || null, limit });
    let data: Awaited<ReturnType<typeof loadTimeline>>;
    let strip: Awaited<ReturnType<typeof loadHotStrip>> | null;
    // 进程刚起来时内存里什么都没有，而主库在流水线满载时算这一屏要十几秒（2026-11-14 实测冷 13.9 s，
    // 最坏 120 s）。落盘底稿在 pool 上已经证明能把这一屏从「等数据库」变成「读本地文件」，
    // 时间线照同一套来：先看看盘上有没有上一份，有就直出并后台换新的。
    if (!timelineStale.has(staleKey)) {
      const snapshot = await readPoolSnapshot<Awaited<ReturnType<typeof loadTimeline>>>(`tl:${staleKey}`);
      if (snapshot) {
        const body = { ...snapshot.body, hot: null, hotAsOf: null, generatedAt: new Date(snapshot.at).toISOString() };
        timelineStale.set(staleKey, { body, at: snapshot.at });
        refreshTimeline(staleKey, filters, q.cursor || null, limit, unfiltered);
        reply.header("x-aihot-cache", "snapshot");
        return sendJsonWithEtag(req, reply, body, { etagPrefix: "tl-snapshot", cacheControl: "public, max-age=30, s-maxage=30" });
      }
    }
    try {
      [data, strip] = await Promise.all([
        loadTimeline({ ...filters, cursor: q.cursor || null, limit }),
        // 热度条是首页的「配菜」，时间线才是正文。原先它在 Promise.all 里与时间线同权：热度条那几条读
        // 不过闸、也没有 statement_timeout（events/hot-read.ts 直接走裸 sql），只要它慢，整个
        // /api/site/timeline 就跟着慢，而 SSR 3.5 秒就放弃了——时间线明明早算完，读者拿到的还是 503。
        // 这里把它降成 best-effort：只吞「这一次读没抢到」那一类，其它错误至少留一行日志，
        // 不把编程错误也静默掉。读不出来就少一条热度条（页面本来就支持 hot=null）。
        unfiltered ? loadHotStrip(lang).catch((error: unknown) => {
          const code = (error as { code?: string } | undefined)?.code;
          if (!(error instanceof PublicReadBusyError) && code !== "57014" && code !== "55P03") {
            console.warn(JSON.stringify({
              level: "warn",
              msg: "hot strip failed",
              route: "/api/site/timeline",
              error: String((error as Error)?.message ?? error).slice(0, 300),
            }));
          }
          return null;
        }) : null,
      ]);
    } catch (error) {
      const hit = timelineStale.get(staleKey);
      if (hit && Date.now() - hit.at <= TIMELINE_STALE_MS) {
        reply.header("Retry-After", "2");
        reply.header("x-aihot-stale", "1");
        return sendJsonWithEtag(req, reply, hit.body, { etagPrefix: "tl-stale", cacheControl: "public, max-age=15, s-maxage=30, stale-while-revalidate=300" });
      }
      const snapshot = await readPoolSnapshot<Awaited<ReturnType<typeof loadTimeline>>>(`tl:${staleKey}`);
      if (snapshot) {
        reply.header("Retry-After", "2");
        reply.header("x-aihot-stale", "snapshot");
        return sendJsonWithEtag(req, reply, snapshot.body, { etagPrefix: "tl-snapshot", cacheControl: "public, max-age=15, s-maxage=30, stale-while-revalidate=300" });
      }
      throw error;
    }
    const body = { ...data, lang, hot: strip?.entries ?? null, hotAsOf: strip?.asOf ?? null, generatedAt: new Date().toISOString() };
    timelineStale.set(staleKey, { body, at: Date.now() });
    // 底稿只存这一屏的「内容」（不含热度条：热度读的是另一张表，隔几分钟就不准了）。
    // `loadTimeline` 的返回值里有时刻字段，序列化后读回来仍是字符串，前端只当字符串用。
    void writePoolSnapshot(`tl:${staleKey}`, data);
    const cc = cacheUntil(reply, 60, data.refreshAt);
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "tl", cacheControl: cc, etagOf: { ...data, hot: body.hot, hotAsOf: body.hotAsOf } });
  }));

  app.get("/api/site/pool", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = await parseFilters(q);
    const page = Math.min(Math.max(Number(q.page) || 1, 1), 50);
    const search = q.q?.trim() ? q.q.trim().slice(0, 200) : null;
    const tab: "time" | "relevance" = q.tab === "relevance" ? "relevance" : "time";
    // 日历选的那一天。和 `category` 一样：认不出的值要说一句话，不能静默当成"没有筛选"
    // ——否则读者从旧链接进来会看到一整片不属于那一天的卡片（2026-10-11 评审波实测的就是这个）。
    if (q.date !== undefined && !isDay(q.date)) throw new BadRequest("invalid date");
    const staleKey = JSON.stringify({ ...filters, q: search, tab, page, date: q.date ?? null });
    const etagOf = (value: { data: Awaited<ReturnType<typeof loadPool>> }) => {
      const { generatedAt: _, ...content } = value.data;
      return content;
    };
    const hit = poolCache.read(staleKey);
    const args = { ...filters, q: search, tab, page, date: q.date ?? null };
    if (hit?.fresh) {
      reply.header("x-aihot-cache", "hit");
      return sendJsonWithEtag(req, reply, hit.data.data, { etagPrefix: "pool", cacheControl: "public, max-age=300, s-maxage=300", etagOf: etagOf(hit.data) });
    }
    if (hit?.stale) {
      // 先给读者手上的这份，再在后台换新的：读者不等数据库，下一次请求就是新的。
      refreshPool(staleKey, args);
      reply.header("x-aihot-cache", "stale");
      return sendJsonWithEtag(req, reply, hit.data.data, { etagPrefix: "pool", cacheControl: "public, max-age=300, s-maxage=300", etagOf: etagOf(hit.data) });
    }
    // 内存里没有（进程刚起来 / 这一页很久没人来）：先看落盘底稿，有就直出并后台刷新。
    // 这一支专门治「重启后第一个手机读者看到正在取收录池」——它读的是本地文件，
    // 不碰数据库，所以主库再忙也不影响这一屏。
    if (!hit) {
      const snapshot = await readPoolSnapshot<Awaited<ReturnType<typeof loadPool>>>(staleKey);
      if (snapshot) {
        poolCache.write(staleKey, { data: snapshot.body });
        poolStale.set(staleKey, { body: snapshot.body, at: snapshot.at });
        refreshPool(staleKey, args);
        reply.header("x-aihot-cache", "snapshot");
        return sendJsonWithEtag(req, reply, snapshot.body, { etagPrefix: "pool", cacheControl: "public, max-age=300, s-maxage=300", etagOf: etagOf({ data: snapshot.body }) });
      }
    }
    let data: Awaited<ReturnType<typeof loadPool>>;
    // 现算最多等 20 秒：再慢就交回底稿/陈旧值，不让一条 2 分钟的查询把后面的请求全堵住。
    // 旧实现用 Promise.race 只甩掉 JS 承诺，底层查询仍占着连接与闸槽；现在把一个 AbortSignal
    // 传给取数层：预算到点 abort → 在飞查询被 cancel、事务回滚、连接归还，槽位由闸独立释放，
    // 不再留挂起连接。
    const budget = new AbortController();
    const budgetTimer = setTimeout(() => budget.abort(), 20_000).unref();
    try {
      data = await loadPool(args, budget.signal);
    } catch (error) {
      const previous = poolStale.get(staleKey);
      if (previous && Date.now() - previous.at <= POOL_STALE_MS) {
        reply.header("Retry-After", "2");
        reply.header("x-aihot-stale", "1");
        return sendJsonWithEtag(req, reply, previous.body, { etagPrefix: "pool-stale", cacheControl: "public, max-age=15, s-maxage=30, stale-while-revalidate=300" });
      }
      throw error;
    } finally {
      clearTimeout(budgetTimer);
    }
    poolCache.write(staleKey, { data });
    poolStale.set(staleKey, { body: data, at: Date.now() });
    void writePoolSnapshot(staleKey, data);
    const { generatedAt: _, ...content } = data;
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "pool", cacheControl: "public, max-age=300, s-maxage=300", etagOf: content });
  }));

  // 日历入口的数据：某个月里哪几天有内容、哪几天出过日报。前端只拿到稀疏的有内容的日子，
  // 空格自己补——所以"这个月一个点都没有"和"这个月没查"是两种答案，都要如实回（空数组 vs 400）。
  // 筛选要跟着走：这张卡数的是"当前这一屏"的日子，与 `/api/site/pool` 用的是同一套 `parseFilters`
  // （坏值同样 400 点名），否则卡片会拿全站的条数去解释一份分类筛选下面的空列表。
  app.get("/api/site/calendar", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    if (!isMonth(q.month)) throw new BadRequest("invalid month");
    const filters = await parseFilters(q);
    const days = await monthMarks(q.month, filters);
    // 当月每天都在长，缓存要短（与 pool 同档 60 秒）；已经过完的月不会再变，放到一小时。
    const current = beijingDate(Date.now()).slice(0, 7) === q.month;
    const cacheControl = current ? "public, max-age=60, s-maxage=60" : "public, max-age=3600, s-maxage=3600";
    return sendJsonWithEtag(req, reply, { month: q.month, days, lang: filters.lang }, { etagPrefix: "cal", cacheControl });
  }));

  app.get("/api/site/items/:id", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
    const lang = parseLang(looseQuery(req));
    const result = await loadItemDetail(id, { lang });
    if (result.kind === "not_found") {
      return sendProblem(req, reply, {
        status: 404,
        code: result.reason === "english_not_available" ? "english_not_available" : "not_found",
        detail: result.reason === "english_not_available" ? "english edition not available" : "item not found",
        cacheControl: "public, max-age=60",
      });
    }
    return sendJsonWithEtag(req, reply, siteItemDetail(result.detail, false, lang), { etagPrefix: "item", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/items/:id/original", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
    const lang = parseLang(looseQuery(req));
    const result = await loadItemDetail(id, { lang });
    if (result.kind === "not_found") {
      return sendProblem(req, reply, {
        status: 404,
        code: result.reason === "english_not_available" ? "english_not_available" : "not_found",
        detail: result.reason === "english_not_available" ? "english edition not available" : "item not found",
        cacheControl: "public, max-age=60",
      });
    }
    return sendJsonWithEtag(req, reply, siteItemDetail(result.detail, true, lang), { etagPrefix: "item-original", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/stories/:publicId/followups", siteHandler(async (req, reply) => {
    const lang = parseLang(looseQuery(req));
    const result = await loadStoryFollowups((req.params as { publicId: string }).publicId, lang);
    if (!result) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not found" });
    return reply.header("Cache-Control", "no-store").send(result);
  }));

  app.get("/api/site/groups/:factId/reports", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = await parseFilters(q);
    const take = Math.min(Math.max(Number(q.take) || 20, 1), 40);
    const data = await loadGroupReports({ factPublicId: (req.params as { factId: string }).factId, ...filters, cursor: q.cursor || null, take, revision: q.revision || null });
    if (data.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "reading group unavailable" });
    if (data.kind === "changed") return sendProblem(req, reply, { status: 409, code: "group_changed", detail: "reading group changed; reload it" });
    reply.header("Cache-Control", "no-store");
    return reply.send(data.body);
  }));

  app.get("/api/site/stories/:publicId/developments", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = await parseFilters(q);
    const take = Math.min(Math.max(Number(q.take) || 10, 1), 20);
    const data = await loadDevelopments({ storyPublicId: (req.params as { publicId: string }).publicId, ...filters, cursor: q.cursor || null, take, revision: q.revision || null });
    if (data.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "reading group unavailable" });
    if (data.kind === "changed") return sendProblem(req, reply, { status: 409, code: "group_changed", detail: "reading group changed; reload it" });
    reply.header("Cache-Control", "no-store");
    return reply.send(data.body);
  }));

  app.get("/api/site/contact", siteHandler(async (req, reply) => {
    // QR 联系码已下线（2026-10-31）：仅保留 makerAvatar 一个字段供关于页头像。
    const makerAvatar = await loadMakerAvatar();
    return sendJsonWithEtag(req, reply, { makerAvatar }, { etagPrefix: "contact", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/stats", siteHandler(async (req, reply) => {
    const lang = parseLang(looseQuery(req));
    return sendJsonWithEtag(req, reply, await loadSiteStats(lang), { etagPrefix: "stats", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/changelog", siteHandler(async (req, reply) => {
    const lang = parseLang(looseQuery(req));
    const data = withVersionNumbers(loadChangelog());
    return sendJsonWithEtag(req, reply, changelogForLang(data, lang), { etagPrefix: "changelog", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/items/availability", siteHandler(async (req, reply) => {
    const lang = parseLang(looseQuery(req));
    const ids = (looseQuery(req).ids ?? "").split(",").filter(Boolean);
    reply.header("Cache-Control", "no-store");
    return reply.send(await itemAvailability(ids, new Date(), lang));
  }));

  app.get("/api/site/topics", siteHandler(async (req, reply) => {
    // 分组名与说明随包一起发（网页不再自带一份手抄的）：见 backend/publication/topics.ts 的 topicGroups()。
    // 中英字段同时发（43 条小列表），页面按 locale 取；计数按 `lang` 的名单读。
    const lang = parseLang(looseQuery(req));
    return sendJsonWithEtag(req, reply, { topics: await listTopicSummariesFor(undefined, false, lang), groups: topicGroups(lang), lang }, { etagPrefix: "topics", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/topics/:slug", siteHandler(async (req, reply) => {
    const slug = (req.params as { slug: string }).slug;
    // `?page=abc` / `?page=-1` / `?page=0` 以前经 Number() 变成 NaN/负数/0，loadTopicPage 对 page<1
    // 返回 null，于是参数错误被报成 404「topic page not found」——像是主题不存在。先校验再查。
    const q = looseQuery(req);
    const lang = parseLang(q);
    const rawPage = q.page;
    if (rawPage !== undefined && !/^\d+$/.test(String(rawPage))) throw new BadRequest("invalid page");
    const page = rawPage === undefined ? 1 : Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1) throw new BadRequest("invalid page");
    const data = await loadTopicPage(slug, page, undefined, lang);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "topic page not found", cacheControl: "public, max-age=60" });
    // The stamp tells the page which day is「今天」; it must not move the ETag, or the 60-second cache never hits.
    const { generatedAt: _, ...content } = data;
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "topic", cacheControl: "public, max-age=60, s-maxage=60", etagOf: content });
  }));

  registerFeedback(app);

  app.get("/api/site/hot", siteHandler(async (req, reply) => {
    const lang = parseLang(looseQuery(req));
    const data = await loadHot(lang);
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "hot", cacheControl: "public, max-age=30, s-maxage=30" });
  }));

  app.get("/api/site/stories/:publicId", siteHandler(async (req, reply) => {
    const publicId = (req.params as { publicId: string }).publicId;
    const lang = parseLang(looseQuery(req));
    const found = await resolveStory(publicId);
    if (found.kind === "merged") {
      return reply.code(308).header("Location", `/api/site/stories/${found.target}`).header("Cache-Control", "public, max-age=300").send({ mergedInto: found.target });
    }
    if (found.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not found", cacheControl: "public, max-age=60" });
    const data = await loadStoryDetail(found.storyId, new Date(), lang);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not public", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "story", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind", siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!["daily", "weekly", "monthly"].includes(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const lang = parseLang(looseQuery(req));
    const data = await listReports(kind as ReportKind, undefined, lang);
    return sendJsonWithEtag(req, reply, { kind, items: data, lang }, { etagPrefix: "reports", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  // The latest report page needs its archive selector and the report in one HTTP request.
  app.get("/api/site/reports/:kind/latest-page", siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!["daily", "weekly", "monthly"].includes(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const lang = parseLang(looseQuery(req));
    const index = await listReports(kind as ReportKind, undefined, lang);
    const report = index[0] ? await loadReport(kind as ReportKind, index[0].key, lang) : null;
    return sendJsonWithEtag(req, reply, { index: reportNavigation(kind as ReportKind, index, report?.key ?? ""), report, lang }, { etagPrefix: "report-latest", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind/navigation/:key", siteHandler(async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    if (!["daily", "weekly", "monthly"].includes(kind) || !/^\d{4}-(\d{2}(-\d{2})?|W\d{2})$/.test(key)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found" });
    const lang = parseLang(looseQuery(req));
    return sendJsonWithEtag(req, reply, { items: await loadReportNavigation(kind as ReportKind, key, lang) }, { etagPrefix: "report-navigation", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/daily/months/:month", siteHandler(async (req, reply) => {
    const { month } = req.params as { month: string };
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "month not found" });
    const lang = parseLang(looseQuery(req));
    return sendJsonWithEtag(req, reply, { items: await loadReportMonth("daily", month, lang) }, { etagPrefix: "report-month", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind/:key", siteHandler(async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    if (!["daily", "weekly", "monthly"].includes(kind) || !/^\d{4}-(\d{2}(-\d{2})?|W\d{2})$/.test(key)) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found" });
    }
    const lang = parseLang(looseQuery(req));
    const data = await loadReport(kind as ReportKind, key, lang);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found", cacheControl: "public, max-age=60" });
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "report", cacheControl: "public, max-age=120, s-maxage=120" });
  }));

  // Markdown export: attachment, 404 when there is nothing to export (same predicate as the button).
  app.get("/items/:id/markdown", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    const lang = parseLang(looseQuery(req));
    const md = await exportMarkdown(id, lang);
    if (!md) return reply.code(404).header("Cache-Control", "public, max-age=60").type("text/plain; charset=utf-8").send("Not found");
    return reply
      .header("Content-Type", "text/markdown; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${md.filename}"`)
      .header("Cache-Control", "public, max-age=300, s-maxage=300")
      .header("X-Robots-Tag", "noindex")
      .send(md.body);
  }));
}

/** The Codex reset monitor's page data (an optional module, industry/features.ts). */
function registerCodexReset(app: FastifyInstance) {
  app.get("/api/site/codex-reset", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await loadSiteCodexResetPage(), { etagPrefix: "codex-page", cacheControl: "public, max-age=30, s-maxage=30" });
  }));

  app.get("/api/site/codex-reset/days/:date", siteHandler(async (req, reply) => {
    const { date } = req.params as { date: string };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "date not found" });
    return sendJsonWithEtag(req, reply, await loadSiteCodexResetDay(date), { etagPrefix: "codex-day", cacheControl: "no-store" });
  }));

  // Foreground polling from /codex-reset (every open tab, once a minute): the edge answers the tabs
  // of the same 15 s, and the process reads the database at most every 5 s.
  app.get("/api/site/codex-reset/version", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await codexVersion.get(), { etagPrefix: "codex-version", cacheControl: "public, max-age=0, s-maxage=15" });
  }));
}
