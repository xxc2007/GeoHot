// Reading the latest published hot ranking. The web shows heat values; machine exits only ranks.
import type { HotParticipant, HotStripEntry, SiteLang } from "@aihot/contracts/site";
import { workflowReadyCondition } from "../publication/readiness.ts";
import { sql } from "../db.ts";
import { CJK_COPY_PATTERN, hasChineseCopy } from "@aihot/contracts/copy";
import { proxiedImage, proxiedImageSet } from "../media/imgproxy.ts";
import { englishTextMode, textLocaleOf } from "../publication/english-policy.ts";
import { sourceNameFor } from "../publication/source-name.ts";

export interface HotEntry {
  rank: number;
  storyId: number;
  storyPublicId: string;
  title: string;
  heat: number;
  /** "unknown": the earlier participants' sources were behind on collection, so there is no comparison. */
  trend: "up" | "down" | "flat" | "new" | "unknown";
  trendPct: number | null;
  badges: Array<"surge" | "new" | "rising">;
  participantCount: number;
  sourceCount: number;
  signalCount: number;
  reportCount: number;
  sourceNames: string[];
  latestAt: string;
  firstReportAt: string;
  representativeItemId: string | null;
  representativeUrl: string | null;
  representativeSource: string | null;
  /** 精选组 first by tier, then 氛围组; tier is absent on rankings from before 2026-09-29. */
  participants: Array<{ name: string; kind: "editorial" | "signal"; tier?: string }>;
}

/** Faces are the 精选组 sources, T1 before T1.5 before T2; the rest (and 氛围组) count in "+N". */
const MAX_FACES = 6;
const TIER_ORDER = ["T1", "T1_5", "T2"];
export function tierRank(tier: string | undefined): number {
  const i = TIER_ORDER.indexOf(tier ?? "");
  return i < 0 ? TIER_ORDER.length : i;
}

export interface HotRanking {
  id: number;
  computedAt: string;
  ruleVersion: string;
  entries: HotEntry[];
  coverage: Record<string, unknown> | null;
}

const rankingPending = new Map<SiteLang, Promise<HotRanking | null>>();

/**
 * How old a board may be and still be shown as 当前热点. The job recomputes every five minutes
 * (`hot.rank` in apps/worker/src/schedules.ts), so a board older than this is not "late": 24 hours is
 * **288** of those recomputes, and every one of them found nothing — i.e. nothing in the last 48 hours
 * reached two independent participants. (This said "twenty" until 2026-10-05, which is 100 minutes: the
 * number was left behind when the window was widened, and it is the only written account an operator has
 * of how long the board has been empty.) Showing it is the honest choice while it is within a day (the
 * reader gets the last board the site can stand behind, together with its cut-off time); past a day the
 * block says it has nothing.
 */
const MAX_BOARD_AGE_HOURS = 24;

export function latestHotRanking(lang: SiteLang = "zh"): Promise<HotRanking | null> {
  let pending = rankingPending.get(lang);
  if (!pending) {
    pending = queryLatestHotRanking(lang).finally(() => { rankingPending.delete(lang); });
    rankingPending.set(lang, pending);
  }
  return pending;
}

async function queryLatestHotRanking(lang: SiteLang): Promise<HotRanking | null> {
  const [row] = await sql<{ id: number; computed_at: Date; rule_version: string; entries: HotEntry[]; evidence: Record<string, unknown> | null }[]>`
    SELECT id, computed_at, rule_version, entries, evidence FROM hot_rankings
    WHERE published AND jsonb_array_length(entries) > 0
      AND computed_at > now() - make_interval(hours => ${MAX_BOARD_AGE_HOURS})
    ORDER BY computed_at DESC LIMIT 1`;
  if (!row) return null;
  // `hot.ts` stopped publishing empty boards, and the length check also steps around the empty ones it
  // published before that — otherwise the newest empty row would hide the last board with events in it.
  // Then drop the entries the board can no longer stand behind: an event merged into another one (the group
  // step rewrites `stories.merged_into`), one whose page is gone, and one whose heading never got Chinese.
  const live = await publishableStories(row.entries.map((e) => e.storyId), lang);
  const ids = row.entries.flatMap(e => e.representativeItemId ? [e.representativeItemId] : []);
  const ready = new Set(ids.length ? (await sql<{ article_id: string }[]>`SELECT p.article_id FROM publications p WHERE p.article_id = ANY(${ids}::text[]) AND p.visibility = 'public' AND ${workflowReadyCondition()}`).map(r => r.article_id) : []);
  const entries = row.entries.filter((e) => live.has(e.storyId)).map((e, i) => ({
    ...e, rank: i + 1,
    ...(e.representativeItemId && !ready.has(e.representativeItemId)
      ? { representativeItemId: null, representativeUrl: null, representativeSource: null } : {}),
  }));
  if (entries.length === 0) return null;
  return { id: row.id, computedAt: row.computed_at.toISOString(), ruleVersion: row.rule_version, entries, coverage: row.evidence };
}

/**
 * The ids in `storyIds` that this board may still show to a reader: the event exists, has not been merged
 * away, and its own heading carries Chinese.
 *
 * The Chinese check is the same gate every other reader-facing exit applies (`chineseCopyCondition` in
 * `publication/items.ts`, reused here through its pattern constant rather than retyped). The ranking path
 * was the one exit that never referenced it: heat is computed from `stories.title`, and 482 of the 4025
 * events on production still carry a Latin-only heading — today none of them reaches two participants, but
 * a board is exactly the surface where one would embarrass the site most, because it is the only place an
 * event title is printed at 15px on the home page.
 */
async function publishableStories(storyIds: number[], lang: SiteLang = "zh"): Promise<Set<number>> {
  if (storyIds.length === 0) return new Set();
  // strict 的 /en 要求事件标题真有英文；fallback 与今天同集（CJK 标题 + 中文回退）。
  const titleGate = lang === "en" && englishTextMode() === "strict"
    ? sql`nullif(btrim(title_en), '') IS NOT NULL AND title_en !~ ${CJK_COPY_PATTERN}`
    : sql`title ~ ${CJK_COPY_PATTERN}`;
  const rows = await sql<{ id: number }[]>`
    SELECT id FROM stories WHERE id = ANY(${storyIds}::bigint[]) AND merged_into IS NULL AND ${titleGate} AND EXISTS (
      SELECT 1 FROM facts ready_f JOIN fact_articles ready_fa ON ready_fa.fact_id = ready_f.id
      JOIN publications p ON p.article_id = ready_fa.article_id JOIN sources ready_source ON ready_source.id = p.source_id
      WHERE ready_f.story_id = stories.id AND p.visibility <> 'withdrawn' AND ready_source.participation_mode = 'editorial'
        AND (NOT p.selected OR p.visible_after <= now()) AND ${workflowReadyCondition()}
    )`;
  return new Set(rows.map((r) => Number(r.id)));
}

// Faces and words change only with the ranking, so they are read once per ranking.
interface Extras {
  faces: Map<string, { icon: string | null; nameEn: string | null; canonicalUrl: string | null }>;
  texts: Map<number, { title: string; titleEn: string | null; summary: string | null; summaryEn: string | null; latest: string | null; latestEn: string | null }>;
}
let extrasCache: { rankingId: number; extras: Extras } | null = null;
const extrasPending = new Map<number, Promise<Extras>>();

async function readExtras(ranking: HotRanking): Promise<Extras> {
  if (extrasCache?.rankingId === ranking.id) return extrasCache.extras;
  const pending = extrasPending.get(ranking.id);
  if (pending) return pending;
  const load = queryExtras(ranking);
  extrasPending.set(ranking.id, load);
  try { return await load; }
  finally { extrasPending.delete(ranking.id); }
}

async function queryExtras(ranking: HotRanking): Promise<Extras> {
  const ids = ranking.entries.map((e) => e.storyId);
  const [faces, texts] = await Promise.all([
    // A participant's face: the source's icon, else the avatar on that account's latest post in the story.
    sql<{ name: string; name_en: string | null; canonical_url: string | null; icon_url: string | null; avatar: string | null }[]>`
      SELECT DISTINCT ON (s.id) s.name, s.name_en, s.canonical_url, s.icon_url, a.x_post->>'avatarUrl' AS avatar
      FROM story_signals ss JOIN sources s ON s.id = ss.source_id
      LEFT JOIN articles a ON a.id = ss.article_id AND a.x_post ? 'avatarUrl'
      WHERE ss.story_id = ANY(${ids}::bigint[])
      ORDER BY s.id, (a.id IS NULL), a.discovered_at DESC`,
    sql<{ id: number; title: string; title_en: string | null; digest: string | null; digest_en: string | null; summary: string | null; summary_en: string | null; latest: string | null; latest_en: string | null }[]>`
      SELECT id, title, title_en, digest, digest_en, summary, summary_en, latest, latest_en FROM stories WHERE id = ANY(${ids}::bigint[])`,
  ]);
  const extras: Extras = {
    faces: new Map(faces.map((f) => [f.name, { icon: f.icon_url ?? f.avatar, nameEn: f.name_en?.trim() ? f.name_en : null, canonicalUrl: f.canonical_url }])),
    texts: new Map(texts.map((t) => [Number(t.id), {
      title: t.title,
      titleEn: t.title_en?.trim() ? t.title_en : null,
      summary: t.digest ?? t.summary,
      summaryEn: t.digest_en?.trim() ? t.digest_en : (t.summary_en?.trim() ? t.summary_en : null),
      latest: t.latest,
      latestEn: t.latest_en?.trim() ? t.latest_en : null,
    }])),
  };
  extrasCache = { rankingId: ranking.id, extras };
  return extras;
}

/**
 * What the web adds to a ranking entry: participants with proxied faces in the order Faces shows them
 * (精选组 by tier, a real face before an initial within a tier, then 氛围组), the digest and the latest turn.
 */
export async function rankingExtras(ranking: HotRanking, lang: SiteLang = "zh") {
  const { faces, texts } = await readExtras(ranking);
  const en = lang === "en";
  return {
    participants: (e: HotEntry): HotParticipant[] => {
      const people = e.participants
        .map((p, i) => ({ p, i, face: faces.get(p.name) ?? null }))
        .sort((x, y) => Number(y.p.kind === "editorial") - Number(x.p.kind === "editorial") || tierRank(x.p.tier) - tierRank(y.p.tier) || Number(!!y.face?.icon) - Number(!!x.face?.icon) || x.i - y.i);
      // Every name stays for the tooltip; only visible Faces need srcSet.
      return people.map(({ p, face }, i): HotParticipant => {
        const person: HotParticipant = {
          name: sourceNameFor(en ? "en" : "zh", p.name, face?.nameEn, face?.canonicalUrl),
          kind: p.kind,
          iconUrl: proxiedImage(face?.icon ?? null, "avatar"),
          ...(face?.nameEn ? { nameEn: face.nameEn } : {}),
        };
        const srcSet = p.kind === "editorial" && i < MAX_FACES ? proxiedImageSet(face?.icon ?? null, "avatar") : undefined;
        if (srcSet) person.iconSrcSet = srcSet;
        return person;
      });
    },
    text: (e: HotEntry) => {
      const t = texts.get(e.storyId);
      // 英文页的严格口径：没有英文事件名就整行不出现；summary/latest 同样只认英文，不拿中文兜底。
      if (en && englishTextMode() === "strict") {
        const title = t?.titleEn?.trim() && !hasChineseCopy(t.titleEn) ? t.titleEn.trim() : "";
        if (!title) return { title: "", summary: null, latest: null, textLocale: "zh" as const };
        const summary = t?.summaryEn?.trim() && !hasChineseCopy(t.summaryEn) ? t.summaryEn.trim() : null;
        const latest = t?.latestEn?.trim() && !hasChineseCopy(t.latestEn) ? t.latestEn.trim() : null;
        return { title, summary, latest, textLocale: textLocaleOf(title, summary) };
      }
      const title = en ? (t?.titleEn?.trim() && !hasChineseCopy(t.titleEn) ? t.titleEn.trim() : t?.titleEn ?? e.title) : e.title;
      const summary = t ? (en ? (t.summaryEn?.trim() && !hasChineseCopy(t.summaryEn) ? t.summaryEn.trim() : t.summaryEn ?? t.summary) : t.summary) : null;
      const latest = t ? (en ? (t.latestEn?.trim() && !hasChineseCopy(t.latestEn) ? t.latestEn.trim() : t.latestEn ?? t.latest) : t.latest) : null;
      return { title, summary, latest, textLocale: textLocaleOf(title, summary) };
    },
    sourceNames: (e: HotEntry): string[] => e.sourceNames.map((name) => sourceNameFor(lang, name, faces.get(name)?.nameEn, faces.get(name)?.canonicalUrl)),
    sourceNamesEn: (e: HotEntry): string[] => e.sourceNames.map((name) => sourceNameFor("en", name, faces.get(name)?.nameEn, faces.get(name)?.canonicalUrl)),
    sourceName: (name: string): string => sourceNameFor(lang, name, faces.get(name)?.nameEn, faces.get(name)?.canonicalUrl),
  };
}

/**
 * Home "current hot" strip: up to 5 entries from the board the reader is shown, plus that board's cut-off
 * time (`asOf`) so the page can say which hour the ranking is from. An empty board is not a reason to hide
 * the block — the page then says so in one honest line and points at 全部动态 (see HotTopics). Only a
 * database with no ranking rows at all returns null, because that is a different, worse state: the block
 * must not read as "nothing is hot" when it is really "the ranking has never run here".
 */
export async function loadHotStrip(lang: SiteLang = "zh"): Promise<{ entries: HotStripEntry[]; asOf: string | null } | null> {
  const ranking = await latestHotRanking(lang);
  if (!ranking) {
    const [{ any }] = await sql<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM hot_rankings) AS any`;
    if (!any) return null;
    return { entries: [], asOf: null };
  }
  const extras = await rankingExtras(ranking, lang);
  const picked = lang === "en" && englishTextMode() === "strict"
    // 英文页只放真有英文事件名的行（先过滤再取前 5，否则前 5 条恰好都缺英文时整块会空掉）。
    ? ranking.entries.filter((e) => extras.text(e).title).slice(0, 5)
    : ranking.entries.slice(0, 5);
  return {
    asOf: ranking.computedAt,
    entries: picked.map((e) => {
      const text = extras.text(e);
      return {
        rank: e.rank,
        title: text.title,
        heat: e.heat,
        trend: e.trend,
        storyPublicId: e.storyPublicId,
        itemId: e.representativeItemId,
        participants: extras.participants(e),
        participantCount: e.participantCount,
        textLocale: text.textLocale,
      };
    }),
  };
}
