// Sitemap bundle from the same public metadata as pages: an index at /sitemap.xml plus shards
// (/sitemaps/pages.xml, topics.xml, stories.xml, reports.xml, items-YYYY-MM.xml, en-*.xml, news.xml)
// and an English index at /en/sitemap.xml. Page lists come from the same gates as the pages themselves;
// the latest 500 stories, leaderboard pages (when enabled) and indexable items are included. Cached ~5
// minutes and rebuilt in the background after that; if the database fails, the last successful bundle
// is served (never an empty one). Bounded.
import { FEATURES } from "@aihot/industry/features";
import { SITE } from "@aihot/industry/site";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { cached } from "../lib/cache.ts";
import { escapeXml } from "../lib/text.ts";
import { siteUrl } from "./links.ts";
import { chineseCopyCondition } from "./items.ts";
import { FACT_MEMBER_ROLES } from "./rules.ts";
import { CJK_COPY_PATTERN } from "@aihot/contracts/copy";
import { releasedCondition } from "./items.ts";
import { listReports } from "./reports.ts";
import { leaderboardUrls } from "../leaderboard/read.ts";
import { topicPageCounts } from "./topics.ts";
import { englishTextMode } from "./english-policy.ts";
import { englishReadyCondition } from "./readiness-en.ts";

async function leaderboardDetailUrls(): Promise<string[]> {
  const fixed = new Set(["/leaderboard", "/leaderboard/sources", "/leaderboard/rules"]);
  return (await leaderboardUrls()).filter((u) => !fixed.has(u) && !u.startsWith("/leaderboard/category/"));
}

const MAX_URLS = 45_000;
/** 英文内容页的单独名额：不挤占中文名额（中文内容页永远优先）。 */
const MAX_EN_URLS = 5_000;
const NEWS_LIMIT = 1000;
const TTL_MS = 5 * 60 * 1000;
const CACHE_FILE = path.join(config.dataDir, "sitemap-last.json");

export interface SitemapBundle {
  index: string;
  enIndex: string;
  shards: Record<string, string>;
}

let lastGood: SitemapBundle | null = null;

interface Entry {
  loc: string;
  lastmod?: Date | null;
  changefreq?: string;
  priority?: number;
}

type NewsRow = { id: string; title: string; pub: Date; t: Date };

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

function urlsetXml(entries: Entry[]): string {
  const body = entries.map((e) => {
    const parts = [`<loc>${escapeXml(siteUrl(e.loc))}</loc>`];
    if (e.lastmod) parts.push(`<lastmod>${e.lastmod.toISOString()}</lastmod>`);
    if (e.changefreq) parts.push(`<changefreq>${e.changefreq}</changefreq>`);
    if (e.priority !== undefined) parts.push(`<priority>${e.priority}</priority>`);
    return `<url>\n${parts.join("\n")}\n</url>`;
  }).join("\n");
  return `${XML_HEAD}\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

function newsXml(rows: NewsRow[]): string {
  const body = rows.map((r) => {
    const loc = escapeXml(siteUrl(`/items/${r.id}`));
    return `<url>\n<loc>${loc}</loc>\n<news:news>\n<news:publication>\n<news:name>${escapeXml(SITE.name)}</news:name>\n<news:language>zh</news:language>\n</news:publication>\n<news:publication_date>${r.pub.toISOString()}</news:publication_date>\n<news:title>${escapeXml(r.title)}</news:title>\n<lastmod>${r.t.toISOString()}</lastmod>\n</news:news>\n</url>`;
  }).join("\n");
  return `${XML_HEAD}\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">\n${body}\n</urlset>\n`;
}

function monthKey(d?: Date | null): string {
  return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 7) : "undated";
}

/** Which shard a public URL belongs to. Items are split by month; English pages have their own series. */
export function shardOf(e: Entry): string {
  const loc = e.loc;
  const en = loc === "/en" || loc.startsWith("/en/");
  const p = en ? (loc === "/en" ? "/" : loc.slice(3)) : loc;
  const pre = en ? "en-" : "";
  if (p.startsWith("/items/")) return `${pre}items-${monthKey(e.lastmod)}`;
  if (p.startsWith("/story/")) return `${pre}stories`;
  if (p.startsWith("/topics")) return `${pre}topics`;
  if ((p.startsWith("/daily/") && p !== "/daily/archive") || p.startsWith("/weekly/") || p.startsWith("/monthly/")) return `${pre}reports`;
  return `${pre}pages`;
}

function indexXml(items: Array<{ name: string; lastmod: Date | null }>): string {
  const body = items.map((s) => {
    const parts = [`<loc>${escapeXml(siteUrl(`/sitemaps/${s.name}.xml`))}</loc>`];
    if (s.lastmod) parts.push(`<lastmod>${s.lastmod.toISOString()}</lastmod>`);
    return `<sitemap>\n${parts.join("\n")}\n</sitemap>`;
  }).join("\n");
  return `${XML_HEAD}\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`;
}

async function buildEntries(readAt = new Date()): Promise<Entry[]> {
  const entries: Entry[] = [];
  // The page timestamps describe what a reader can actually open, so they come from the same predicate the
  // lists use: public, released, selected and with Chinese copy.
  const [latestItem] = await sql<{ t: Date | null }[]>`SELECT max(p.timeline_at) AS t FROM publications p WHERE ${selectedChineseCondition(readAt)}`;
  const [dailyIndex, weeklyIndex, monthlyIndex] = await Promise.all([
    listReports("daily"),
    listReports("weekly"),
    listReports("monthly"),
  ]);
  const latestDaily = dailyIndex[0] ? { key: dailyIndex[0].key, t: new Date(dailyIndex[0].generatedAt) } : null;
  const now = latestItem?.t ?? new Date();
  const staticPages: Entry[] = [
    { loc: "/", lastmod: now, changefreq: "hourly", priority: 1 },
    { loc: "/all", lastmod: now, changefreq: "hourly", priority: 0.9 },
    { loc: "/daily", lastmod: latestDaily?.t, changefreq: "daily", priority: 0.9 },
    { loc: "/hot", lastmod: now, changefreq: "hourly", priority: 0.9 },
    { loc: "/stories", lastmod: now, changefreq: "hourly", priority: 0.8 },
    { loc: "/daily/archive", lastmod: latestDaily?.t, changefreq: "daily", priority: 0.7 },
    { loc: "/weekly", changefreq: "weekly", priority: 0.7 },
    { loc: "/monthly", changefreq: "monthly", priority: 0.6 },
    { loc: "/topics", changefreq: "daily", priority: 0.7 },
    { loc: "/agent", lastmod: now, changefreq: "weekly", priority: 0.7 },
    { loc: "/about", changefreq: "monthly", priority: 0.5 },
    { loc: "/terms", changefreq: "monthly", priority: 0.4 },
    { loc: "/privacy", changefreq: "monthly", priority: 0.4 },
    { loc: "/changelog", lastmod: now, changefreq: "weekly", priority: 0.5 },
  ];
  entries.push(...staticPages, ...staticPages.map((e) => ({ ...e, loc: e.loc === "/" ? "/en" : `/en${e.loc}` })));
  if (FEATURES.leaderboard) {
    entries.push(
      { loc: "/leaderboard", changefreq: "daily", priority: 0.8 },
      { loc: "/leaderboard/sources", changefreq: "weekly", priority: 0.5 },
      { loc: "/leaderboard/rules", changefreq: "monthly", priority: 0.4 },
    );
    for (const board of ["coding", "reasoning", "knowledge", "professional"]) entries.push({ loc: `/leaderboard/category/${board}`, changefreq: "daily", priority: 0.6 });
  }
  if (FEATURES.codexResetMonitor) entries.push({ loc: "/codex-reset", changefreq: "hourly", priority: 0.6 });
  for (const r of [
    ...dailyIndex.map((e) => ({ kind: "daily" as const, key: e.key, at: e.generatedAt })),
    ...weeklyIndex.map((e) => ({ kind: "weekly" as const, key: e.key, at: e.generatedAt })),
    ...monthlyIndex.map((e) => ({ kind: "monthly" as const, key: e.key, at: e.generatedAt })),
  ]) {
    entries.push({ loc: `/${r.kind}/${r.key}`, lastmod: new Date(r.at), changefreq: r.kind === "daily" ? "never" : "monthly", priority: 0.6 });
  }
  // Topic hubs only: paginated topic pages stay linked from the hub but are kept out of the sitemap so crawl
  // budget goes to the hub and the items (AIHOT likewise keeps its topic pages out of crawl promises).
  for (const t of await topicPageCounts()) {
    if (!t.indexable) continue;
    entries.push({ loc: `/topics/${t.slug}`, lastmod: t.latest ?? null, changefreq: "daily", priority: 0.6 });
  }
  // Stories with reports of their own; pages that only gather reports grouped elsewhere are reachable but not listed.
  const stories = await sql<{ public_id: string; latest_at: Date | null }[]>`
    SELECT public_id::text, latest_at FROM stories WHERE merged_into IS NULL AND title ~ ${CJK_COPY_PATTERN} AND EXISTS (
      SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
      WHERE f.story_id = stories.id AND fa.role = ANY(${FACT_MEMBER_ROLES}) AND p.visibility = 'public' AND p.eligible
        AND ${releasedCondition(readAt)})
    ORDER BY latest_at DESC NULLS LAST LIMIT 500`;
  for (const s of stories) entries.push({ loc: `/story/${s.public_id}`, lastmod: s.latest_at, changefreq: "daily", priority: 0.5 });
  if (FEATURES.leaderboard) for (const loc of await leaderboardDetailUrls()) entries.push({ loc, changefreq: "weekly", priority: 0.4 });
  // Indexable item pages — minus anything the release gate still holds back.
  const room = Math.max(0, MAX_URLS - entries.length);
  const items = room === 0 ? [] : await sql<{ id: string; t: Date }[]>`
    SELECT p.article_id AS id, p.updated_at AS t FROM publications p
    WHERE p.visibility = 'public' AND p.indexable AND ${releasedCondition(readAt)} AND ${chineseCopyCondition()} ORDER BY p.timeline_at DESC LIMIT ${room}`;
  for (const it of items) entries.push({ loc: `/items/${it.id}`, lastmod: it.t, changefreq: "monthly", priority: 0.5 });

  // English content pages: only in strict English mode, each verified by the English gate so a page that
  // falls back to Chinese is never promised to crawlers.
  if (englishTextMode() === "strict") {
    const en: Entry[] = [];
    const enItemGate = englishReadyCondition(readAt);
    const enItems = await sql<{ id: string; t: Date }[]>`
      SELECT p.article_id AS id, p.updated_at AS t FROM publications p
      WHERE p.visibility = 'public' AND p.indexable AND ${enItemGate} ORDER BY p.timeline_at DESC LIMIT ${MAX_EN_URLS}`;
    for (const it of enItems) en.push({ loc: `/en/items/${it.id}`, lastmod: it.t, changefreq: "monthly", priority: 0.4 });
    const enStories = await sql<{ public_id: string; latest_at: Date | null }[]>`
      SELECT public_id::text, latest_at FROM stories
      WHERE merged_into IS NULL AND nullif(btrim(title_en), '') IS NOT NULL AND title_en !~ ${CJK_COPY_PATTERN}
        AND (
          (nullif(btrim(digest_en), '') IS NOT NULL AND digest_en !~ ${CJK_COPY_PATTERN})
          OR (nullif(btrim(summary_en), '') IS NOT NULL AND summary_en !~ ${CJK_COPY_PATTERN})
        ) AND EXISTS (
        SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
        WHERE f.story_id = stories.id AND fa.role = ANY(${FACT_MEMBER_ROLES}) AND p.visibility = 'public' AND p.eligible
          AND ${releasedCondition(readAt)})
      ORDER BY latest_at DESC NULLS LAST LIMIT ${Math.max(0, MAX_EN_URLS - en.length)}`;
    for (const s of enStories) en.push({ loc: `/en/story/${s.public_id}`, lastmod: s.latest_at, changefreq: "daily", priority: 0.4 });
    const enCounts = new Map((await topicPageCounts(readAt, "en")).map((t) => [t.slug, t]));
    const enTopics = await sql<{ slug: string; name_en: string | null; dormant_at: Date | null }[]>`
      SELECT slug, name_en, dormant_at FROM topics WHERE nullif(btrim(name_en), '') IS NOT NULL AND dormant_at IS NULL ORDER BY position`;
    for (const t of enTopics) {
      const c = enCounts.get(t.slug);
      if (!c?.indexable) continue;
      en.push({ loc: `/en/topics/${t.slug}`, lastmod: c.latest ?? null, changefreq: "daily", priority: 0.4 });
    }
    const [enDailies, enWeeklies, enMonthlies] = await Promise.all([
      listReports("daily", undefined, "en"),
      listReports("weekly", undefined, "en"),
      listReports("monthly", undefined, "en"),
    ]);
    const enReportKeys = new Set([
      ...enDailies.map((r) => `daily:${r.key}`),
      ...enWeeklies.map((r) => `weekly:${r.key}`),
      ...enMonthlies.map((r) => `monthly:${r.key}`),
    ]);
    for (const [kind, index] of [["daily", dailyIndex], ["weekly", weeklyIndex], ["monthly", monthlyIndex]] as const) {
      for (const r of index) {
        if (!enReportKeys.has(`${kind}:${r.key}`)) continue;
        en.push({ loc: `/en/${kind}/${r.key}`, lastmod: new Date(r.generatedAt), changefreq: kind === "daily" ? "never" : "monthly", priority: 0.4 });
      }
    }
    entries.push(...en.slice(0, MAX_EN_URLS));
  }
  return entries.slice(0, MAX_URLS + MAX_EN_URLS);
}

// Kept as a tiny helper so buildEntries reads like the page gate it mirrors (the SQL fragments are pulled in above).
function selectedChineseCondition(readAt: Date) {
  return sql`p.visibility = 'public' AND p.selected AND ${releasedCondition(readAt)} AND ${chineseCopyCondition()}`;
}

async function buildNews(readAt: Date): Promise<NewsRow[]> {
  const since = new Date(readAt.getTime() - 48 * 3600_000);
  return sql<NewsRow[]>`
    SELECT p.article_id AS id, p.title, coalesce(p.published_at, p.discovered_at) AS pub, p.updated_at AS t
    FROM publications p
    WHERE p.visibility = 'public' AND p.indexable AND ${releasedCondition(readAt)} AND ${chineseCopyCondition()}
      AND coalesce(p.published_at, p.discovered_at) >= ${since} AND coalesce(p.published_at, p.discovered_at) <= ${readAt}
    ORDER BY pub DESC LIMIT ${NEWS_LIMIT}`;
}

async function buildBundle(readAt = new Date()): Promise<SitemapBundle> {
  const entries = await buildEntries(readAt);
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const name = shardOf(e);
    const list = groups.get(name);
    if (list) list.push(e); else groups.set(name, [e]);
  }
  const shards: Record<string, string> = {};
  const indexItems: Array<{ name: string; lastmod: Date | null }> = [];
  for (const [name, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    shards[name] = urlsetXml(list);
    const max = list.reduce<number>((m, e) => Math.max(m, e.lastmod instanceof Date ? e.lastmod.getTime() : 0), 0);
    indexItems.push({ name, lastmod: max ? new Date(max) : null });
  }
  const news = await buildNews(readAt);
  if (news.length) {
    shards.news = newsXml(news);
    indexItems.push({ name: "news", lastmod: news[0]?.t ?? readAt });
  }
  indexItems.sort((a, b) => a.name.localeCompare(b.name));
  const index = indexXml(indexItems);
  const enItems = indexItems.filter((i) => i.name.startsWith("en-"));
  // The English index also carries the shared chrome pages and the English-ready feeds are listed in /en/llms.txt.
  const enIndex = indexXml(enItems.length ? enItems : indexItems.filter((i) => i.name === "pages"));
  return { index, enIndex, shards };
}

const sitemap = cached(refreshBundle, { freshMs: TTL_MS, maxStaleMs: 60 * 60_000 });

export function sitemapXml(): Promise<string> {
  return sitemap.get().then((b) => b.index);
}

export function enSitemapXml(): Promise<string> {
  return sitemap.get().then((b) => b.enIndex);
}

export async function sitemapShardXml(name: string): Promise<string | null> {
  if (!/^[a-z0-9-]+$/.test(name)) return null;
  const bundle = await sitemap.get();
  return bundle.shards[name] ?? null;
}

async function refreshBundle(): Promise<SitemapBundle> {
  try {
    const bundle = await buildBundle();
    lastGood = bundle;
    await mkdir(path.dirname(CACHE_FILE), { recursive: true });
    await writeFile(CACHE_FILE, JSON.stringify(bundle)).catch((error) => {
      console.log(JSON.stringify({ level: "warn", msg: `sitemap cache file not written: ${CACHE_FILE}`, error: String(error) }));
    });
    return bundle;
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "sitemap build failed; serving last good bundle", error: String(error) }));
    if (lastGood) return lastGood;
    try {
      const cachedBundle = JSON.parse(await readFile(CACHE_FILE, "utf8")) as SitemapBundle;
      if (cachedBundle && typeof cachedBundle.index === "string" && cachedBundle.shards) {
        lastGood = cachedBundle;
        return cachedBundle;
      }
    } catch { /* fall through and report the original error */ }
    throw error;
  }
}

/** Kept for callers that imported the old single-file helper. */
export const SITEMAP_CACHE_FILE = CACHE_FILE;
