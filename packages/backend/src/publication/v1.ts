// v1 items and the selected sync (snapshot + changes), read from the same public read layer.
import type { PublicApiCategoryKey } from "@aihot/contracts/taxonomy";
import { hasChineseCopy, isLabelOnlyCopy } from "@aihot/contracts/copy";
import { sql, type Db } from "../db.ts";
import { decodeCursor, encodeCursor, InvalidCursorError, queryBinding } from "../lib/cursor.ts";
import { newShortId } from "../lib/ids.ts";
import { categoryCondition, API_ITEM_COLUMNS, API_ITEM_FROM, listedCondition, selectedCondition, type ApiItemRow } from "./items.ts";
import { publicMatchCondition, searchTerms, withSearchCapacity } from "./pool.ts";
import { sourceNameFor } from "./source-name.ts";
import { v1Payload, type V1ItemPayload } from "./publish.ts";
import type { SiteLang } from "@aihot/contracts/site";

export interface V1ItemsQuery {
  mode: "selected" | "all";
  window: "24h" | "7d";
  by: "timeline" | "published";
  category: PublicApiCategoryKey | null;
  q: string | null;
  limit: number;
  cursor: string | null;
  /** Read language (default zh). "en" uses the English membership gate and English copy where the current revision has it. */
  lang?: SiteLang;
}

export interface V1ItemsResult {
  schemaVersion: 1;
  query: { mode: string; category: string | null; window: string; q: string | null; by: string; ordering: string; lang?: "en" };
  items: V1ItemPayload[];
  page: { count: number; hasMore: boolean; nextCursor: string | null };
}

/**
 * One public API item, projected into the requested language. Chinese is unchanged from the original
 * projection. English follows the same rules as the /en reading layer (toItemSummary):
 * title/summary use the English revision when it matches, else the source's original headline / Chinese
 * summary in fallback mode; the recommended reason never falls back to Chinese; source names prefer name_en.
 */
export function rowToV1(row: ApiItemRow, lang: SiteLang = "zh"): V1ItemPayload {
  if (lang !== "en") {
    return v1Payload({
      articleId: row.id, title: row.title, originalTitle: row.original_title, summary: row.summary, sourceName: row.source_name,
      url: row.url, publishedAt: row.published_at, discoveredAt: row.discovered_at, category: row.category,
      score: row.score === null ? null : Number(row.score), selected: row.selected, reason: row.reason,
    });
  }
  const fresh = row.english_source_revision !== null && row.english_source_revision === row.revision;
  const enTitle = fresh && row.title_en?.trim() && !isLabelOnlyCopy(row.title_en) && !hasChineseCopy(row.title_en) ? row.title_en.trim() : null;
  const original = row.original_title?.trim() && !hasChineseCopy(row.original_title) ? row.original_title.trim() : null;
  const title = enTitle ?? original ?? "";
  const enSummary = fresh && row.summary_en?.trim() && !isLabelOnlyCopy(row.summary_en) && !hasChineseCopy(row.summary_en) ? row.summary_en.trim() : null;
  const summary = enSummary ?? "";
  const reason = row.selected && fresh && row.reason_en?.trim() && !hasChineseCopy(row.reason_en) ? row.reason_en.trim() : null;
  const sourceName = sourceNameFor("en", row.source_name, row.source_name_en ?? null, row.url);
  return v1Payload({
    articleId: row.id, title, originalTitle: original, summary, sourceName,
    url: row.url, publishedAt: row.published_at, discoveredAt: row.discovered_at, category: row.category,
    score: row.score === null ? null : Number(row.score), selected: row.selected, reason,
  });
}

export async function v1Items(query: V1ItemsQuery, now = new Date()): Promise<V1ItemsResult> {
  const lang: SiteLang = query.lang === "en" ? "en" : "zh";
  const windowMs = query.window === "24h" ? 86400000 : 7 * 86400000;
  const windowStart = new Date(now.getTime() - windowMs);
  // The language is part of the cursor binding only when it is en: existing Chinese cursors keep their value.
  const binding = queryBinding({ m: query.mode, w: query.window, b: query.by, c: query.category, q: query.q, ...(lang === "en" ? { l: "en" } : {}) });
  // by=timeline is the site's own order: a selected item at its reading-group anchor, anything else at its timeline time.
  const sortCol = query.by === "published" ? sql`coalesce(p.published_at, p.discovered_at)` : query.mode === "selected" ? sql`p.sort_at` : sql`p.timeline_at`;
  let after: { a: number; i: string } | null = null;
  if (query.cursor) {
    const c = decodeCursor<{ a: number; i: string; c: string }>("it3", query.cursor);
    if (c.c !== binding || typeof c.a !== "number" || typeof c.i !== "string") throw new InvalidCursorError("cursor does not belong to this query");
    // The rolling window slid past the anchor: tell the client instead of returning an empty page.
    if (c.a < windowStart.getTime()) throw new InvalidCursorError("the rolling window moved past this cursor");
    after = { a: c.a, i: c.i };
  }
  const scope = query.mode === "selected" ? selectedCondition(now, lang) : sql`${listedCondition(now, lang)} AND p.eligible`;
  const terms = query.q ? searchTerms(query.q) : [];

  const run = (db: Db) => db<(ApiItemRow & { sort_at: Date })[]>`
    SELECT ${API_ITEM_COLUMNS}, ${sortCol} AS sort_at ${API_ITEM_FROM}
    WHERE ${scope} ${categoryCondition(query.category)} ${publicMatchCondition(terms)}
      AND ${sortCol} >= ${windowStart} AND ${sortCol} <= ${now}
      ${after ? sql`AND (${sortCol}, p.article_id) < (${new Date(after.a)}, ${after.i})` : sql``}
    ORDER BY ${sortCol} DESC, p.article_id DESC
    LIMIT ${query.limit + 1}`;
  const rows = terms.length ? await withSearchCapacity(run) : await run(sql);

  const page = rows.slice(0, query.limit);
  const hasMore = rows.length > query.limit;
  const last = page[page.length - 1];
  return {
    schemaVersion: 1,
    query: {
      mode: query.mode, category: query.category, window: query.window, q: query.q, by: query.by,
      ordering: query.by === "published" ? "publishedAtDesc" : "timelineDesc",
      ...(lang === "en" ? { lang: "en" as const } : {}),
    },
    items: page.map((row) => rowToV1(row, lang)),
    page: {
      count: page.length,
      hasMore,
      nextCursor: hasMore && last ? encodeCursor("it3", { a: last.sort_at.getTime(), i: last.id, c: binding }) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Selected sync
// ---------------------------------------------------------------------------

export class SnapshotRequiredError extends Error {}

const SYNC_PREFIX = "ax1"; // any other watermark answers 409

/**
 * Ledger epoch: changes whenever the ledger is rebuilt (e.g. after an import), invalidating old watermarks.
 * Read on every call rather than held in this process — a cached copy is exactly the bug it is meant to
 * catch. A rebuild replaces the epoch, and a process still holding the old one would keep accepting
 * watermarks from before it, so `selectedChanges` would answer a truncated diff where the honest answer is
 * 409 SnapshotRequired. This is one lookup of one row by its primary key, on a route clients poll.
 */
export async function ledgerEpoch(): Promise<string> {
  const [row] = await sql<{ value: { epoch: string } }[]>`SELECT value FROM settings WHERE key = 'selected_ledger_epoch'`;
  if (row) return row.value.epoch;
  const epoch = newShortId(6);
  await sql`INSERT INTO settings (key, value) VALUES ('selected_ledger_epoch', ${sql.json({ epoch })}) ON CONFLICT (key) DO NOTHING`;
  const [again] = await sql<{ value: { epoch: string } }[]>`SELECT value FROM settings WHERE key = 'selected_ledger_epoch'`;
  return again!.value.epoch;
}

/**
 * Highest sequence whose entries (and all earlier ones) have passed the release gate.
 *
 * 2026-11-04 独立审计 ①：原来只要有一行 `visible_at > now`（一次误写、一个跑偏的
 * `releasedAt` 就够），`min(seq)-1` 就永远停在它前一位，把整个 v1 水位钉死；而 worker 里
 * 没有任何「到期就放行」的作业去解这个死结。真实的待放行窗口只有
 * `selectedVisibleAfterSeconds`（默认 180 秒）加报告编排的余量，所以这里只看地平线
 * 之内的行：更远的行不参与水位计算（它们本来就 invisible，到期后由自己的 `visible_at`
 * 决定）。这样一条坏数据最多影响一天，不会永久钉死所有人。
 */
const WATERMARK_HORIZON_MS = 24 * 3600_000;

export async function effectiveWatermark(now = new Date()): Promise<number> {
  const horizon = new Date(now.getTime() + WATERMARK_HORIZON_MS);
  const [row] = await sql<{ w: number }[]>`
    SELECT coalesce((SELECT min(seq) - 1 FROM selected_ledger WHERE visible_at > ${now} AND visible_at <= ${horizon}),
                    (SELECT coalesce(max(seq), 0) FROM selected_ledger)) AS w`;
  return Number(row?.w ?? 0);
}

function minimalOf(item: V1ItemPayload) {
  return {
    id: item.id, title: item.title, source: item.source, publishedAt: item.publishedAt, discoveredAt: item.discoveredAt,
    category: item.category, score: item.score, selected: item.selected, links: { aihot: item.links.aihot },
  };
}

// Drop unused wide fields before crossing the database connection; minimalOf remains the output
// whitelist, preserving its omission of absent keys and all existing null values.
function ledgerPayload(minimal: boolean, payload = sql`payload`) {
  return minimal ? sql`(${payload} - ARRAY['originalTitle', 'summary', 'reason', 'attribution']::text[]) #- '{links,original}'` : payload;
}

export interface SnapshotQuery {
  fields?: "default" | "minimal";
  limit: number;
  page: string | null;
}

export async function selectedSnapshot(q: SnapshotQuery, now = new Date()) {
  const epoch = await ledgerEpoch();
  let fields = q.fields ?? "default";
  let w: number;
  let afterId = "";
  let asOf: string;
  if (q.page) {
    const p = decodeCursor<{ k: string; e: string; w: number; f: string; a: string; t: string }>(SYNC_PREFIX, q.page);
    if (p.k !== "page" || p.e !== epoch || (p.f !== "default" && p.f !== "minimal") ||
        (q.fields !== undefined && p.f !== q.fields) || typeof p.w !== "number" ||
        // `t` 是这一页的"截至时刻"，客户端能自填（token 不签名），所以它必须是一个能用的时间：
        // 原先不校验，`t:"zzz"` 会让下游的时间比较抛错、对外回 503「稍后再试」（该回 400 invalid_cursor），
        // `t:123` 则静默给一个空页还写着 hasMore:false。
        typeof p.t !== "string" || !Number.isFinite(Date.parse(p.t))) throw new InvalidCursorError("page token does not match this snapshot");
    // Only the first page defaults to full fields; continuations inherit their original projection.
    fields = p.f;
    // The page token is unsigned base64 (see lib/cursor.ts), so `w` is whatever a client sent: clamp it
    // to the watermark the release gate allows, or a hand-written token reads selected entries that are
    // still inside their ~180 s embargo. `changes` already refuses a watermark it did not issue.
    w = Math.min(p.w, await effectiveWatermark(now));
    afterId = p.a;
    asOf = p.t;
  } else {
    w = await effectiveWatermark(now);
    asOf = now.toISOString();
  }
  // The set as of the watermark, less anything taken out of the selected set since: a withdrawal waiting
  // behind a not-yet-released entry must not reach new snapshots. Its remove still follows in changes,
  // which the client applies as a no-op.
  //
  // Membership is read from `publications` through `selectedCondition` — the one expression every exit
  // uses — and not from `selected_state`. The state table is a write-side diff (its `payload_hash` decides
  // whether the next change appends a row); nothing ever cleaned it when an article row was deleted, so an
  // entry could stay "in the set" after the item itself was gone. Measured 2026-10-05 in the CI database:
  // 1055 `in_set` rows whose article no longer existed, which the snapshot handed to Agents as live items
  // with pages that 404. Deriving the set from the live publication makes the same statement the site
  // already makes: no page, no entry.
  const rows = await sql<{ article_id: string; payload: V1ItemPayload }[]>`
    SELECT latest.article_id, ${ledgerPayload(fields === "minimal", sql`latest.payload`)} AS payload FROM (
      SELECT DISTINCT ON (article_id) article_id, op, payload FROM selected_ledger
      WHERE seq <= ${w} AND article_id > ${afterId}
      ORDER BY article_id, seq DESC
    ) latest
    JOIN publications p ON p.article_id = latest.article_id AND ${selectedCondition(new Date(asOf))}
    WHERE latest.op = 'upsert'
    ORDER BY latest.article_id
    LIMIT ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const hasMore = rows.length > q.limit;
  const last = page[page.length - 1];
  return {
    schemaVersion: 1 as const,
    asOf,
    fields,
    cursor: encodeCursor(SYNC_PREFIX, { k: "sync", e: epoch, w, f: fields }),
    count: page.length,
    hasMore,
    nextPage: hasMore && last ? encodeCursor(SYNC_PREFIX, { k: "page", e: epoch, w, f: fields, a: last.article_id, t: asOf }) : null,
    items: page.map((r) => (fields === "minimal" ? minimalOf(r.payload) : r.payload)),
  };
}

export async function selectedChanges(q: { cursor: string; limit: number }, now = new Date()) {
  const epoch = await ledgerEpoch();
  let c: { k: string; e: string; w: number; f: "default" | "minimal" };
  try {
    c = decodeCursor(SYNC_PREFIX, q.cursor);
  } catch {
    throw new SnapshotRequiredError("unknown watermark");
  }
  if (c.k !== "sync" || c.e !== epoch || typeof c.w !== "number" || (c.f !== "default" && c.f !== "minimal")) {
    throw new SnapshotRequiredError("watermark from another ledger epoch or format");
  }
  const w = await effectiveWatermark(now);
  if (c.w > w) {
    const [max] = await sql<{ m: number }[]>`SELECT coalesce(max(seq), 0) AS m FROM selected_ledger`;
    if (c.w > Number(max?.m ?? 0)) throw new SnapshotRequiredError("watermark is ahead of this ledger");
  }
  // Membership is checked on the way out, exactly as the snapshot checks it: an `upsert` whose item no
  // longer passes the site's own selected gate is delivered as a `remove`. Without this, the ledger was a
  // record of what was once selected, and a client that missed the removal — because the article row was
  // deleted (`publish.ts:154` returns before any ledger write when the article is gone, and
  // `scripts/delete-sources.ts` deletes rows outright), or because a bare UPDATE retired it past
  // `publishArticle` — kept an entry whose page 404s forever. Measured 2026-10-05 in the local database:
  // 66 latest-`upsert` rows, 18 of them failing the gate (11 with the article still present, 7 with it
  // deleted), and none of the 18 had a `remove` anywhere in the ledger.
  const rows = await sql<{ seq: number; article_id: string; op: "upsert" | "remove"; changed_at: Date; payload: V1ItemPayload | null; live: boolean }[]>`
    SELECT seq, article_id, op, changed_at, ${ledgerPayload(c.f === "minimal")} AS payload,
           EXISTS (SELECT 1 FROM publications p WHERE p.article_id = selected_ledger.article_id AND ${selectedCondition(now)}) AS live
    FROM selected_ledger
    WHERE seq > ${c.w} AND seq <= ${w}
    ORDER BY seq LIMIT ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const hasMore = rows.length > q.limit;
  const nextW = page.length ? page[page.length - 1]!.seq : Math.max(c.w, 0);
  return {
    schemaVersion: 1 as const,
    fields: c.f,
    cursor: encodeCursor(SYNC_PREFIX, { k: "sync", e: epoch, w: nextW, f: c.f }),
    count: page.length,
    hasMore,
    changes: page.map((r) =>
      r.op === "remove" || !r.live
        ? { op: "remove" as const, changedAt: r.changed_at.toISOString(), id: r.article_id }
        : { op: "upsert" as const, changedAt: r.changed_at.toISOString(), item: c.f === "minimal" ? minimalOf(r.payload!) : r.payload! },
    ),
  };
}
