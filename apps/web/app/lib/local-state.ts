// Reader state kept only in this browser; nothing about a reader leaves it. Storage failures degrade
// silently. Keep the keys and formats once readers have data under them.
import { useSyncExternalStore } from "react";
import { DEFAULT_AVATAR, isAvatarValue, isNicknameValue } from "@aihot/contracts/account";
import { beijingDate } from "@aihot/contracts/time";
import { ARTICLE_ID_PATTERN } from "@aihot/contracts/taxonomy";

export const KEYS = {
  starred: "aihot-starred-items",
  read: "aihot-read-items",
  history: "aihot-reading-history",
  theme: "aihot-theme",
  changelogSeen: "aihot-changelog-seen-version",
  feedbackDraft: "aihot-feedback-draft-v1",
  /** 事件页时间线的排序选择。本站自己的偏好键（源站宣传这个行为，公开仓库里没有实现）。 */
  timelineOrder: "aihot-story-timeline-order",
  /** Reader identity (nickname + built-in avatar): local until the reader signs in, then synced. */
  nickname: "aihot-reader-nickname",
  avatar: "aihot-reader-avatar",
} as const;

export const STARRED_LIMIT = 500;
export const READ_LIMIT = 5000;
export const HISTORY_LIMIT = 800;
/** Per-day reading seconds kept inside each history entry (weekly chart and "today" totals). */
export const HISTORY_DAY_WINDOW = 30;
export const IMPORT_MAX_CHARS = 2_000_000;
const ID_PATTERN = ARTICLE_ID_PATTERN;

export interface LocalStarredItem {
  id: string;
  title: string;
  summary: string | null;
  sourceName: string;
  savedAt: string;
  publishedAt: string | null;
  score: number | null;
  aiSelected: boolean;
}

/**
 * One browsed item in the reader's personal space. Browsing history and reading time stay in this
 * browser (never part of the account sync document); a signed-in browser reports only item id,
 * open times and visit count to the account (see account.ts).
 * `days` holds Beijing-date → seconds for the recent window so the weekly chart and "today" stay
 * accurate even when an item is opened again on a later day.
 */
export interface LocalHistoryItem {
  id: string;
  title: string;
  sourceName: string;
  category: string | null;
  score: number | null;
  aiSelected: boolean;
  firstOpenedAt: number;
  lastOpenedAt: number;
  activeSeconds: number;
  visits: number;
  days: Record<string, number>;
}

function storage(kind: "local" | "session"): Storage | null {
  try {
    const s = kind === "local" ? window.localStorage : window.sessionStorage;
    return s;
  } catch {
    return null;
  }
}

function readRaw(key: string, kind: "local" | "session" = "local"): string | null {
  try {
    return storage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string | null, kind: "local" | "session" = "local"): boolean {
  try {
    const s = storage(kind);
    if (!s) return false;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

// --- change notification (same tab via events, other tabs via the storage event) ---
const listeners = new Map<string, Set<() => void>>();
let subscribers = 0;
function emit(key?: string) {
  for (const [subscribedKey, callbacks] of listeners) {
    if (key === undefined || key === subscribedKey) for (const callback of callbacks) callback();
  }
}
function onStorage(event: StorageEvent) {
  if (event.storageArea && event.storageArea !== storage("local")) return;
  if (event.key === null) cache.clear();
  else cache.delete(event.key);
  // Clear the snapshot once, before notifying all cards. Each key is parsed at most once.
  emit(event.key ?? undefined);
}
function subscribeKey(key: string) {
  return (listener: () => void) => {
    let callbacks = listeners.get(key);
    if (!callbacks) listeners.set(key, callbacks = new Set());
    callbacks.add(listener);
    if (subscribers++ === 0) window.addEventListener("storage", onStorage);
    return () => {
      callbacks.delete(listener);
      if (callbacks.size === 0) listeners.delete(key);
      if (--subscribers === 0) window.removeEventListener("storage", onStorage);
    };
  };
}
const subscribeStarred = subscribeKey(KEYS.starred);
const subscribeRead = subscribeKey(KEYS.read);
export const subscribeHistory = subscribeKey(KEYS.history);
const subscribeTheme = subscribeKey(KEYS.theme);
const subscribeChangelog = subscribeKey(KEYS.changelogSeen);
const subscribeTimeline = subscribeKey(KEYS.timelineOrder);
const subscribeNickname = subscribeKey(KEYS.nickname);
const subscribeAvatar = subscribeKey(KEYS.avatar);

// Snapshot cache so useSyncExternalStore gets stable references between changes.
const cache = new Map<string, unknown>();
function cached<T>(key: string, compute: () => T): T {
  if (!cache.has(key)) cache.set(key, compute());
  return cache.get(key) as T;
}
function invalidate(key: string) {
  cache.delete(key);
  emit(key);
}

/**
 * 一次"读—改—写"要是一个整体。两个标签页各拿着一份内存快照：A 收藏、B 取消收藏，后写的那一份
 * 会整串覆盖前一份，读者就这么丢了条目（`storage` 事件到了也来不及，快照还是旧的）。Web Locks 把
 * 这一串操作跨标签页排成队，并且一进锁就先丢掉快照——合并必须从存储里现在的值开始算。
 * 浏览器隐私设置可能直接不给锁：取不到锁也不能不写，退回无锁的一次写入（同一台机器上仍然安全，
 * 只是不再有跨页保证），而锁已经拿到手之后再出错就照原样抛出，不能假装没进过锁。
 */
const LOCAL_DATA_LOCK = "aihot:local-data";

async function editLocalData<T>(change: () => T): Promise<T> {
  const run = () => {
    cache.clear();
    return change();
  };
  const locks = typeof window !== "undefined" ? window.navigator?.locks : undefined;
  if (!locks) return run();
  let entered = false;
  let result!: T;
  await locks
    .request(LOCAL_DATA_LOCK, async () => {
      entered = true;
      result = run();
    })
    .catch((error: unknown) => {
      if (entered) throw error;
      result = run();
    });
  return result;
}

/** 收藏那份存储自己坏了（不是没写过）：这时候任何"覆盖式"的写都会把读者的数据抹掉。 */
function starredUnreadable(): boolean {
  const raw = readRaw(KEYS.starred);
  if (!raw) return false;
  try {
    return !Array.isArray(JSON.parse(raw));
  } catch {
    return true;
  }
}

// --- starred ---
function isStarredItem(v: unknown): v is LocalStarredItem {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === "string" && ID_PATTERN.test(o.id) && typeof o.title === "string";
}

/** Imported and already stored dates must be representable in the page's display timezone. */
function isDisplayableDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    beijingDate(value);
    return true;
  } catch {
    return false;
  }
}

function normalizeStarred(v: Record<string, unknown>): LocalStarredItem {
  return {
    id: String(v.id),
    title: String(v.title),
    summary: typeof v.summary === "string" ? v.summary : null,
    sourceName: typeof v.sourceName === "string" ? v.sourceName : "",
    savedAt: isDisplayableDate(v.savedAt) ? v.savedAt : new Date().toISOString(),
    publishedAt: isDisplayableDate(v.publishedAt) ? v.publishedAt : null,
    score: typeof v.score === "number" ? v.score : null,
    aiSelected: v.aiSelected === true,
  };
}

export function getStarred(): LocalStarredItem[] {
  return cached(KEYS.starred, () => {
    const raw = readRaw(KEYS.starred);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isStarredItem).map((v) => normalizeStarred(v as unknown as Record<string, unknown>)).slice(0, STARRED_LIMIT);
    } catch {
      return [];
    }
  });
}

const starredSetCache = { items: null as LocalStarredItem[] | null, ids: new Set<string>() };
export function isStarred(id: string): boolean {
  const items = getStarred();
  if (starredSetCache.items !== items) {
    starredSetCache.items = items;
    starredSetCache.ids = new Set(items.map((item) => item.id));
  }
  return starredSetCache.ids.has(id);
}

export function toggleStar(item: Omit<LocalStarredItem, "savedAt">): Promise<boolean> {
  return editLocalData(() => {
    if (starredUnreadable()) return false;
    const list = getStarred();
    const exists = list.some((s) => s.id === item.id);
    const next = exists ? list.filter((s) => s.id !== item.id) : [{ ...item, savedAt: new Date().toISOString() }, ...list].slice(0, STARRED_LIMIT);
    const saved = writeRaw(KEYS.starred, JSON.stringify(next));
    invalidate(KEYS.starred);
    // 写失败（存储满了或被挡）不能报"收藏好了"；坏掉的旧数据也不去覆盖它。
    return saved && !exists;
  });
}

export function removeStar(id: string): Promise<void> {
  return editLocalData(() => {
    if (starredUnreadable()) return;
    writeRaw(KEYS.starred, JSON.stringify(getStarred().filter((s) => s.id !== id)));
    invalidate(KEYS.starred);
  });
}

// --- read items (LRU, newest first) ---
export function getReadIds(): string[] {
  return cached(KEYS.read, () => {
    const raw = readRaw(KEYS.read);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string" && ID_PATTERN.test(v)).slice(0, READ_LIMIT) : [];
    } catch {
      return [];
    }
  });
}

const readSetCache = { ids: null as string[] | null, set: new Set<string>() };
export function getReadSet(): Set<string> {
  const ids = getReadIds();
  if (readSetCache.ids !== ids) {
    readSetCache.ids = ids;
    readSetCache.set = new Set(ids);
  }
  return readSetCache.set;
}

export function markRead(id: string): Promise<void> {
  return editLocalData(() => {
    if (!ID_PATTERN.test(id)) return;
    const ids = getReadIds();
    if (ids[0] === id) return;
    const next = [id, ...ids.filter((v) => v !== id)].slice(0, READ_LIMIT);
    writeRaw(KEYS.read, JSON.stringify(next));
    invalidate(KEYS.read);
  });
}

// --- browsing history + reading time (stored in this browser, newest first) ---
function isHistoryItem(v: unknown): v is LocalHistoryItem {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === "string" && ID_PATTERN.test(o.id) && typeof o.title === "string";
}

function normalizeHistoryDays(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [day, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
    out[day] = Math.min(Math.floor(value), 7 * 86400);
  }
  // Keep the most recent days only; older keys are just noise in localStorage.
  const keys = Object.keys(out).sort();
  for (const day of keys.slice(0, Math.max(0, keys.length - HISTORY_DAY_WINDOW))) delete out[day];
  return out;
}

function normalizeHistoryItem(v: Record<string, unknown>): LocalHistoryItem {
  const now = Date.now();
  const first = typeof v.firstOpenedAt === "number" && Number.isFinite(v.firstOpenedAt) ? v.firstOpenedAt : now;
  const last = typeof v.lastOpenedAt === "number" && Number.isFinite(v.lastOpenedAt) ? v.lastOpenedAt : first;
  const active = typeof v.activeSeconds === "number" && Number.isFinite(v.activeSeconds) ? Math.min(Math.max(0, Math.floor(v.activeSeconds)), 30 * 86400) : 0;
  const visits = typeof v.visits === "number" && Number.isFinite(v.visits) ? Math.min(Math.max(1, Math.floor(v.visits)), 100000) : 1;
  return {
    id: String(v.id),
    title: String(v.title).slice(0, 500),
    sourceName: typeof v.sourceName === "string" ? v.sourceName.slice(0, 300) : "",
    category: typeof v.category === "string" ? v.category.slice(0, 64) : null,
    score: typeof v.score === "number" && Number.isFinite(v.score) ? v.score : null,
    aiSelected: v.aiSelected === true,
    firstOpenedAt: Math.min(first, last),
    lastOpenedAt: last,
    activeSeconds: active,
    visits,
    days: normalizeHistoryDays(v.days),
  };
}

export function getHistory(): LocalHistoryItem[] {
  return cached(KEYS.history, () => {
    const raw = readRaw(KEYS.history);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(isHistoryItem)
        .map((v) => normalizeHistoryItem(v as unknown as Record<string, unknown>))
        .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
        .slice(0, HISTORY_LIMIT);
    } catch {
      return [];
    }
  });
}

export interface HistoryVisitInput {
  id: string;
  title: string;
  sourceName: string;
  category: string | null;
  score: number | null;
  aiSelected: boolean;
}

/** Record an item open: refreshes the snapshot, bumps `visits`, stamps `lastOpenedAt` and moves it to the top. */
export function recordHistory(visit: HistoryVisitInput, at: number = Date.now()): Promise<void> {
  return editLocalData(() => {
    if (!ID_PATTERN.test(visit.id)) return;
    const list = getHistory();
    const existing = list.find((item) => item.id === visit.id);
    const day = beijingDate(at);
    const entry: LocalHistoryItem = existing
      ? {
          ...existing,
          title: visit.title.slice(0, 500),
          sourceName: visit.sourceName.slice(0, 300),
          category: visit.category ? visit.category.slice(0, 64) : null,
          score: typeof visit.score === "number" && Number.isFinite(visit.score) ? visit.score : null,
          aiSelected: visit.aiSelected === true,
          lastOpenedAt: Math.max(existing.lastOpenedAt, at),
          visits: Math.min(existing.visits + 1, 100000),
          days: normalizeHistoryDays({ ...existing.days, [day]: existing.days[day] ?? 0 }),
        }
      : {
          id: visit.id,
          title: visit.title.slice(0, 500),
          sourceName: visit.sourceName.slice(0, 300),
          category: visit.category ? visit.category.slice(0, 64) : null,
          score: typeof visit.score === "number" && Number.isFinite(visit.score) ? visit.score : null,
          aiSelected: visit.aiSelected === true,
          firstOpenedAt: at,
          lastOpenedAt: at,
          activeSeconds: 0,
          visits: 1,
          days: { [day]: 0 },
        };
    const next = [entry, ...list.filter((item) => item.id !== visit.id)].slice(0, HISTORY_LIMIT);
    writeRaw(KEYS.history, JSON.stringify(next));
    invalidate(KEYS.history);
  });
}

/** Add visible reading seconds to a history entry (called on a timer and when leaving the page). */
export function addReadingTime(id: string, seconds: number, at: number = Date.now()): Promise<void> {
  return editLocalData(() => {
    const whole = Math.floor(seconds);
    if (!ID_PATTERN.test(id) || whole <= 0) return;
    const list = getHistory();
    const existing = list.find((item) => item.id === id);
    if (!existing) return;
    const day = beijingDate(at);
    const nextEntry: LocalHistoryItem = {
      ...existing,
      activeSeconds: Math.min(existing.activeSeconds + whole, 30 * 86400),
      days: normalizeHistoryDays({ ...existing.days, [day]: (existing.days[day] ?? 0) + whole }),
    };
    writeRaw(KEYS.history, JSON.stringify(list.map((item) => (item.id === id ? nextEntry : item))));
    invalidate(KEYS.history);
  });
}

/**
 * Synchronous last-chance write used from `pagehide`: Web Locks and an async read-modify-write can be
 * dropped when the document unloads, so the final visible seconds would vanish on a full navigation or
 * tab close. It is best-effort and still validates every row it reads.
 */
export function addReadingTimeSync(id: string, seconds: number, at: number = Date.now()): void {
  const whole = Math.floor(seconds);
  if (!ID_PATTERN.test(id) || whole <= 0) return;
  const raw = readRaw(KEYS.history);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const list = parsed.filter(isHistoryItem).map((v) => normalizeHistoryItem(v as unknown as Record<string, unknown>));
    const existing = list.find((item) => item.id === id);
    if (!existing) return;
    const day = beijingDate(at);
    const next = list.map((item) =>
      item.id === id
        ? {
            ...item,
            activeSeconds: Math.min(item.activeSeconds + whole, 30 * 86400),
            days: normalizeHistoryDays({ ...item.days, [day]: (item.days[day] ?? 0) + whole }),
          }
        : item,
    );
    if (writeRaw(KEYS.history, JSON.stringify(next))) invalidate(KEYS.history);
  } catch {
    /* damaged store: leave it untouched */
  }
}

export function removeHistoryItem(id: string): Promise<void> {
  return editLocalData(() => {
    const list = getHistory();
    const next = list.filter((item) => item.id !== id);
    if (next.length === list.length) return;
    writeRaw(KEYS.history, JSON.stringify(next));
    invalidate(KEYS.history);
  });
}

export function clearHistory(): Promise<void> {
  return editLocalData(() => {
    writeRaw(KEYS.history, JSON.stringify([]));
    invalidate(KEYS.history);
  });
}

// --- theme ---
export type ThemePreference = "light" | "dark" | null;

export function getThemePreference(): ThemePreference {
  const v = readRaw(KEYS.theme);
  if (v === "light" || v === "dark") return v;
  // Tolerate a JSON-quoted value written by other code paths.
  if (v === '"light"' || v === '"dark"') return JSON.parse(v);
  return null;
}

export function setThemePreference(pref: ThemePreference) {
  writeRaw(KEYS.theme, pref);
  invalidate(KEYS.theme);
}

export function resolvedTheme(pref: ThemePreference = getThemePreference()): "light" | "dark" {
  if (pref) return pref;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** Inline script run before paint so the first frame already has the reader's theme. */
export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem('${KEYS.theme}');if(t==='"light"'||t==='"dark"')t=JSON.parse(t);if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.setAttribute('data-theme',t)}catch(e){document.documentElement.setAttribute('data-theme','light')}})();`;

// --- story timeline order（事件页时间线的排序偏好）---
// 诚实说明：源站把"记住排序选择"当成一个卖点宣传，但它的公开仓库里并没有实现（`useState("desc")`），
// 所以这是本站自己补上的一站，不是上游同步；changelog 里不要写"与上游一致"。
// 只有这一页的两个选项值得留下；不进导出包（那是收藏/已读/主题三样的格式，读者的旧文件还认得）。
export type TimelineOrder = "desc" | "asc";

/** 没有写过、值不认识、存储读不到，都回到默认的最新在前。 */
export function getTimelineOrder(): TimelineOrder {
  return readRaw(KEYS.timelineOrder) === "asc" ? "asc" : "desc";
}

export function setTimelineOrder(order: TimelineOrder) {
  writeRaw(KEYS.timelineOrder, order);
  invalidate(KEYS.timelineOrder);
}

// --- reader identity (nickname and built-in avatar) ---
// Guests can set these on this device; the values only leave the browser after signing in, inside
// the same account document as stars and read marks.
export function getNickname(): string | null {
  const v = readRaw(KEYS.nickname);
  return isNicknameValue(v) ? v.trim() : null;
}

export function setNickname(value: string | null) {
  writeRaw(KEYS.nickname, isNicknameValue(value) ? value.trim() : null);
  invalidate(KEYS.nickname);
}

export function getAvatar(): string {
  const v = readRaw(KEYS.avatar);
  return isAvatarValue(v) ? v : DEFAULT_AVATAR;
}

export function setAvatar(value: string) {
  writeRaw(KEYS.avatar, isAvatarValue(value) ? value : DEFAULT_AVATAR);
  invalidate(KEYS.avatar);
}

// --- changelog red dot ---
export function getChangelogSeen(): string | null {
  const v = readRaw(KEYS.changelogSeen);
  return v && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? v : null;
}

export function setChangelogSeen(version: string) {
  writeRaw(KEYS.changelogSeen, version);
  invalidate(KEYS.changelogSeen);
}

// --- export / import (version 1) ---
export interface ExportBundle {
  version: 1;
  starred: LocalStarredItem[];
  read: string[];
  theme: "light" | "dark" | "auto" | null;
}

export function exportBundle(): ExportBundle {
  const pref = getThemePreference();
  return { version: 1, starred: getStarred(), read: getReadIds(), theme: pref ?? "auto" };
}

export interface ImportReport {
  starredAdded: number;
  starredSkipped: number;
  readAdded: number;
  readSkipped: number;
  themeApplied: boolean;
  /** The stars were saved but the read marks could not be (storage full or unavailable). */
  readFailed: boolean;
}

/** 本地数据导入的读者可见错误：按页面语言取句（中文页逐字不变）。 */
function importError(zh: string, en: string): Error {
  const english = typeof document !== "undefined" && document.documentElement.lang.startsWith("en");
  return new Error(english ? en : zh);
}

/** Merge: existing stars are not overwritten, read ids are unioned, theme only if unset. */
export async function importBundle(text: string): Promise<ImportReport> {
  if (text.length > IMPORT_MAX_CHARS) throw importError("文件过大（上限 2,000,000 字符）", "That file is too large (2,000,000 characters max)");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw importError("不是有效的 JSON 文件", "That is not a valid JSON file");
  }
  const d = data as Partial<ExportBundle>;
  if (!d || typeof d !== "object" || d.version !== 1) throw importError("文件格式不对（需要 version: 1）", "That file has the wrong format (version: 1 required)");
  return mergeLocalData({
    starred: Array.isArray(d.starred) ? d.starred : [],
    read: Array.isArray(d.read) ? d.read : [],
    theme: d.theme ?? null,
  });
}

export function mergeLocalData(incoming: { starred: unknown[]; read: unknown[]; theme: unknown }): Promise<ImportReport> {
  return editLocalData(() => {
    // 读者自己的数据先想办法救（导出、修好），不被一次导入替换掉。
    if (starredUnreadable()) throw new Error("这台设备上已有的收藏数据无法读取，为避免覆盖，这次没有导入。");
    const current = getStarred();
    const have = new Set(current.map((s) => s.id));
    const additions: LocalStarredItem[] = [];
    let starredSkipped = 0;
    for (const s of incoming.starred) {
      if (!isStarredItem(s)) { starredSkipped++; continue; }
      if (have.has(s.id)) continue;
      have.add(s.id);
      additions.push(normalizeStarred(s as unknown as Record<string, unknown>));
    }
    const room = Math.max(0, STARRED_LIMIT - current.length);
    const accepted = additions.slice(0, room);
    starredSkipped += additions.length - accepted.length;
    const mergedStarred = [...current, ...accepted].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
    // An import is reported only after it was written; a failure here leaves the browser as it was.
    if (!writeRaw(KEYS.starred, JSON.stringify(mergedStarred))) throw new Error("浏览器存储已满或不可用，这次没有导入任何内容。");

    const readIds = getReadIds();
    const readHave = new Set(readIds);
    const readAdditions: string[] = [];
    let readSkipped = 0;
    for (const id of incoming.read) {
      if (typeof id !== "string" || !ID_PATTERN.test(id)) { readSkipped++; continue; }
      if (readHave.has(id)) continue;
      readHave.add(id);
      readAdditions.push(id);
    }
    const readRoom = Math.max(0, READ_LIMIT - readIds.length);
    readSkipped += Math.max(0, readAdditions.length - readRoom);
    const readFailed = !writeRaw(KEYS.read, JSON.stringify([...readIds, ...readAdditions.slice(0, readRoom)]));

    let themeApplied = false;
    if (!getThemePreference() && (incoming.theme === "light" || incoming.theme === "dark")) {
      themeApplied = writeRaw(KEYS.theme, incoming.theme);
    }
    cache.clear();
    emit();
    return { starredAdded: accepted.length, starredSkipped, readAdded: readFailed ? 0 : Math.min(readAdditions.length, readRoom), readSkipped, themeApplied, readFailed };
  });
}

// --- account sync helpers ---
/** Notified after any reader preference or saved/read list changes (same tab and other tabs). */
export function subscribeLocalData(listener: () => void): () => void {
  const offs = [subscribeStarred(listener), subscribeRead(listener), subscribeTheme(listener), subscribeTimeline(listener), subscribeNickname(listener), subscribeAvatar(listener)];
  return () => { for (const off of offs) off(); };
}

export interface SyncedLocalPatch {
  stars?: LocalStarredItem[];
  read?: string[];
  theme?: ThemePreference;
  timelineOrder?: TimelineOrder;
  nickname?: string | null;
  avatar?: string | null;
}

/** Writes the merged account document back into this browser in one locked pass. */
export function applySyncedLocal(patch: SyncedLocalPatch): Promise<void> {
  return editLocalData(() => {
    if (patch.stars !== undefined && !starredUnreadable()) {
      const next = patch.stars
        .filter(isStarredItem)
        .map((v) => normalizeStarred(v as unknown as Record<string, unknown>))
        .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
        .slice(0, STARRED_LIMIT);
      if (JSON.stringify(getStarred()) !== JSON.stringify(next)) writeRaw(KEYS.starred, JSON.stringify(next));
    }
    if (patch.read !== undefined) {
      const next = patch.read.filter((v): v is string => typeof v === "string" && ID_PATTERN.test(v)).slice(0, READ_LIMIT);
      if (JSON.stringify(getReadIds()) !== JSON.stringify(next)) writeRaw(KEYS.read, JSON.stringify(next));
    }
    if (patch.theme !== undefined && getThemePreference() !== patch.theme) writeRaw(KEYS.theme, patch.theme);
    if (patch.timelineOrder !== undefined && getTimelineOrder() !== patch.timelineOrder) writeRaw(KEYS.timelineOrder, patch.timelineOrder);
    if (patch.nickname !== undefined && getNickname() !== patch.nickname) writeRaw(KEYS.nickname, patch.nickname);
    if (patch.avatar !== undefined && getAvatar() !== patch.avatar) writeRaw(KEYS.avatar, patch.avatar);
    cache.clear();
    emit();
  });
}

// --- React hooks ---
const EMPTY_STARRED: LocalStarredItem[] = [];
const EMPTY_HISTORY: LocalHistoryItem[] = [];
const EMPTY_SET = new Set<string>();

export function useStarred(): LocalStarredItem[] {
  return useSyncExternalStore(subscribeStarred, getStarred, () => EMPTY_STARRED);
}

export function useIsStarred(id: string): boolean {
  return useSyncExternalStore(subscribeStarred, () => isStarred(id), () => false);
}

export function useReadSet(): Set<string> {
  return useSyncExternalStore(subscribeRead, getReadSet, () => EMPTY_SET);
}

export function useHistory(): LocalHistoryItem[] {
  return useSyncExternalStore(subscribeHistory, getHistory, () => EMPTY_HISTORY);
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribeTheme, getThemePreference, () => null);
}

export function useNickname(): string | null {
  return useSyncExternalStore(subscribeNickname, getNickname, () => null);
}

export function useAvatar(): string {
  return useSyncExternalStore(subscribeAvatar, getAvatar, () => DEFAULT_AVATAR);
}

export function useChangelogSeen(): string | null {
  return useSyncExternalStore(subscribeChangelog, getChangelogSeen, () => null);
}
