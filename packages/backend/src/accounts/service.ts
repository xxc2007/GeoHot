// Reader accounts: optional email + 6-digit code sign-in and cross-device sync of stars / read /
// preferences. Anonymous reading never touches this module. Secrets are never stored: codes are
// HMACs with SESSION_SECRET, session tokens are SHA-256 hashes, and the network source is a keyed hash
// kept only for rate limiting (deleted after 2 days).
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { ARTICLE_ID_PATTERN } from "@aihot/contracts/taxonomy";
import {
  ACCOUNT_DOC_COLLECTIONS,
  ACCOUNT_DOC_LIMITS,
  ACCOUNT_PREF_KEYS,
  DEFAULT_AVATAR,
  isAvatarValue,
  isNicknameValue,
  uploadedAvatarFile,
  type AccountPurpose,
  type ReaderAccount,
} from "@aihot/contracts/account";
import { config, credential } from "../config.ts";
import { sql, type Tx } from "../db.ts";
import { parseCookies } from "../admin/auth.ts";
import { sha256 } from "../lib/ids.ts";
import { accountLoginAvailable, sendAccountCodeEmail } from "./mail.ts";
import { removeAvatarFile } from "./avatar-store.ts";

export const READER_SESSION_COOKIE = "geohot_reader";
export const SESSION_DAYS = 90;
export const CODE_TTL_MINUTES = 10;
export const CODE_MAX_ATTEMPTS = 5;
const CODE_TTL_MS = CODE_TTL_MINUTES * 60_000;
const RESEND_COOLDOWN_S = 60;
const EMAIL_HOUR_LIMIT = 5;
const EMAIL_DAY_LIMIT = 10;
const IP_HOUR_LIMIT = 10;
const IP_DAY_LIMIT = 30;
const DEFAULT_GLOBAL_DAY_LIMIT = 200;
const SYNC_WRITES_PER_MINUTE = 60;
const VERIFY_PER_IP_15_MIN = 30;
const SHANGHAI_OFFSET_MS = 8 * 3600_000;

export class AccountError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  readonly triesLeft?: number;
  constructor(status: number, code: string, message: string, extra: { retryAfter?: number; triesLeft?: number } = {}) {
    super(message);
    this.name = "AccountError";
    this.status = status;
    this.code = code;
    if (extra.retryAfter !== undefined) this.retryAfter = extra.retryAfter;
    if (extra.triesLeft !== undefined) this.triesLeft = extra.triesLeft;
  }
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (/[\r\n\0]/.test(email)) return null;
  return email;
}

function secret(): string {
  return credential("auth", "SESSION_SECRET") ?? config.siteUrl;
}

export function hashCode(email: string, purpose: AccountPurpose, code: string): string {
  return createHmac("sha256", `geohot-login-code:${secret()}`).update(`${email}|${purpose}|${code}`).digest("hex");
}

export function hashIp(ip: string): string {
  return createHmac("sha256", `geohot-account-ip:${secret()}`).update(ip || "unknown").digest("hex").slice(0, 32);
}

function shanghaiDayStart(now: number): number {
  const shifted = new Date(now + SHANGHAI_OFFSET_MS);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - SHANGHAI_OFFSET_MS;
}

function globalDayLimit(): number {
  const raw = process.env.ACCOUNT_MAIL_DAILY_LIMIT;
  const n = raw ? Number(raw) : DEFAULT_GLOBAL_DAY_LIMIT;
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_GLOBAL_DAY_LIMIT;
}

function secondsUntil(targetMs: number, now: number): number {
  return Math.max(1, Math.ceil((targetMs - now) / 1000));
}

function parsePurpose(raw: unknown): AccountPurpose {
  if (raw === undefined || raw === null || raw === "") return "login";
  if (raw === "login" || raw === "logout-all" || raw === "delete") return raw;
  throw new AccountError(400, "invalid_request", "不支持的验证码用途。");
}

async function cleanupOldRows(): Promise<void> {
  await sql`DELETE FROM reader_login_codes WHERE created_at < now() - interval '2 days'`;
  await sql`DELETE FROM reader_sessions WHERE expires_at < now()`;
  // 浏览记录有保留期：超过 ${HISTORY_RETENTION_DAYS} 天没有再次打开的条目由这里兜底清掉（写入时也会就
  // 地裁剪，这一条只是防止某个账号长期不再上报时旧行一直留着）。
  await sql`DELETE FROM reader_history WHERE last_opened_at < now() - (${HISTORY_RETENTION_DAYS} * interval '1 day')`;
  // Uploaded avatars that were never referenced by the sync document (or were replaced during a
  // failed sync) are swept after a day; files are removed after their rows are deleted.
  const orphans = await sql<{ file_name: string }[]>`
    SELECT v.file_name FROM reader_avatars v
    LEFT JOIN reader_account_data d ON d.account_id = v.account_id
    WHERE v.updated_at < now() - interval '1 day'
      AND COALESCE(d.doc->'prefs'->'avatar'->>'v', '') <> ('img:' || v.file_name)`;
  for (const row of orphans) {
    await sql`DELETE FROM reader_avatars WHERE file_name = ${row.file_name}`;
    await removeAvatarFile(row.file_name).catch(() => {});
  }
}

// --- verification attempt window (per client address, in memory) ---
const verifyAttempts = new Map<string, number[]>();
const SYNC_WINDOWS = new Map<string, number[]>();

export function admitVerify(ip: string, now = Date.now()): boolean {
  const key = hashIp(ip);
  const list = (verifyAttempts.get(key) ?? []).filter((t) => now - t < 15 * 60_000);
  if (list.length >= VERIFY_PER_IP_15_MIN) {
    verifyAttempts.set(key, list);
    return false;
  }
  list.push(now);
  verifyAttempts.set(key, list);
  if (verifyAttempts.size > 10_000) {
    for (const [k, v] of verifyAttempts) if (!v.length || now - v[v.length - 1]! > 15 * 60_000) verifyAttempts.delete(k);
  }
  return true;
}

/** Test helper: forget in-memory attempt and sync windows. */
export function resetAccountRateState(): void {
  verifyAttempts.clear();
  SYNC_WINDOWS.clear();
}

async function checkSendLimits(email: string, ipHash: string, now: number, purpose: AccountPurpose): Promise<void> {
  const dayStartMs = shanghaiDayStart(now);
  const dayStart = new Date(dayStartMs);
  const [emailRow] = await sql<{ last_at: Date | null; hour_count: number; hour_oldest: Date | null; day_count: number }[]>`
    SELECT max(created_at) FILTER (WHERE purpose = ${purpose}) AS last_at,
           count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour_count,
           min(created_at) FILTER (WHERE created_at > now() - interval '1 hour') AS hour_oldest,
           count(*) FILTER (WHERE created_at >= ${dayStart})::int AS day_count
    FROM reader_login_codes WHERE email = ${email}`;
  const [globalRow] = await sql<{ day_count: number }[]>`
    SELECT count(*)::int AS day_count FROM reader_login_codes WHERE created_at >= ${dayStart}`;
  const [ipRow] = await sql<{ hour_count: number; hour_oldest: Date | null; day_count: number }[]>`
    SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour_count,
           min(created_at) FILTER (WHERE created_at > now() - interval '1 hour') AS hour_oldest,
           count(*) FILTER (WHERE created_at >= ${dayStart})::int AS day_count
    FROM reader_login_codes WHERE ip_hash = ${ipHash}`;

  // Daily caps come first so "today's codes are used up" is not hidden behind a 60-second cooldown.
  if (emailRow && emailRow.day_count >= EMAIL_DAY_LIMIT) {
    throw new AccountError(429, "mail_full", "今天的验证码发完了，明天再试。", { retryAfter: secondsUntil(dayStartMs + 86400_000, now) });
  }
  if (globalRow && globalRow.day_count >= globalDayLimit()) {
    throw new AccountError(429, "mail_full", "今天的验证码发完了，明天再试。", { retryAfter: secondsUntil(dayStartMs + 86400_000, now) });
  }
  if (emailRow?.last_at) {
    const since = now - emailRow.last_at.getTime();
    if (since < RESEND_COOLDOWN_S * 1000) {
      throw new AccountError(429, "too_many", "刚发过验证码，请稍后再试。", { retryAfter: Math.max(1, Math.ceil((RESEND_COOLDOWN_S * 1000 - since) / 1000)) });
    }
  }
  if (emailRow && emailRow.hour_count >= EMAIL_HOUR_LIMIT) {
    const oldest = emailRow.hour_oldest?.getTime() ?? now;
    throw new AccountError(429, "too_many", "发得太频繁了，请稍后再试。", { retryAfter: secondsUntil(oldest + 3600_000, now) });
  }
  if (ipRow && ipRow.day_count >= IP_DAY_LIMIT) {
    throw new AccountError(429, "too_many", "发得太频繁了，请稍后再试。", { retryAfter: secondsUntil(dayStartMs + 86400_000, now) });
  }
  if (ipRow && ipRow.hour_count >= IP_HOUR_LIMIT) {
    const oldest = ipRow.hour_oldest?.getTime() ?? now;
    throw new AccountError(429, "too_many", "发得太频繁了，请稍后再试。", { retryAfter: secondsUntil(oldest + 3600_000, now) });
  }
}

export interface RequestCodeInput {
  email: unknown;
  purpose?: unknown;
  ip: string;
}

export interface RequestCodeResult {
  retryAfter: number;
}

export async function requestCode(input: RequestCodeInput): Promise<RequestCodeResult> {
  if (!accountLoginAvailable()) throw new AccountError(503, "mail_off", "邮箱登录暂时用不了，请稍后再试。");
  const email = normalizeEmail(input.email);
  if (!email) throw new AccountError(400, "invalid_email", "邮箱格式不正确。");
  const purpose = parsePurpose(input.purpose);
  const ipHash = hashIp(input.ip);
  const now = Date.now();

  if (Math.random() < 0.05) await cleanupOldRows().catch(() => {});
  await checkSendLimits(email, ipHash, now, purpose);

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const codeHash = hashCode(email, purpose, code);
  const expiresAt = new Date(now + CODE_TTL_MS);
  const [account] = await sql<{ id: string }[]>`SELECT id FROM reader_accounts WHERE email = ${email}`;
  // 非登录用途只对已有账号发信，但响应与是否发信保持一致，不暴露邮箱是否注册过。
  const shouldSend = purpose === "login" || !!account;

  await sql.begin(async (tx) => {
    await tx`UPDATE reader_login_codes SET consumed_at = now() WHERE email = ${email} AND purpose = ${purpose} AND consumed_at IS NULL`;
    await tx`INSERT INTO reader_login_codes (email, purpose, code_hash, expires_at, ip_hash, created_at)
             VALUES (${email}, ${purpose}, ${codeHash}, ${expiresAt}, ${ipHash}, now())`;
  });

  if (shouldSend) {
    try {
      await sendAccountCodeEmail(email, code, purpose, CODE_TTL_MINUTES);
    } catch (error) {
      // Do not log the code or the address; the reason is enough for the operator.
      console.error(JSON.stringify({ level: "error", msg: "account code mail failed", reason: String(error instanceof Error ? error.message : error).slice(0, 200) }));
      throw new AccountError(503, "temporarily_unavailable", "验证码邮件暂时发不出去，请稍后再试。");
    }
  }
  return { retryAfter: RESEND_COOLDOWN_S };
}

type ConsumeOutcome = { ok: true } | { ok: false; error: AccountError };

async function consumeCodeInTx(tx: Tx, email: string, purpose: AccountPurpose, code: string, now: number): Promise<ConsumeOutcome> {
  const rows = await tx<{ id: number; code_hash: string; attempts: number; expires_at: Date }[]>`
    SELECT id, code_hash, attempts, expires_at FROM reader_login_codes
    WHERE email = ${email} AND purpose = ${purpose} AND consumed_at IS NULL
    ORDER BY id DESC LIMIT 1 FOR UPDATE`;
  const row = rows[0];
  if (!row) return { ok: false, error: new AccountError(400, "code_expired", "验证码已失效，请重新获取。") };
  if (row.expires_at.getTime() <= now) {
    await tx`UPDATE reader_login_codes SET consumed_at = now() WHERE id = ${row.id}`;
    return { ok: false, error: new AccountError(400, "code_expired", "验证码已过期，请重新获取。") };
  }
  if (!/^\d{6}$/.test(code)) return { ok: false, error: new AccountError(400, "invalid_request", "请输入 6 位数字验证码。") };
  const expected = Buffer.from(row.code_hash, "hex");
  const given = Buffer.from(hashCode(email, purpose, code), "hex");
  const matched = expected.length === given.length && timingSafeEqual(expected, given);
  if (!matched) {
    const attempts = row.attempts + 1;
    const exhausted = attempts >= CODE_MAX_ATTEMPTS;
    await tx`UPDATE reader_login_codes
             SET attempts = ${attempts}, consumed_at = CASE WHEN ${exhausted} THEN now() ELSE consumed_at END
             WHERE id = ${row.id}`;
    return { ok: false, error: new AccountError(400, "wrong_code", "验证码不对。", { triesLeft: Math.max(0, CODE_MAX_ATTEMPTS - attempts) }) };
  }
  await tx`UPDATE reader_login_codes SET consumed_at = now() WHERE id = ${row.id}`;
  return { ok: true };
}

export interface VerifyResult {
  account: ReaderAccount;
  token: string;
  expiresAt: Date;
}

export async function verifyLoginCode(input: { email: unknown; code: unknown; userAgent?: string }): Promise<VerifyResult> {
  const email = normalizeEmail(input.email);
  if (!email) throw new AccountError(400, "invalid_email", "邮箱格式不正确。");
  const code = String(input.code ?? "").trim();
  const now = Date.now();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256(token);
  const expiresAt = new Date(now + SESSION_DAYS * 86400_000);

  const outcome = await sql.begin(async (tx) => {
    const consumed = await consumeCodeInTx(tx, email, "login", code, now);
    if (!consumed.ok) return consumed;
    const [account] = await tx<{ id: string; email: string }[]>`
      INSERT INTO reader_accounts (email, last_login_at) VALUES (${email}, now())
      ON CONFLICT (email) DO UPDATE SET last_login_at = now()
      RETURNING id, email`;
    if (!account) throw new Error("reader account upsert returned no row");
    await tx`INSERT INTO reader_sessions (id_hash, account_id, user_agent, expires_at)
             VALUES (${tokenHash}, ${account.id}, ${input.userAgent?.slice(0, 300) ?? null}, ${expiresAt})`;
    return { ok: true as const, account: { id: account.id, email: account.email } };
  });
  if (!outcome.ok) throw outcome.error;
  return { account: outcome.account, token, expiresAt };
}

export interface ReaderSession {
  sessionIdHash: string;
  account: ReaderAccount;
}

export async function readerSession(cookieHeader: string | undefined): Promise<ReaderSession | null> {
  const token = parseCookies(cookieHeader)[READER_SESSION_COOKIE];
  if (!token) return null;
  const idHash = sha256(token);
  const [row] = await sql<{ id_hash: string; account_id: string; email: string }[]>`
    SELECT s.id_hash, a.id AS account_id, a.email
    FROM reader_sessions s JOIN reader_accounts a ON a.id = s.account_id
    WHERE s.id_hash = ${idHash} AND s.expires_at > now()`;
  if (!row) return null;
  return { sessionIdHash: row.id_hash, account: { id: row.account_id, email: row.email } };
}

export async function endReaderSession(cookieHeader: string | undefined): Promise<void> {
  const token = parseCookies(cookieHeader)[READER_SESSION_COOKIE];
  if (token) await sql`DELETE FROM reader_sessions WHERE id_hash = ${sha256(token)}`;
}

export async function endAllReaderSessionsForEmail(emailInput: unknown, codeInput: unknown): Promise<void> {
  const email = normalizeEmail(emailInput);
  if (!email) throw new AccountError(400, "invalid_email", "邮箱格式不正确。");
  const code = String(codeInput ?? "").trim();
  const now = Date.now();
  const outcome = await sql.begin(async (tx) => {
    const consumed = await consumeCodeInTx(tx, email, "logout-all", code, now);
    if (!consumed.ok) return consumed;
    const [account] = await tx<{ id: string }[]>`SELECT id FROM reader_accounts WHERE email = ${email}`;
    if (!account) return { ok: false as const, error: new AccountError(400, "invalid_request", "这个邮箱还没有账号。") };
    await tx`DELETE FROM reader_sessions WHERE account_id = ${account.id}`;
    return { ok: true as const };
  });
  if (!outcome.ok) throw outcome.error;
}

export async function deleteReaderAccount(emailInput: unknown, codeInput: unknown): Promise<void> {
  const email = normalizeEmail(emailInput);
  if (!email) throw new AccountError(400, "invalid_email", "邮箱格式不正确。");
  const code = String(codeInput ?? "").trim();
  const now = Date.now();
  const outcome = await sql.begin(async (tx) => {
    const consumed = await consumeCodeInTx(tx, email, "delete", code, now);
    if (!consumed.ok) return consumed;
    // Collect the avatar file before the cascade removes its reader_avatars row.
    const avatars = await tx<{ file_name: string }[]>`
      SELECT v.file_name FROM reader_avatars v JOIN reader_accounts a ON a.id = v.account_id WHERE a.email = ${email}`;
    await tx`DELETE FROM reader_accounts WHERE email = ${email}`;
    await tx`DELETE FROM reader_login_codes WHERE email = ${email}`;
    return { ok: true as const, avatarFiles: avatars.map((row) => row.file_name) };
  });
  if (!outcome.ok) throw outcome.error;
  for (const file of outcome.avatarFiles) await removeAvatarFile(file).catch(() => {});
}

// --- sync document ---

function invalid(detail: string): AccountError {
  return new AccountError(400, "invalid_request", detail);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isEntryTime(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 8.64e15;
}

function isDateString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 64 && !Number.isNaN(Date.parse(v));
}

function validateStarred(raw: unknown, key: string): Record<string, unknown> {
  if (!isPlainObject(raw)) throw invalid("收藏条目格式不正确。");
  if (raw.id !== key || typeof raw.id !== "string" || !ARTICLE_ID_PATTERN.test(raw.id)) throw invalid("收藏条目的 id 与键不一致。");
  if (typeof raw.title !== "string" || raw.title.length === 0 || raw.title.length > 500) throw invalid("收藏标题不正确。");
  if (raw.summary !== null && (typeof raw.summary !== "string" || raw.summary.length > 5000)) throw invalid("收藏摘要不正确。");
  if (typeof raw.sourceName !== "string" || raw.sourceName.length > 300) throw invalid("收藏来源不正确。");
  if (!isDateString(raw.savedAt)) throw invalid("收藏时间不正确。");
  if (raw.publishedAt !== null && !isDateString(raw.publishedAt)) throw invalid("发布时间不正确。");
  if (raw.score !== null && (typeof raw.score !== "number" || !Number.isFinite(raw.score))) throw invalid("收藏评分不正确。");
  if (typeof raw.aiSelected !== "boolean") throw invalid("收藏标记不正确。");
  return {
    id: raw.id,
    title: raw.title,
    summary: raw.summary,
    sourceName: raw.sourceName,
    savedAt: raw.savedAt,
    publishedAt: raw.publishedAt,
    score: raw.score,
    aiSelected: raw.aiSelected,
  };
}

export type AccountSyncDoc = {
  v: 1;
  stars?: Record<string, { t: number; v: Record<string, unknown> | null }>;
  read?: Record<string, { t: number; v: true | null }>;
  prefs?: Record<string, { t: number; v: string | null }>;
};

function validPrefValue(key: string, value: string): boolean {
  if (key === "theme") return value === "light" || value === "dark";
  if (key === "timelineOrder") return value === "asc" || value === "desc";
  if (key === "nickname") return isNicknameValue(value);
  return isAvatarValue(value);
}

export function validateDoc(raw: unknown): AccountSyncDoc {
  if (!isPlainObject(raw) || raw.v !== 1) throw invalid("同步数据格式不正确。");
  const out: AccountSyncDoc = { v: 1 };
  for (const collection of ACCOUNT_DOC_COLLECTIONS) {
    const part = raw[collection];
    if (part === undefined) continue;
    if (!isPlainObject(part)) throw invalid("同步数据格式不正确。");
    const entries = Object.entries(part);
    const limit = collection === "stars" ? ACCOUNT_DOC_LIMITS.starsEntries : collection === "read" ? ACCOUNT_DOC_LIMITS.readEntries : ACCOUNT_DOC_LIMITS.prefsEntries;
    if (entries.length > limit) throw new AccountError(413, "too_large", "同步数据太多了，请删减后重试。");
    if (collection === "stars") {
      const stars: NonNullable<AccountSyncDoc["stars"]> = {};
      for (const [key, entry] of entries) {
        if (FORBIDDEN_KEYS.has(key) || !ARTICLE_ID_PATTERN.test(key)) throw invalid("收藏条目格式不正确。");
        if (!isPlainObject(entry) || !isEntryTime(entry.t)) throw invalid("收藏条目格式不正确。");
        stars[key] = { t: entry.t, v: entry.v === null ? null : validateStarred(entry.v, key) };
      }
      out.stars = stars;
    } else if (collection === "read") {
      const read: NonNullable<AccountSyncDoc["read"]> = {};
      for (const [key, entry] of entries) {
        if (FORBIDDEN_KEYS.has(key) || !ARTICLE_ID_PATTERN.test(key)) throw invalid("已读记录格式不正确。");
        if (!isPlainObject(entry) || !isEntryTime(entry.t)) throw invalid("已读记录格式不正确。");
        if (entry.v !== null && entry.v !== true) throw invalid("已读记录格式不正确。");
        read[key] = { t: entry.t, v: entry.v as true | null };
      }
      out.read = read;
    } else {
      const prefs: NonNullable<AccountSyncDoc["prefs"]> = {};
      for (const [key, entry] of entries) {
        if (!(ACCOUNT_PREF_KEYS as readonly string[]).includes(key)) throw invalid("偏好设置格式不正确。");
        if (!isPlainObject(entry) || !isEntryTime(entry.t)) throw invalid("偏好设置格式不正确。");
        const v = entry.v;
        if (v !== null) {
          if (typeof v !== "string" || !validPrefValue(key, v)) throw invalid("偏好设置格式不正确。");
          prefs[key] = { t: entry.t, v: key === "nickname" ? v.trim() : v };
          continue;
        }
        prefs[key] = { t: entry.t, v: null };
      }
      out.prefs = prefs;
    }
  }
  const bytes = Buffer.byteLength(JSON.stringify(out), "utf8");
  if (bytes > ACCOUNT_DOC_LIMITS.docBytes) throw new AccountError(413, "too_large", "同步数据太大了，请删减后重试。");
  return out;
}

export async function getAccountData(accountId: string): Promise<{ revision: number; doc: unknown }> {
  const [row] = await sql<{ revision: number; doc: unknown }[]>`
    SELECT revision, doc FROM reader_account_data WHERE account_id = ${accountId}`;
  if (!row) return { revision: 0, doc: null };
  return { revision: Number(row.revision), doc: row.doc };
}

function admitSyncWrite(accountId: string, now = Date.now()): boolean {
  const list = (SYNC_WINDOWS.get(accountId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= SYNC_WRITES_PER_MINUTE) {
    SYNC_WINDOWS.set(accountId, list);
    return false;
  }
  list.push(now);
  SYNC_WINDOWS.set(accountId, list);
  if (SYNC_WINDOWS.size > 5000) for (const [k, v] of SYNC_WINDOWS) if (!v.length || now - v[v.length - 1]! > 60_000) SYNC_WINDOWS.delete(k);
  return true;
}

async function settleDocAvatar(accountId: string, doc: AccountSyncDoc): Promise<AccountSyncDoc> {
  const prefs = doc.prefs;
  if (!prefs) return doc;
  const entry = prefs.avatar;
  if (!entry || entry.v === null) return doc;
  const file = uploadedAvatarFile(entry.v);
  if (!file) return doc;
  const [row] = await sql<{ account_id: string }[]>`
    SELECT account_id::text AS account_id FROM reader_avatars WHERE file_name = ${file}`;
  if (row?.account_id === accountId) return doc;
  if (row) throw invalid("头像图片不属于当前账号。");
  // A stale image reference from an older device (already replaced or deleted) becomes the built-in
  // default instead of rejecting the whole sync; the device that uploaded the new file still wins
  // on its own newer timestamp.
  return { ...doc, prefs: { ...prefs, avatar: { t: entry.t, v: DEFAULT_AVATAR } } };
}

async function removeAvatarIfUnused(accountId: string, doc: AccountSyncDoc, previousAvatar: string | null): Promise<void> {
  const [row] = await sql<{ file_name: string }[]>`
    SELECT file_name FROM reader_avatars WHERE account_id = ${accountId}`;
  if (!row) return;
  const avatar = doc.prefs?.avatar?.v;
  if (typeof avatar === "string" && uploadedAvatarFile(avatar) === row.file_name) return;
  // Delete only when the document that was stored before this write referenced this exact file:
  // a stale sync from another device (still carrying an older built-in/uploaded value) must not
  // delete a file that was just uploaded and is about to be referenced by its own sync.
  const previousFile = typeof previousAvatar === "string" ? uploadedAvatarFile(previousAvatar) : null;
  if (previousFile !== row.file_name) return;
  await sql`DELETE FROM reader_avatars WHERE account_id = ${accountId} AND file_name = ${row.file_name}`;
  await removeAvatarFile(row.file_name);
}

export async function putAccountData(accountId: string, rawBody: unknown): Promise<{ revision: number; doc: unknown }> {
  if (!isPlainObject(rawBody)) throw invalid("同步数据格式不正确。");
  const base = rawBody.base;
  if (typeof base !== "number" || !Number.isInteger(base) || base < 0) throw invalid("同步版本号不正确。");
  if (!admitSyncWrite(accountId)) throw new AccountError(429, "sync_limited", "同步太频繁，请稍后再试。", { retryAfter: 30 });
  const doc = await settleDocAvatar(accountId, validateDoc(rawBody.doc));
  const [previous] = await sql<{ avatar: string | null }[]>`
    SELECT doc->'prefs'->'avatar'->>'v' AS avatar FROM reader_account_data WHERE account_id = ${accountId}`;
  const bytes = Buffer.byteLength(JSON.stringify(doc), "utf8");
  const docJson = sql.json(doc as never);

  let rows: Array<{ revision: number; doc: unknown }>;
  if (base === 0) {
    rows = await sql<{ revision: number; doc: unknown }[]>`
      INSERT INTO reader_account_data (account_id, revision, doc, bytes, updated_at)
      VALUES (${accountId}, 1, ${docJson}, ${bytes}, now())
      ON CONFLICT (account_id) DO NOTHING
      RETURNING revision, doc`;
  } else {
    rows = await sql<{ revision: number; doc: unknown }[]>`
      UPDATE reader_account_data
      SET revision = revision + 1, doc = ${docJson}, bytes = ${bytes}, updated_at = now()
      WHERE account_id = ${accountId} AND revision = ${base}
      RETURNING revision, doc`;
  }
  const row = rows[0];
  if (!row) throw new AccountError(409, "conflict", "其他设备正在同步，稍后再试。", { retryAfter: 5 });
  await removeAvatarIfUnused(accountId, doc, previous?.avatar ?? null).catch(() => {});
  return { revision: Number(row.revision), doc: row.doc };
}

// --- browsing history reported by signed-in readers -------------------------------------------
// Only a signed-in reader reports here: the item id, when it was first and last opened, and how
// many times. Reading seconds, the per-day buckets and the local list snapshot stay in the browser.
// Rows are kept for 90 days and at most 500 per account — pruned on every write and again by
// cleanupOldRows, so an account that stops reporting still loses old rows on the next cleanup.

export const HISTORY_RETENTION_DAYS = 90;
export const HISTORY_MAX_ROWS = 500;
const HISTORY_REPORT_MAX = 200;

export interface HistoryReportItem {
  id: string;
  first: number;
  last: number;
  visits: number;
}

export interface HistoryReport {
  items: HistoryReportItem[];
  remove: string[];
  clear: boolean;
}

function readIdList(raw: unknown, field: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw invalid(`${field}格式不正确。`);
  if (raw.length > HISTORY_REPORT_MAX) throw new AccountError(413, "too_large", "一次上报的浏览记录太多了。");
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || !ARTICLE_ID_PATTERN.test(value)) throw invalid(`${field}格式不正确。`);
    out.push(value);
  }
  return out;
}

/** Validate one report: `items` are upserts (idempotent by max/least), `remove` are deletions. */
export function validateHistoryReport(raw: unknown): HistoryReport {
  if (!isPlainObject(raw)) throw invalid("浏览记录格式不正确。");
  const remove = readIdList(raw.remove, "要移除的浏览记录");
  const items: HistoryReportItem[] = [];
  if (raw.items !== undefined) {
    if (!Array.isArray(raw.items)) throw invalid("浏览记录格式不正确。");
    if (raw.items.length > HISTORY_REPORT_MAX) throw new AccountError(413, "too_large", "一次上报的浏览记录太多了。");
    for (const entry of raw.items) {
      if (!isPlainObject(entry)) throw invalid("浏览记录格式不正确。");
      const id = entry.id;
      const first = entry.first;
      const last = entry.last;
      const visits = entry.visits;
      if (typeof id !== "string" || !ARTICLE_ID_PATTERN.test(id)) throw invalid("浏览记录格式不正确。");
      if (!isEntryTime(first) || !isEntryTime(last) || last < first) throw invalid("浏览记录时间不正确。");
      if (typeof visits !== "number" || !Number.isInteger(visits) || visits < 1) throw invalid("浏览记录次数不正确。");
      items.push({ id, first, last, visits: Math.min(visits, 100000) });
    }
  }
  return { items, remove, clear: raw.clear === true };
}

/**
 * Store what this account opened. Every field only moves forward (`least` first, `greatest` last and
 * visits), so a retried or reordered report lands on the same row instead of double counting.
 */
export async function reportReaderHistory(accountId: string, rawBody: unknown): Promise<{ saved: number; removed: number }> {
  const { items, remove, clear } = validateHistoryReport(rawBody);
  if (!items.length && !remove.length && !clear) return { saved: 0, removed: 0 };
  if (!admitSyncWrite(accountId)) throw new AccountError(429, "sync_limited", "同步太频繁，请稍后再试。", { retryAfter: 30 });
  await sql.begin(async (tx) => {
    if (clear) await tx`DELETE FROM reader_history WHERE account_id = ${accountId}`;
    else if (remove.length) await tx`DELETE FROM reader_history WHERE account_id = ${accountId} AND article_id = ANY(${remove}::text[])`;
    if (items.length) {
      // to_timestamp keeps the millisecond the browser recorded, so the admin list orders by the
      // reader's own clock like the local list does.
      await tx`
        INSERT INTO reader_history (account_id, article_id, first_opened_at, last_opened_at, visits)
        SELECT ${accountId}, x.id, to_timestamp(x.first_at / 1000.0), to_timestamp(x.last_at / 1000.0), x.visits
        FROM unnest(
          ${items.map((i) => i.id)}::text[],
          ${items.map((i) => i.first)}::bigint[],
          ${items.map((i) => i.last)}::bigint[],
          ${items.map((i) => i.visits)}::int[]
        ) AS x(id, first_at, last_at, visits)
        ON CONFLICT (account_id, article_id) DO UPDATE SET
          first_opened_at = least(reader_history.first_opened_at, excluded.first_opened_at),
          last_opened_at = greatest(reader_history.last_opened_at, excluded.last_opened_at),
          visits = greatest(reader_history.visits, excluded.visits)`;
    }
    await tx`DELETE FROM reader_history WHERE account_id = ${accountId} AND last_opened_at < now() - (${HISTORY_RETENTION_DAYS} * interval '1 day')`;
    await tx`
      DELETE FROM reader_history WHERE account_id = ${accountId} AND article_id IN (
        SELECT article_id FROM reader_history WHERE account_id = ${accountId}
        ORDER BY last_opened_at DESC OFFSET ${HISTORY_MAX_ROWS})`;
  });
  return { saved: items.length, removed: remove.length };
}
