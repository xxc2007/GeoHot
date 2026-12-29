// RSS feeds. GUID = article id (isPermaLink=false), <link> = the site's page, pubDate = source
// publication time. Summary feeds never carry content:encoded; full feeds inline bodies only for
// sources that explicitly allow redistribution. Titles come from the site's name and categories.
import { CATEGORY_LABELS, CATEGORY_LABELS_EN, PUBLIC_API_CATEGORY_KEYS, type PublicApiCategoryKey } from "@aihot/contracts/taxonomy";
import { bodyIsChinese, hasChineseCopy } from "@aihot/contracts/copy";
import { SITE, withSubject } from "@aihot/industry/site";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { escapeXml } from "../lib/text.ts";
import { proxyBodyImages } from "../media/imgproxy.ts";
import { PERIOD_FEED_LIMIT, readableReports, reportHeadline, type ReportKind } from "./reports.ts";
import { textToHtml } from "../content/sanitize.ts";
import { categoryCondition, listedCondition, selectedCondition, xView, type ItemRow } from "./items.ts";
import { dailyUrl, itemUrl, reportUrl, siteUrl } from "./links.ts";
import { isLabelOnlyCopy } from "@aihot/contracts/copy";
import { englishReadyCondition } from "./readiness-en.ts";
import { sourceNameFor } from "./source-name.ts";

interface FeedMeta {
  id: string;
  path: string;
  title: string;
  description: string;
  homePath: string;
  pollHintMinutes: number;
}

const FEEDS: Record<"selected" | "selectedFull" | "all" | "daily" | "weekly" | "monthly", FeedMeta> = {
  selected: { id: "selected", path: "/feed.xml", title: `${SITE.name} — 精选`, description: `最新 50 条 ${SITE.name} 精选摘要，保留标题、站内阅读与原文入口；需要阅读器内全文可改订 /feed/full.xml。`, homePath: "/", pollHintMinutes: 30 },
  selectedFull: { id: "selected-full", path: "/feed/full.xml", title: `${SITE.name} — 精选全文`, description: "与精选摘要相同的最新 50 条；仅对明确允许再分发的来源内联正文，其余仍提供摘要和阅读入口。", homePath: "/", pollHintMinutes: 30 },
  all: { id: "all", path: "/feed/all.xml", title: `${SITE.name} — 全部动态`, description: "最近 7 天公开动态，按真实发布时间倒序；不含没有中文稿的条目、低相关条目和已合并的重复条目。", homePath: "/all", pollHintMinutes: 30 },
  daily: { id: "daily", path: "/feed/daily.xml", title: `${SITE.name} ${withSubject("日报")}`, description: `${SITE.name} 每天 08:00 北京时间发布的${withSubject("日报")}，保留最近 30 期。`, homePath: "/daily", pollHintMinutes: 30 },
  weekly: { id: "weekly", path: "/feed/weekly.xml", title: `${SITE.name} ${withSubject("周报")}`, description: `${SITE.name} 每周一 10:00 北京时间发布的${withSubject("周报")}，每期附本期头条、整期总述和按栏目分好的目录；保留最近 ${PERIOD_FEED_LIMIT} 期。`, homePath: "/weekly", pollHintMinutes: 180 },
  monthly: { id: "monthly", path: "/feed/monthly.xml", title: `${SITE.name} ${withSubject("月报")}`, description: `${SITE.name} 每月 1 日 10:30 北京时间发布的${withSubject("月报")}，每期附本期头条、整期总述和按栏目分好的目录；保留最近 ${PERIOD_FEED_LIMIT} 期。`, homePath: "/monthly", pollHintMinutes: 360 },
};

/** RSS <author> needs an address; a no-reply one on the site's own domain. */
const AUTHOR = `noreply@${new URL(config.siteUrl).hostname}`;

function cdata(s: string): string {
  return `<![CDATA[${s.replace(/]]>/g, "]]]]><![CDATA[>").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")}]]>`;
}

function rfc822(d: Date): string {
  // 这份报纸是按北京时间合窗的，用 GMT 印出来就会说错日子：一期 10-11 08:00（北京）合窗的日报
  // 印成 `Sun, 11 Oct 2026 00:0x GMT`，只读日期的订阅者会以为它是 10-10。RFC 822 允许数字偏移，
  // 所以给 +0800 与北京的墙钟时间——同一时刻，日子不再错位。（线上实测：feed 里每一条都是 GMT。）
  const bj = new Date(d.getTime() + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][bj.getUTCDay()]}, ${p(bj.getUTCDate())} `
    + `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][bj.getUTCMonth()]} `
    + `${bj.getUTCFullYear()} ${p(bj.getUTCHours())}:${p(bj.getUTCMinutes())}:${p(bj.getUTCSeconds())} +0800`;
}

/**
 * `<pubDate>` 要说这份报纸报道的那一段什么时候结束，不是说它什么时候被排出来。
 * 回填会补印 1 月的期次，那些行的 `generated_at` 是十月：照生成时刻发出去，聚合器会把 1 月的报纸
 * 排在当天的报纸前面，而同一条目的 `<guid>` 写的又是 `daily-2026-01-05`——两条自述互相矛盾。
 * sitemap 的 `<lastmod>` 反过来该用生成时刻（那个 URL 确实是今天才出现的），所以留在那里不动。
 */
function pubDateOf(r: { window_end: Date | null; generated_at: Date }): Date {
  return r.window_end ?? r.generated_at;
}

function channel(meta: { title: string; description: string; homePath: string; selfPath: string; ttl: number }, items: string[], built?: Date, language = "zh-CN"): string {
  // <lastBuildDate>：逐条 pubDate 有而频道头没有，聚合器只能自己猜频道有多新。
  // 口径与首条 pubDate 相同（条目 feed 取首条的 coalesce(published_at, discovered_at)，
  // 日报/周月报取窗口尾——见 pubDateOf）；空频道时回退到调用方的 now。
  const builtTag = built ? `\n    <lastBuildDate>${rfc822(built)}</lastBuildDate>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(meta.title)}</title>
    <link>${escapeXml(siteUrl(meta.homePath))}</link>
    <description>${escapeXml(meta.description)}</description>
    <language>${language}</language>${builtTag}
    <atom:link href="${escapeXml(siteUrl(meta.selfPath))}" rel="self" type="application/rss+xml" />
    <ttl>${meta.ttl}</ttl>
    <generator>${escapeXml(`${SITE.name} (${siteUrl("/agent")})`)}</generator>
${items.join("\n")}
  </channel>
</rss>
`;
}

type FeedRow = Pick<ItemRow, "id" | "title" | "summary" | "url" | "category" | "published_at" | "discovered_at" | "source_name"> &
  Partial<Pick<ItemRow, "channel" | "x_post" | "zh_text" | "quoted_zh" | "language" | "syndicate"> & {
    body_html: string | null; tr_html: string | null; tr_complete: boolean | null; body_text: string | null;
  }>;

/** Readers keep feed items for days: body images in full RSS are signed for a week, not a day. */
const FEED_IMAGE_SECONDS = 7 * 86400;

/**
 * The body a full feed carries, in Chinese when the page has it: an X post's translation (with the post
 * it quotes, translated too), else a complete Chinese translation of the article, else the original. It
 * ends with an attribution line (also a mark on copies taken from the feed).
 */
function fullContent(r: FeedRow, aihot: string): string | null {
  let html: string | null = null;
  const x = r.channel === "x" ? xView({ x_post: r.x_post ?? null, zh_text: r.zh_text ?? null, quoted_zh: r.quoted_zh ?? null }) : null;
  if (x?.text) {
    html = textToHtml(x.translation ?? x.text);
    if (x.quoted?.text) {
      html += `<blockquote><p>引用 @${escapeXml(x.quoted.handle)}：</p>${textToHtml(x.quoted.translation ?? x.quoted.text)}${x.quoted.url ? `<p><a href="${escapeXml(x.quoted.url)}">${escapeXml(x.quoted.url)}</a></p>` : ""}</blockquote>`;
    }
  } else if (r.body_html) {
    // Whether the stored body is Chinese is one rule (`contracts/copy.ts`), asked the same way the item
    // page asks it: a declared language decides, and a declared `en` stays English whatever it quotes.
    html = !bodyIsChinese(r.language ?? null, r.body_text ?? "") && r.tr_html && r.tr_complete ? r.tr_html : r.body_html;
  } else if (r.body_text) {
    // 只存正文文本的全文条目（页面用 textToHtml 渲染）以前在 /feed/full.xml 里没有 content:encoded，
    // 全文源退化成摘要 —— 与页面同一份判据：能渲染就内联。
    html = textToHtml(r.body_text);
  }
  if (!html) return null;
  return `${proxyBodyImages(html, true, FEED_IMAGE_SECONDS)}<p>—— 本文由 ${escapeXml(SITE.name)} 聚合整理，完整版与更多动态见 <a href="${aihot}">${aihot}</a></p>`;
}

function itemXml(r: FeedRow, includeContent: boolean): string {
  const aihot = itemUrl(r.id);
  const summary = r.summary ?? "";
  const description = `<p>${escapeXml(summary)}</p>\n<p>🔗 <a href="${escapeXml(r.url)}">阅读原文</a></p>\n<p>via ${escapeXml(SITE.name)} · <a href="${aihot}">${aihot}</a></p>`;
  const label = r.category ? CATEGORY_LABELS[r.category as PublicApiCategoryKey] : undefined;
  const category = label ? `\n      <category>${escapeXml(label)}</category>` : "";
  let content = "";
  if (includeContent && r.syndicate) {
    const html = fullContent(r, aihot);
    if (html) content = `\n      <content:encoded>${cdata(html)}</content:encoded>`;
  }
  const pub = r.published_at ?? r.discovered_at;
  return `    <item>
      <title>${cdata(r.title)}</title>
      <link>${aihot}</link>
      <description>${cdata(description)}</description>${content}${category}
      <pubDate>${rfc822(pub)}</pubDate>
      <guid isPermaLink="false">${escapeXml(r.id)}</guid>
      <author>${AUTHOR} (${escapeXml(r.source_name)})</author>
    </item>`;
}

export type ItemFeedKind = "selected" | "selected-full" | "all";

// Like the live feeds, items are the newest by their original publish time (the pubDate shown):
// 50 per feed; a category feed holds only its last 7 days (by original publish time).

/**
 * A category feed is always a *selected* feed: `/feed/category/<分类>.xml` and its full-text twin. The
 * 全部动态 feed takes no category — its scope is the 7-day pool across every category, and the old
 * signature accepted a category there and then silently ignored it — so the combination is refused by the
 * type instead of quietly dropped.
 */
export async function itemFeed<K extends ItemFeedKind>(
  kind: K,
  category: K extends "all" ? null : PublicApiCategoryKey | null,
  now = new Date(),
): Promise<string> {
  const includeContent = kind === "selected-full";
  const scope = kind === "all"
    ? sql`${listedCondition(now)} AND p.eligible AND coalesce(p.published_at, p.discovered_at) > ${now}::timestamptz - interval '7 days'
        AND coalesce(p.published_at, p.discovered_at) <= ${now}`
    : sql`${selectedCondition(now)} ${categoryCondition(category)}
        ${category ? sql`AND coalesce(p.published_at, p.discovered_at) >= ${new Date(now.getTime() - 7 * 86400_000)}
        AND coalesce(p.published_at, p.discovered_at) <= ${now}` : sql``}`;
  const rows = await sql<FeedRow[]>`
    WITH page AS MATERIALIZED (
      SELECT p.article_id FROM publications p WHERE ${scope}
      ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC LIMIT 50
    )
    SELECT p.article_id AS id, p.title, p.summary, p.url, p.category, p.published_at, p.discovered_at, s.name AS source_name
      ${includeContent ? sql`, p.channel, p.syndicate, a.language, a.x_post, a.body_text,
        CASE WHEN p.channel = 'x' THEN tr.body_text END AS zh_text, qt.text_zh AS quoted_zh,
        a.body_html, tr.body_html AS tr_html, tr.complete AS tr_complete` : sql``}
    FROM page JOIN publications p ON p.article_id = page.article_id JOIN sources s ON s.id = p.source_id
    ${includeContent ? sql`LEFT JOIN articles a ON a.id = p.article_id AND p.syndicate
      LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh' AND tr.revision >= a.revision
      LEFT JOIN quote_translations qt ON p.channel = 'x' AND qt.tweet_id = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)')` : sql``}
    ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC`;
  let meta: { title: string; description: string; homePath: string; selfPath: string; ttl: number };
  if (category) {
    const label = CATEGORY_LABELS[category] ?? category;
    meta = {
      title: includeContent ? `${SITE.name} — ${label}全文` : `${SITE.name} — ${label}`,
      description: includeContent
        ? `${SITE.name} 每日精选「${label}」分类全文源。仅对明确允许再分发的来源内联正文。`
        : `${SITE.name} 每日精选「${label}」分类摘要，按分类订阅、不被全量精选刷屏。`,
      homePath: "/",
      selfPath: includeContent ? `/feed/full/category/${category}.xml` : `/feed/category/${category}.xml`,
      ttl: 30,
    };
  } else {
    const m = FEEDS[kind === "selected" ? "selected" : kind === "selected-full" ? "selectedFull" : "all"];
    meta = { title: m.title, description: m.description, homePath: m.homePath, selfPath: m.path, ttl: m.pollHintMinutes };
  }
  return channel(meta, rows.map((r) => itemXml(r, includeContent)), rows[0] ? (rows[0].published_at ?? rows[0].discovered_at) : now);
}

/**
 * An issue's own table of contents: the groups the editors wrote (a daily's section labels, a weekly or
 * monthly theme heading), each with the items under it that still have a page. Titles are carried as
 * published; a group whose items have all lost their pages goes with them. The link follows the item:
 * the site page when there is one, the original article when the citation is an imported item this
 * database does not hold (quoting it as published is the documented rule, pointing a reader at a 404
 * is not), and no link at all when the report carries neither.
 */
function tocHtml(content: Record<string, any>, kind: ReportKind, gone: Set<string>, withPage: Set<string>): string {
  const groups: Array<Record<string, any>> = kind === "daily" ? (content.sections ?? []) : (content.themes ?? []);
  return groups
    .map((g) => {
      const listed = ((kind === "daily" ? g.items : g.storyRefs) ?? []).filter((i: any) => !i.itemId || !gone.has(i.itemId));
      if (!listed.length) return "";
      const label = String((kind === "daily" ? g.label : g.heading) ?? "");
      const entries = listed.map((i: any) => {
        const title = escapeXml(String(i.title ?? ""));
        const href = i.itemId && withPage.has(i.itemId) ? itemUrl(String(i.itemId)) : String(i.sourceUrl ?? "");
        return `<li>${href ? `<a href="${escapeXml(href)}">${title}</a>` : title}</li>`;
      }).join("");
      return `<p><strong>${escapeXml(label)}</strong></p>\n<ul>${entries}</ul>`;
    })
    .filter(Boolean)
    .join("\n");
}

export async function dailyFeed(): Promise<string> {
  // An edition with nothing readable in it is not a newspaper: the same gate the archive and the v1
  // list apply, so the feed never offers a blank issue either. Its citation page sets come from that
  // cached index too, so a feed build asks the database nothing extra.
  const { index, rows } = await readableReports("daily", 30);
  const m = FEEDS.daily;
  const gone = index.gone;
  const tocGone = index.withoutPage;
  const items = rows.map((r) => {
    const url = dailyUrl(r.key);
    const lead = reportHeadline(r.content, "daily", gone);
    const title = lead ? `${SITE.name} ${withSubject("日报")} · ${r.key} — ${lead}` : `${SITE.name} ${withSubject("日报")} · ${r.key}`;
    const description = [`<p>${escapeXml(r.content.lead?.leadParagraph ?? lead ?? "")} — 点击查看完整日报</p>`, tocHtml(r.content, "daily", tocGone, index.withPage), `<p>via ${escapeXml(SITE.name)} · <a href="${url}">${url}</a></p>`].filter(Boolean).join("\n");
    return `    <item>
      <title>${cdata(title)}</title>
      <link>${url}</link>
      <description>${cdata(description)}</description>
      <pubDate>${rfc822(pubDateOf(r))}</pubDate>
      <guid isPermaLink="false">daily-${escapeXml(r.key)}</guid>
      <author>${AUTHOR} (${escapeXml(SITE.name)})</author>
    </item>`;
  });
  return channel({ title: m.title, description: m.description, homePath: m.homePath, selfPath: m.path, ttl: m.pollHintMinutes }, items, rows[0] ? pubDateOf(rows[0]) : undefined);
}

/**
 * The weekly or monthly feed: one item per readable issue (the newest twelve), each carrying the
 * headline, the whole issue's overview and its table of contents — all of it copied from the
 * published report, nothing added.
 */
export async function reportFeed(kind: "weekly" | "monthly"): Promise<string> {
  const { index, rows } = await readableReports(kind, PERIOD_FEED_LIMIT);
  const m = FEEDS[kind];
  const gone = index.gone;
  const tocGone = index.withoutPage;
  const items = rows.map((r) => {
    const url = reportUrl(kind, r.key);
    const headline = reportHeadline(r.content, "periodic", gone);
    const title = headline ? `${m.title} · ${r.key} — ${headline}` : `${m.title} · ${r.key}`;
    const overview = r.content.overview ? String(r.content.overview) : "";
    const description = [
      headline ? `<p><strong>${escapeXml(headline)}</strong></p>` : "",
      overview ? `<p>${escapeXml(overview)}</p>` : "",
      tocHtml(r.content, kind, tocGone, index.withPage),
      `<p>via ${escapeXml(SITE.name)} · <a href="${url}">${url}</a></p>`,
    ].filter(Boolean).join("\n");
    return `    <item>
      <title>${cdata(title)}</title>
      <link>${url}</link>
      <description>${cdata(description)}</description>
      <pubDate>${rfc822(pubDateOf(r))}</pubDate>
      <guid isPermaLink="false">${kind}-${escapeXml(r.key)}</guid>
      <author>${AUTHOR} (${escapeXml(SITE.name)})</author>
    </item>`;
  });
  return channel({ title: m.title, description: m.description, homePath: m.homePath, selfPath: m.path, ttl: m.pollHintMinutes }, items, rows[0] ? pubDateOf(rows[0]) : undefined);
}

export function isFeedCategory(v: string): v is PublicApiCategoryKey {
  return (PUBLIC_API_CATEGORY_KEYS as readonly string[]).includes(v);
}

// ---------------------------------------------------------------------------
// English feeds (/en/feed.xml, /en/feed/full.xml, /en/feed/all.xml, /en/feed/category/<slug>.xml)
// ---------------------------------------------------------------------------
// These feeds promise English only. They use the strict English readiness gate regardless of
// ENGLISH_TEXT (coverage is partial: a few percent of publications), so a Chinese-gate item that merely
// has an English-looking projection never leaks into an English feed. English members are listed by the
// title/summary of the current English copy; untranslated fields fall back to the source's own headline.

type EnFeedRow = {
  id: string; title: string; original_title: string | null; title_en: string | null; summary: string | null; summary_en: string | null;
  revision: number; english_source_revision: number | null; url: string; category: string | null;
  published_at: Date | null; discovered_at: Date; source_name: string; source_name_en: string | null;
  channel?: string; syndicate?: boolean | null; language?: string | null; body_html?: string | null;
  tr_en_html?: string | null; tr_en_text?: string | null; tr_en_complete?: boolean | null;
};

function englishCopy(r: EnFeedRow): { title: string | null; summary: string | null } {
  const fresh = r.english_source_revision !== null && r.english_source_revision === r.revision;
  const enTitle = fresh && r.title_en?.trim() && !isLabelOnlyCopy(r.title_en) && !hasChineseCopy(r.title_en) ? r.title_en.trim() : null;
  const original = r.original_title?.trim() && !hasChineseCopy(r.original_title) ? r.original_title.trim() : null;
  const title = enTitle ?? original;
  const enSummary = fresh && r.summary_en?.trim() && !isLabelOnlyCopy(r.summary_en) && !hasChineseCopy(r.summary_en) ? r.summary_en.trim() : null;
  return { title, summary: enSummary };
}

function itemXmlEn(r: EnFeedRow, includeContent: boolean): string {
  const aihot = siteUrl(`/en/items/${r.id}`);
  const { title, summary } = englishCopy(r);
  if (!title) return "";
  const sourceName = sourceNameFor("en", r.source_name, r.source_name_en, r.url);
  const description = `<p>${escapeXml(summary ?? "")}</p>\n<p>🔗 <a href="${escapeXml(r.url)}">Read the original</a></p>\n<p>via ${escapeXml(SITE.name)} · <a href="${aihot}">${aihot}</a></p>`;
  const label = r.category ? CATEGORY_LABELS_EN[r.category as PublicApiCategoryKey] : undefined;
  const category = label ? `\n      <category>${escapeXml(label)}</category>` : "";
  let content = "";
  if (includeContent && r.syndicate) {
    const html = r.language === "en" && r.body_html ? r.body_html : r.tr_en_complete && r.tr_en_html ? r.tr_en_html : r.tr_en_text ? textToHtml(r.tr_en_text) : null;
    if (html) {
      const attributed = `${proxyBodyImages(html, true, FEED_IMAGE_SECONDS)}<p>—— Curated by ${escapeXml(SITE.name)}. Full story and more: <a href="${aihot}">${aihot}</a></p>`;
      content = `\n      <content:encoded>${cdata(attributed)}</content:encoded>`;
    }
  }
  const pub = r.published_at ?? r.discovered_at;
  return `    <item>
      <title>${cdata(title)}</title>
      <link>${aihot}</link>
      <description>${cdata(description)}</description>${content}${category}
      <pubDate>${rfc822(pub)}</pubDate>
      <guid isPermaLink="false">${escapeXml(r.id)}</guid>
      <author>${AUTHOR} (${escapeXml(sourceName)})</author>
    </item>`;
}

/** English-ready items: /en/feed.xml (selected), /en/feed/full.xml, /en/feed/all.xml, /en/feed/category/<slug>.xml. */
export async function itemFeedEn<K extends ItemFeedKind>(
  kind: K,
  category: K extends "all" ? null : PublicApiCategoryKey | null,
  now = new Date(),
): Promise<string> {
  const includeContent = kind === "selected-full";
  const recent = new Date(now.getTime() - 7 * 86400_000);
  const scope = kind === "all"
    ? sql`${englishReadyCondition(now, false)} AND p.eligible AND coalesce(p.published_at, p.discovered_at) > ${recent}
        AND coalesce(p.published_at, p.discovered_at) <= ${now}`
    : sql`${englishReadyCondition(now, true)} ${categoryCondition(category)}
        ${category ? sql`AND coalesce(p.published_at, p.discovered_at) >= ${recent}
        AND coalesce(p.published_at, p.discovered_at) <= ${now}` : sql``}`;
  const rows = await sql<EnFeedRow[]>`
    WITH page AS MATERIALIZED (
      SELECT p.article_id FROM publications p WHERE ${scope}
      ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC LIMIT 50
    )
    SELECT p.article_id AS id, p.title, p.original_title, p.title_en, p.summary, p.summary_en, p.revision, p.english_source_revision,
           p.url, p.category, p.published_at, p.discovered_at, s.name AS source_name, s.name_en AS source_name_en
      ${includeContent ? sql`, p.channel, p.syndicate, a.language, a.body_html, tr_en.body_html AS tr_en_html, tr_en.body_text AS tr_en_text, tr_en.complete AS tr_en_complete` : sql``}
    FROM page JOIN publications p ON p.article_id = page.article_id JOIN sources s ON s.id = p.source_id
    ${includeContent ? sql`LEFT JOIN articles a ON a.id = p.article_id AND p.syndicate
      LEFT JOIN translations tr_en ON tr_en.article_id = p.article_id AND tr_en.lang = 'en' AND tr_en.revision >= a.revision` : sql``}
    ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC`;
  const rowsWithTitle = rows.filter((r) => !!englishCopy(r).title);
  let meta: { title: string; description: string; homePath: string; selfPath: string; ttl: number };
  if (category) {
    const label = CATEGORY_LABELS_EN[category] ?? category;
    meta = {
      title: includeContent ? `${SITE.name} — ${label} (full text)` : `${SITE.name} — ${label}`,
      description: includeContent
        ? `${SITE.name} English picks in "${label}" with full text where the source explicitly allows redistribution.`
        : `${SITE.name} English picks in "${label}".`,
      homePath: "/en",
      selfPath: includeContent ? `/en/feed/full/category/${category}.xml` : `/en/feed/category/${category}.xml`,
      ttl: 30,
    };
  } else if (kind === "all") {
    meta = { title: `${SITE.name} — All English-ready news`, description: `Public items from the last 7 days that have a complete English copy, newest by publication time.`, homePath: "/en/all", selfPath: "/en/feed/all.xml", ttl: 30 };
  } else if (kind === "selected-full") {
    meta = { title: `${SITE.name} — Top Picks (full text)`, description: `The latest 50 English-ready picks; inlines the body only where the source explicitly allows redistribution.`, homePath: "/en", selfPath: "/en/feed/full.xml", ttl: 30 };
  } else {
    meta = { title: `${SITE.name} — Top Picks`, description: `The latest 50 English-ready picks, with links to the English item page and the original.`, homePath: "/en", selfPath: "/en/feed.xml", ttl: 30 };
  }
  return channel(meta, rowsWithTitle.map((r) => itemXmlEn(r, includeContent)).filter(Boolean), rowsWithTitle[0] ? (rowsWithTitle[0].published_at ?? rowsWithTitle[0].discovered_at) : now, "en");
}
