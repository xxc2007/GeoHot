// Pure (browser-free) half of the account sync engine: how the three local collections become a
// timestamped document, how the cloud copy and this browser's copy merge (newest entry per item
// wins; a null entry is a removal), and how a merged document is read back. The same merge rules
// come from @aihot/contracts/sync, ported from upstream AIHOT's accounts module.
import { ACCOUNT_PREF_KEYS, DEFAULT_AVATAR, isAvatarValue, isNicknameValue } from "@aihot/contracts/account";
import { ARTICLE_ID_PATTERN } from "@aihot/contracts/taxonomy";
import { mergeEntries, readEntries, stableJson, type Entries } from "@aihot/contracts/sync";

export interface SyncedStarred {
  id: string;
  title: string;
  summary: string | null;
  sourceName: string;
  savedAt: string;
  publishedAt: string | null;
  score: number | null;
  aiSelected: boolean;
}

export type ThemeValue = "light" | "dark" | null;
export type TimelineValue = "desc" | "asc";

export interface LocalPrefsValue {
  theme: ThemeValue;
  timelineOrder: TimelineValue;
  /** The reader's own display name; absent or null means "use the email address". */
  nickname?: string | null;
  /** `mark:color` from the built-in avatar lists; absent means the default mark. */
  avatar?: string | null;
}

export interface LocalReaderData {
  stars: SyncedStarred[];
  read: string[];
  prefs: LocalPrefsValue;
}

export type PrefPart = Entries<string | null>;
export type StarsPart = Entries<SyncedStarred>;
export type ReadPart = Entries<true>;

export interface AccountDoc {
  v: 1;
  stars?: StarsPart;
  read?: ReadPart;
  prefs?: PrefPart;
}

export interface LocalDocPatch {
  stars?: SyncedStarred[];
  read?: string[];
  theme?: ThemeValue;
  timelineOrder?: TimelineValue;
  nickname?: string | null;
  avatar?: string | null;
}

/** Mirrors local-state.ts limits (kept here so the merge logic stays pure and testable). */
const STARRED_LIMIT = 500;
const READ_LIMIT = 5000;

function validDate(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));
}

export function normalizeStar(raw: Record<string, unknown>): SyncedStarred {
  return {
    id: String(raw.id),
    title: String(raw.title),
    summary: typeof raw.summary === "string" ? raw.summary : null,
    sourceName: typeof raw.sourceName === "string" ? raw.sourceName : "",
    savedAt: validDate(raw.savedAt) ? raw.savedAt : new Date().toISOString(),
    publishedAt: validDate(raw.publishedAt) ? raw.publishedAt : null,
    score: typeof raw.score === "number" && Number.isFinite(raw.score) ? raw.score : null,
    aiSelected: raw.aiSelected === true,
  };
}

function readStarsPart(raw: unknown): StarsPart {
  return readEntries<SyncedStarred>(raw, (value, key) => {
    if (!value || typeof value !== "object" || !ARTICLE_ID_PATTERN.test(key)) return null;
    const o = value as Record<string, unknown>;
    if (o.id !== key || typeof o.title !== "string" || !o.title) return null;
    return normalizeStar(o);
  });
}

function readReadPart(raw: unknown): ReadPart {
  return readEntries<true>(raw, (value, key) => (value === true && ARTICLE_ID_PATTERN.test(key) ? true : null));
}

/** Keep only valid entries and normalize every collection (missing collections become empty). */
export function normalizeDoc(raw: unknown): AccountDoc {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  // readEntries lets null entries through; prefs accepts explicit null (system theme).
  const prefs: PrefPart = {};
  if (obj.prefs && typeof obj.prefs === "object") {
    for (const [key, entry] of Object.entries(obj.prefs as Record<string, unknown>)) {
      if (!(ACCOUNT_PREF_KEYS as readonly string[]).includes(key) || !entry || typeof entry !== "object") continue;
      const { t, v } = entry as { t?: unknown; v?: unknown };
      if (typeof t !== "number" || !Number.isSafeInteger(t) || t < 0 || t > 8.64e15) continue;
      if (v === null) prefs[key] = { t, v: null };
      else if (key === "theme" && (v === "light" || v === "dark")) prefs[key] = { t, v };
      else if (key === "timelineOrder" && (v === "asc" || v === "desc")) prefs[key] = { t, v };
      else if (key === "nickname" && isNicknameValue(v)) prefs[key] = { t, v: v.trim() };
      else if (key === "avatar" && isAvatarValue(v)) prefs[key] = { t, v };
    }
  }
  return { v: 1, stars: readStarsPart(obj.stars), read: readReadPart(obj.read), prefs };
}

/** A short stable fingerprint per local item, used only to detect what changed since the last sync. */
export function fingerprintOf(value: unknown): string {
  const text = stableJson(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x7f4a7c15;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return `${text.length.toString(36)}.${h1.toString(36)}.${h2.toString(36)}`;
}

export function fingerprintsOf(local: LocalReaderData): Record<string, Record<string, string>> {
  const stars: Record<string, string> = {};
  for (const item of local.stars) stars[item.id] = fingerprintOf(item);
  const read: Record<string, string> = {};
  for (const id of local.read) read[id] = "1";
  const prefs: Record<string, string> = {
    theme: local.prefs.theme ?? "",
    timelineOrder: local.prefs.timelineOrder,
  };
  // Identity keys exist only when they say something: a browser that never set a nickname or a
  // non-default avatar keeps a snapshot without these keys, so the first sync after this version
  // ships edits neither — instead of reading "no nickname here" as "remove the nickname another
  // device set" and stamping that removal with the current time.
  if (local.prefs.nickname) prefs.nickname = local.prefs.nickname;
  if (local.prefs.avatar && local.prefs.avatar !== DEFAULT_AVATAR) prefs.avatar = local.prefs.avatar;
  return { stars, read, prefs };
}

function localStarsPart(stars: SyncedStarred[], stamps: Record<string, number>, prev: StarsPart, now: number): StarsPart {
  const part: StarsPart = {};
  const current = new Set<string>();
  for (const raw of stars) {
    if (!raw || typeof raw.id !== "string" || !ARTICLE_ID_PATTERN.test(raw.id) || typeof raw.title !== "string") continue;
    const item = normalizeStar(raw as unknown as Record<string, unknown>);
    current.add(item.id);
    const stamp = stamps[item.id];
    const previous = prev[item.id];
    if (stamp !== undefined) part[item.id] = { t: stamp, v: item };
    else if (previous && previous.v !== null) part[item.id] = { t: previous.t, v: item };
    else {
      const savedAt = Date.parse(item.savedAt);
      part[item.id] = { t: Number.isFinite(savedAt) && savedAt > 0 ? Math.min(savedAt, now) : now, v: item };
    }
  }
  for (const [id, previous] of Object.entries(prev)) {
    if (previous.v === null || current.has(id)) continue;
    const stamp = stamps[id];
    if (stamp !== undefined) part[id] = { t: stamp, v: null };
  }
  return part;
}

function localReadPart(ids: string[], stamps: Record<string, number>, prev: ReadPart, now: number): ReadPart {
  const part: ReadPart = {};
  ids.forEach((id, index) => {
    if (!ARTICLE_ID_PATTERN.test(id)) return;
    const stamp = stamps[id];
    const previous = prev[id];
    if (stamp !== undefined) part[id] = { t: stamp, v: true };
    else if (previous && previous.v === true) part[id] = previous;
    else part[id] = { t: Math.max(0, now - index), v: true };
  });
  return part;
}

function localPrefsPart(prefs: LocalPrefsValue, stamps: Record<string, number>, prev: PrefPart, now: number): PrefPart {
  const part: PrefPart = {};
  const themeStamp = stamps.theme;
  if (themeStamp !== undefined) part.theme = { t: themeStamp, v: prefs.theme };
  else if (prev.theme) part.theme = prev.theme;
  else if (prefs.theme !== null) part.theme = { t: now, v: prefs.theme };

  const orderStamp = stamps.timelineOrder;
  if (orderStamp !== undefined) part.timelineOrder = { t: orderStamp, v: prefs.timelineOrder };
  else if (prev.timelineOrder) part.timelineOrder = prev.timelineOrder;
  else if (prefs.timelineOrder !== "desc") part.timelineOrder = { t: now, v: prefs.timelineOrder };

  const nicknameStamp = stamps.nickname;
  if (nicknameStamp !== undefined) part.nickname = { t: nicknameStamp, v: prefs.nickname ?? null };
  else if (prev.nickname) part.nickname = prev.nickname;
  else if (prefs.nickname) part.nickname = { t: now, v: prefs.nickname };

  const avatarStamp = stamps.avatar;
  if (avatarStamp !== undefined) part.avatar = { t: avatarStamp, v: prefs.avatar ?? DEFAULT_AVATAR };
  else if (prev.avatar) part.avatar = prev.avatar;
  else if (prefs.avatar) part.avatar = { t: now, v: prefs.avatar };
  return part;
}

/**
 * Merge the cloud document with this browser's state. The browser part carries every local item,
 * stamped changes win by time (newest first), and cloud entries the browser has never seen stay.
 * Nothing is removed unless a newer local change or a newer cloud removal says so.
 */
export function mergeWithLocal(cloud: AccountDoc, local: LocalReaderData, stamps: Record<string, Record<string, number>>, now: number): AccountDoc {
  const cloudStars = cloud.stars ?? {};
  const cloudRead = cloud.read ?? {};
  const cloudPrefs = cloud.prefs ?? {};
  return {
    v: 1,
    stars: mergeEntries(cloudStars, localStarsPart(local.stars, stamps.stars ?? {}, cloudStars, now)),
    read: mergeEntries(cloudRead, localReadPart(local.read, stamps.read ?? {}, cloudRead, now)),
    prefs: mergeEntries(cloudPrefs, localPrefsPart(local.prefs, stamps.prefs ?? {}, cloudPrefs, now)),
  };
}

/** The local values a merged document asks this browser to hold (only the collections present). */
export function fromDocPatch(doc: AccountDoc): LocalDocPatch {
  const patch: LocalDocPatch = {};
  const starsPart = doc.stars ?? {};
  patch.stars = Object.entries(starsPart)
    .filter(([, entry]) => entry.v !== null)
    .map(([, entry]) => normalizeStar(entry.v as unknown as Record<string, unknown>))
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
    .slice(0, STARRED_LIMIT);
  const readPart = doc.read ?? {};
  patch.read = Object.entries(readPart)
    .filter(([, entry]) => entry.v === true)
    .sort((a, b) => b[1].t - a[1].t || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([id]) => id)
    .slice(0, READ_LIMIT);
  if (doc.prefs) {
    const theme = doc.prefs.theme;
    if (theme) patch.theme = theme.v === "light" || theme.v === "dark" ? theme.v : null;
    const order = doc.prefs.timelineOrder;
    if (order && (order.v === "asc" || order.v === "desc")) patch.timelineOrder = order.v;
    const nickname = doc.prefs.nickname;
    if (nickname) patch.nickname = isNicknameValue(nickname.v) ? nickname.v : null;
    const avatar = doc.prefs.avatar;
    if (avatar) patch.avatar = isAvatarValue(avatar.v) ? avatar.v : DEFAULT_AVATAR;
  }
  return patch;
}

/** Order-independent text for comparing two documents (jsonb reorders object keys). */
export function canonicalDoc(doc: AccountDoc): string {
  return stableJson({ v: 1, stars: doc.stars ?? {}, read: doc.read ?? {}, prefs: doc.prefs ?? {} });
}

export function stampsAreEmpty(stamps: Record<string, Record<string, number>> | undefined): boolean {
  if (!stamps) return true;
  for (const part of Object.values(stamps)) if (part && Object.keys(part).length > 0) return false;
  return true;
}
