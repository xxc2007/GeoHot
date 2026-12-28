// The operator's reader pages: who has an optional account, how much they sync, when they were last
// here, and — opened on one account — that account's item-level saved list, read list and reported
// browsing history. Read-only: this module never writes, and anonymous readers never produce any of
// these rows. The privacy notice describes exactly this.
import { adminReadOrBusy } from "./admin-read.ts";

export interface ReaderRow {
  id: string;
  email: string;
  nickname: string | null;
  avatar: string | null;
  created_at: string;
  last_login_at: string | null;
  revision: number;
  bytes: number;
  synced_at: string | null;
  stars: number;
  read: number;
  sessions: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READER_PAGE_SIZE = 100;

/** One page of a single reader's item-level lists: saved, read, or reported browsing history. */
export type ReaderTab = "stars" | "read" | "history";

export interface ReaderProfile {
  id: string;
  email: string;
  nickname: string | null;
  avatar: string | null;
  created_at: string;
  last_login_at: string | null;
  revision: number;
  bytes: number;
  synced_at: string | null;
  sessions: number;
}

export interface ReaderStarRow {
  id: string;
  title: string | null;
  source_name: string | null;
  saved_at: string | null;
  published_at: string | null;
  score: number | null;
  ai_selected: boolean;
}

export interface ReaderReadRow {
  id: string;
  at: number | null;
  title: string | null;
  source_name: string | null;
}

export interface ReaderHistoryRow {
  id: string;
  first_opened_at: string | null;
  last_opened_at: string | null;
  visits: number;
  title: string | null;
  source_name: string | null;
}

export interface ReaderDetail {
  profile: ReaderProfile;
  counts: { stars: number; read: number; history: number };
  tab: ReaderTab;
  page: number;
  hasMore: boolean;
  /** The active tab's rows; the other two stay empty so one shape serves the infinite list. */
  rows: Array<ReaderStarRow | ReaderReadRow | ReaderHistoryRow>;
}

/**
 * One reader, item level, one tab at a time: the saved list (its title snapshot lives in the stored
 * document), the read list and the reported browsing history. Read and history rows hold only ids,
 * so their titles come from `publications` — an item taken down keeps its row without a title
 * instead of disappearing. Newest first, bounded per tab.
 */
export async function readerDetail(id: string, f: { tab?: unknown; page?: number } = {}): Promise<ReaderDetail | null> {
  if (!UUID_PATTERN.test(id)) return null;
  const tab: ReaderTab = f.tab === "read" || f.tab === "history" ? f.tab : "stars";
  const page = Math.max(1, Math.trunc(f.page ?? 1));
  const offset = (page - 1) * READER_PAGE_SIZE;
  const limit = READER_PAGE_SIZE + 1;
  return adminReadOrBusy(async (db) => {
    const [profile] = await db<ReaderProfile[]>`
      SELECT a.id::text AS id, a.email,
             d.doc->'prefs'->'nickname'->>'v' AS nickname,
             d.doc->'prefs'->'avatar'->>'v' AS avatar,
             a.created_at, a.last_login_at,
             COALESCE(d.revision, 0)::int AS revision,
             COALESCE(d.bytes, 0)::int AS bytes,
             d.updated_at AS synced_at,
             (SELECT count(*)::int FROM reader_sessions s WHERE s.account_id = a.id AND s.expires_at > now()) AS sessions
      FROM reader_accounts a
      LEFT JOIN reader_account_data d ON d.account_id = a.id
      WHERE a.id = ${id}`;
    if (!profile) return null;
    const [counts] = await db<Array<{ stars: number; read: number; history: number }>>`
      SELECT
        (SELECT count(*)::int FROM reader_account_data d, jsonb_each(COALESCE(d.doc->'stars', '{}'::jsonb)) e
          WHERE d.account_id = ${id} AND e.value->'v' <> 'null'::jsonb) AS stars,
        (SELECT count(*)::int FROM reader_account_data d, jsonb_each(COALESCE(d.doc->'read', '{}'::jsonb)) e
          WHERE d.account_id = ${id} AND e.value->'v' = 'true'::jsonb) AS read,
        (SELECT count(*)::int FROM reader_history h WHERE h.account_id = ${id}) AS history`;
    const stars = tab === "stars" ? await db<ReaderStarRow[]>`
      SELECT e.key AS id,
             e.value->'v'->>'title' AS title,
             e.value->'v'->>'sourceName' AS source_name,
             e.value->'v'->>'savedAt' AS saved_at,
             e.value->'v'->>'publishedAt' AS published_at,
             (e.value->'v'->>'score')::float8 AS score,
             COALESCE((e.value->'v'->>'aiSelected')::boolean, false) AS ai_selected
      FROM reader_account_data d, jsonb_each(COALESCE(d.doc->'stars', '{}'::jsonb)) e
      WHERE d.account_id = ${id} AND e.value->'v' <> 'null'::jsonb
      ORDER BY (e.value->>'t')::float8 DESC NULLS LAST
      LIMIT ${limit} OFFSET ${offset}` : [];
    const read = tab === "read" ? await db<ReaderReadRow[]>`
      SELECT e.key AS id, (e.value->>'t')::float8 AS at,
             p.title, s.name AS source_name
      FROM reader_account_data d, jsonb_each(COALESCE(d.doc->'read', '{}'::jsonb)) e
      LEFT JOIN publications p ON p.article_id = e.key
      LEFT JOIN sources s ON s.id = p.source_id
      WHERE d.account_id = ${id} AND e.value->'v' = 'true'::jsonb
      ORDER BY at DESC NULLS LAST
      LIMIT ${limit} OFFSET ${offset}` : [];
    const history = tab === "history" ? await db<ReaderHistoryRow[]>`
      SELECT h.article_id AS id, h.first_opened_at, h.last_opened_at, h.visits,
             p.title, s.name AS source_name
      FROM reader_history h
      LEFT JOIN publications p ON p.article_id = h.article_id
      LEFT JOIN sources s ON s.id = p.source_id
      WHERE h.account_id = ${id}
      ORDER BY h.last_opened_at DESC
      LIMIT ${limit} OFFSET ${offset}` : [];
    const active: Array<ReaderStarRow | ReaderReadRow | ReaderHistoryRow> =
      tab === "stars" ? stars : tab === "read" ? read : history;
    return {
      profile,
      counts: counts ?? { stars: 0, read: 0, history: 0 },
      tab,
      page,
      hasMore: active.length > READER_PAGE_SIZE,
      rows: active.slice(0, READER_PAGE_SIZE),
    };
  });
}

export async function listReaders(f: { q?: string; page?: number }) {
  const page = Math.max(1, f.page ?? 1);
  const q = f.q?.trim() ? `%${f.q.trim()}%` : null;
  return adminReadOrBusy(async (db) => {
    // The counts walk the stored jsonb document instead of trusting its `bytes`: a `v: null` entry is
    // a removal, so only entries that still hold a value are counted.
    const rows = await db<ReaderRow[]>`
      SELECT a.id::text AS id, a.email,
             d.doc->'prefs'->'nickname'->>'v' AS nickname,
             d.doc->'prefs'->'avatar'->>'v' AS avatar,
             a.created_at, a.last_login_at,
             COALESCE(d.revision, 0)::int AS revision,
             COALESCE(d.bytes, 0)::int AS bytes,
             d.updated_at AS synced_at,
             COALESCE((SELECT count(*)::int FROM jsonb_each(COALESCE(d.doc->'stars', '{}'::jsonb)) e WHERE e.value->'v' <> 'null'::jsonb), 0) AS stars,
             COALESCE((SELECT count(*)::int FROM jsonb_each(COALESCE(d.doc->'read', '{}'::jsonb)) e WHERE e.value->'v' = 'true'::jsonb), 0) AS "read",
             (SELECT count(*)::int FROM reader_sessions s WHERE s.account_id = a.id AND s.expires_at > now()) AS sessions
      FROM reader_accounts a
      LEFT JOIN reader_account_data d ON d.account_id = a.id
      WHERE (${q}::text IS NULL OR a.email ILIKE ${q})
      ORDER BY a.last_login_at DESC NULLS LAST, a.created_at DESC, a.id
      LIMIT 51 OFFSET ${(page - 1) * 50}`;
    const [summary] = await db<{ accounts: number; signed_in: number; with_data: number }[]>`
      SELECT count(*)::int AS accounts,
             count(*) FILTER (WHERE a.last_login_at IS NOT NULL)::int AS signed_in,
             count(d.account_id)::int AS with_data
      FROM reader_accounts a LEFT JOIN reader_account_data d ON d.account_id = a.id`;
    return { page, rows: rows.slice(0, 50), hasMore: rows.length > 50, summary };
  });
}
