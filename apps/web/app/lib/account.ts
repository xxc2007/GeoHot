// Reader account store: optional email-code sign-in and background sync of stars / read / prefs.
// Everything here is browser-only; the page renders fine (and anonymous) without ever calling it.
// The local browser stays the source of truth while offline — each local change is stamped and
// merged entry by entry with the cloud document (newest change wins, removals carry a timestamp),
// so a first sign-in or a second device never drops existing data.
import { useSyncExternalStore } from "react";
import { ACCOUNT_DOC_COLLECTIONS, DEFAULT_AVATAR, isUploadedAvatarValue, type AccountPurpose, type ReaderAccount } from "@aihot/contracts/account";
import { publicPath } from "./public-path.ts";
import {
  applySyncedLocal,
  clearHistory,
  getAvatar,
  getHistory,
  getNickname,
  getReadIds,
  getStarred,
  getThemePreference,
  getTimelineOrder,
  resolvedTheme,
  setAvatar,
  setNickname,
  subscribeHistory,
  subscribeLocalData,
} from "./local-state.ts";
import {
  canonicalDoc,
  fingerprintsOf,
  fromDocPatch,
  mergeWithLocal,
  normalizeDoc,
  stampsAreEmpty,
  type AccountDoc,
  type LocalReaderData,
} from "./account-doc.ts";

const STATE_KEY = "aihot-account";
const DOC_KEY = "aihot-account-doc";
const SYNC_DEBOUNCE_MS = 1200;
const STALE_SYNC_MS = 30_000;
const RETRY_DEFAULT_MS = 10_000;

type Stamps = Record<string, Record<string, number>>;
type Fingerprints = Record<string, Record<string, string>>;

interface StoredAccount {
  v: 1;
  account: string;
  email: string | null;
  rev: number;
  fp: Fingerprints;
  stamps: Stamps;
  syncedAt: number | null;
  out?: boolean;
}

interface CachedDoc {
  account: string;
  revision: number;
  doc: AccountDoc;
}

export interface AccountProblem {
  status: number;
  code: string;
  detail: string;
  retryAfter?: number;
  triesLeft?: number;
}

export class AccountApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly retryAfter?: number;
  readonly triesLeft?: number;
  constructor(status: number, problem: Omit<AccountProblem, "status">) {
    super(problem.detail);
    this.name = "AccountApiError";
    this.status = status;
    this.code = problem.code;
    this.detail = problem.detail;
    if (problem.retryAfter !== undefined) this.retryAfter = problem.retryAfter;
    if (problem.triesLeft !== undefined) this.triesLeft = problem.triesLeft;
  }
}

export type AccountSyncStatus = "idle" | "syncing" | "error" | "offline";

export interface AccountView {
  /** True once the browser store has been initialised (after hydration). */
  ready: boolean;
  signedIn: boolean;
  email: string | null;
  status: AccountSyncStatus;
  error: AccountProblem | null;
  retryAt: number | null;
  /** Local changes not yet accepted by the server. */
  pending: boolean;
  syncedAt: number | null;
  counts: { starred: number; read: number };
  panelOpen: boolean;
  /** null while the first options request is in flight. */
  mailAvailable: boolean | null;
}

interface StoreState {
  ready: boolean;
  stored: StoredAccount | null;
  cached: CachedDoc | null;
  status: AccountSyncStatus;
  error: AccountProblem | null;
  retryAt: number | null;
  panelOpen: boolean;
  mailAvailable: boolean | null;
}

const state: StoreState = {
  ready: false,
  stored: null,
  cached: null,
  status: "idle",
  error: null,
  retryAt: null,
  panelOpen: false,
  mailAvailable: null,
};

const listeners = new Set<() => void>();
let cachedView: AccountView | null = null;
let initialized = false;
let applying = false;
let inFlight: Promise<void> | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let unsubLocal: (() => void) | null = null;
let unsubHistory: (() => void) | null = null;

const SERVER_VIEW: AccountView = {
  ready: false,
  signedIn: false,
  email: null,
  status: "idle",
  error: null,
  retryAt: null,
  pending: false,
  syncedAt: null,
  counts: { starred: 0, read: 0 },
  panelOpen: false,
  mailAvailable: null,
};

function isRecordOfRecords(value: unknown): value is Record<string, Record<string, number>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const part of Object.values(value as Record<string, unknown>)) {
    if (!part || typeof part !== "object" || Array.isArray(part)) return false;
    for (const n of Object.values(part as Record<string, unknown>)) if (typeof n !== "number" || !Number.isFinite(n)) return false;
  }
  return true;
}

function isFingerprintMap(value: unknown): value is Fingerprints {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const part of Object.values(value as Record<string, unknown>)) {
    if (!part || typeof part !== "object" || Array.isArray(part)) return false;
    for (const s of Object.values(part as Record<string, unknown>)) if (typeof s !== "string") return false;
  }
  return true;
}

function readJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the in-memory state keeps working, server copy stays intact */
  }
}

function loadStored(): StoredAccount | null {
  const raw = readJson(STATE_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || typeof o.account !== "string" || !o.account) return null;
  return {
    v: 1,
    account: o.account,
    email: typeof o.email === "string" ? o.email : null,
    rev: typeof o.rev === "number" && Number.isInteger(o.rev) && o.rev >= 0 ? o.rev : 0,
    fp: isFingerprintMap(o.fp) ? o.fp : {},
    stamps: isRecordOfRecords(o.stamps) ? o.stamps : {},
    syncedAt: typeof o.syncedAt === "number" ? o.syncedAt : null,
    ...(o.out === true ? { out: true } : {}),
  };
}

function loadCached(): CachedDoc | null {
  const raw = readJson(DOC_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.account !== "string" || typeof o.revision !== "number" || !Number.isInteger(o.revision)) return null;
  return { account: o.account, revision: o.revision, doc: normalizeDoc(o.doc) };
}

function saveStored(stored: StoredAccount): void {
  writeJson(STATE_KEY, stored);
}

function hasPending(stored: StoredAccount | null): boolean {
  return !!stored && !stored.out && !stampsAreEmpty(stored.stamps);
}

function buildView(): AccountView {
  const stored = state.stored;
  const signedIn = !!(stored && !stored.out);
  return {
    ready: state.ready,
    signedIn,
    email: signedIn ? stored!.email : null,
    status: state.status,
    error: state.error,
    retryAt: state.retryAt,
    pending: signedIn && hasPending(stored),
    syncedAt: stored?.syncedAt ?? null,
    counts: { starred: getStarred().length, read: getReadIds().length },
    panelOpen: state.panelOpen,
    mailAvailable: state.mailAvailable,
  };
}

function notify(): void {
  cachedView = buildView();
  for (const listener of listeners) listener();
}

function localReaderData(): LocalReaderData {
  return {
    stars: getStarred() as unknown as LocalReaderData["stars"],
    read: getReadIds(),
    prefs: { theme: getThemePreference(), timelineOrder: getTimelineOrder(), nickname: getNickname(), avatar: getAvatar() },
  };
}

interface ApiOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

interface ApiResult {
  status: number;
  body: unknown;
}

async function api(path: string, options: ApiOptions = {}): Promise<ApiResult> {
  let res: Response;
  try {
    res = await fetch(publicPath("/api/site/account" + path), {
      method: options.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { ...(options.body !== undefined ? { "content-type": "application/json" } : {}), ...options.headers },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new AccountApiError(0, { code: "network", detail: "网络暂时不可用，请稍后再试。" });
  }
  if (res.status === 204 || res.status === 304) return { status: res.status, body: null };
  let body: unknown = null;
  const text = await res.text().catch(() => "");
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const p = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    throw new AccountApiError(res.status, {
      code: typeof p.code === "string" ? p.code : "request_failed",
      detail: typeof p.detail === "string" ? p.detail : `HTTP ${res.status}`,
      ...(typeof p.retryAfter === "number" ? { retryAfter: p.retryAfter } : {}),
      ...(typeof p.triesLeft === "number" ? { triesLeft: p.triesLeft } : {}),
    });
  }
  return { status: res.status, body };
}

/** Compare current local fingerprints with the last recorded ones and stamp every difference. */
function recordLocalChanges(): boolean {
  const stored = state.stored;
  if (!stored || stored.out) return false;
  const now = Date.now();
  const fps = fingerprintsOf(localReaderData());
  let changed = false;
  for (const key of ACCOUNT_DOC_COLLECTIONS) {
    const oldFp = stored.fp[key] ?? {};
    const curFp = fps[key] ?? {};
    for (const id of new Set([...Object.keys(oldFp), ...Object.keys(curFp)])) {
      if (oldFp[id] !== curFp[id]) {
        const stamps = (stored.stamps[key] ??= {});
        stamps[id] = now;
        changed = true;
      }
    }
    stored.fp[key] = curFp;
  }
  if (changed) saveStored(stored);
  return changed;
}

function scheduleSync(delayMs: number): void {
  if (typeof window === "undefined") return;
  if (syncTimer !== null) clearTimeout(syncTimer);
  const stored = state.stored;
  if (!stored || stored.out) return;
  let delay = Math.max(0, delayMs);
  if (state.retryAt && state.retryAt > Date.now()) delay = Math.max(delay, state.retryAt - Date.now());
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void syncNow();
  }, delay);
}

function onLocalDataChanged(): void {
  if (applying) return;
  if (state.ready && state.stored && !state.stored.out && recordLocalChanges()) scheduleSync(SYNC_DEBOUNCE_MS);
  notify();
}

function setSyncState(status: AccountSyncStatus, error: AccountProblem | null, retryAt: number | null): void {
  state.status = status;
  state.error = error;
  state.retryAt = retryAt;
  notify();
}

function markSignedOut(): void {
  const stored = state.stored;
  if (stored && !stored.out) {
    stored.out = true;
    saveStored(stored);
  }
  resetHistoryState();
  state.status = "idle";
  state.error = null;
  state.retryAt = null;
  notify();
}

function problemOf(error: unknown): AccountProblem {
  if (error instanceof AccountApiError) {
    return {
      status: error.status,
      code: error.code,
      detail: error.detail,
      ...(error.retryAfter !== undefined ? { retryAfter: error.retryAfter } : {}),
      ...(error.triesLeft !== undefined ? { triesLeft: error.triesLeft } : {}),
    };
  }
  return { status: 0, code: "network", detail: "网络暂时不可用，请稍后再试。" };
}

async function runSync(): Promise<void> {
  const initial = state.stored;
  if (!initial || initial.out) return;
  recordLocalChanges();
  const baselineFp = JSON.stringify(state.stored?.fp ?? {});
  const accountId = initial.account;
  setSyncState("syncing", null, null);
  for (let attempt = 0; attempt < 3; attempt++) {
    const stored = state.stored;
    if (!stored || stored.out || stored.account !== accountId) return;
    try {
      const cached = state.cached && state.cached.account === stored.account ? state.cached : null;
      const headers: Record<string, string> = { "x-reader-account": stored.account };
      if (cached) headers["if-none-match"] = `"${stored.account}:${cached.revision}"`;
      const res = await api("/data", { headers });
      if (res.status === 401) {
        markSignedOut();
        return;
      }
      let cloudDoc: AccountDoc;
      let cloudRev: number;
      if (res.status === 304 && cached) {
        cloudDoc = cached.doc;
        cloudRev = cached.revision;
      } else {
        const body = res.body && typeof res.body === "object" ? (res.body as { revision?: unknown; doc?: unknown }) : null;
        cloudRev = typeof body?.revision === "number" ? body.revision : 0;
        cloudDoc = normalizeDoc(body?.doc);
      }
      const live = state.stored;
      if (!live || live.out || live.account !== stored.account) return;
      const merged = mergeWithLocal(cloudDoc, localReaderData(), live.stamps ?? {}, Date.now());
      let finalRev = cloudRev;
      let finalDoc = merged;
      if (canonicalDoc(merged) !== canonicalDoc(cloudDoc)) {
        try {
          const put = await api("/data", { method: "PUT", headers: { "x-reader-account": stored.account }, body: { base: cloudRev, doc: merged } });
          const pb = put.body && typeof put.body === "object" ? (put.body as { revision?: unknown; doc?: unknown }) : null;
          finalRev = typeof pb?.revision === "number" ? pb.revision : cloudRev;
          finalDoc = normalizeDoc(pb?.doc ?? merged);
        } catch (error) {
          if (error instanceof AccountApiError && error.status === 401) {
            markSignedOut();
            return;
          }
          if (error instanceof AccountApiError && error.code === "conflict" && attempt < 2) {
            state.cached = null;
            writeJson(DOC_KEY, null);
            continue;
          }
          throw error;
        }
      }
      const live2 = state.stored;
      if (!live2 || live2.out || live2.account !== stored.account) return;
      state.cached = { account: stored.account, revision: finalRev, doc: finalDoc };
      writeJson(DOC_KEY, state.cached);
      if (JSON.stringify(live2.fp) !== baselineFp) {
        // The reader changed something locally while this sync was in flight: leave the local
        // value alone and send another round; its change is already stamped.
        live2.rev = finalRev;
        live2.syncedAt = Date.now();
        saveStored(live2);
        setSyncState("idle", null, null);
        scheduleSync(400);
        return;
      }
      const patch = fromDocPatch(finalDoc);
      applying = true;
      try {
        await applySyncedLocal(patch);
        if (patch.theme !== undefined) {
          try {
            document.documentElement.setAttribute("data-theme", resolvedTheme(patch.theme));
          } catch {
            /* document unavailable */
          }
        }
        live2.fp = fingerprintsOf(localReaderData());
        live2.stamps = { stars: {}, read: {}, prefs: {} };
      } finally {
        applying = false;
      }
      live2.rev = finalRev;
      live2.syncedAt = Date.now();
      saveStored(live2);
      setSyncState("idle", null, null);
      return;
    } catch (error) {
      if (error instanceof AccountApiError && error.status === 401) {
        markSignedOut();
        return;
      }
      const problem = problemOf(error);
      const retryAt = problem.retryAfter ? Date.now() + problem.retryAfter * 1000 : null;
      setSyncState(problem.status === 0 ? "offline" : "error", problem, retryAt);
      scheduleSync(problem.retryAfter ? Math.max(1000, problem.retryAfter * 1000) : RETRY_DEFAULT_MS);
      return;
    }
  }
  setSyncState("error", { status: 409, code: "conflict", detail: "其他设备正在同步，稍后再试。" }, Date.now() + 5000);
  scheduleSync(5000);
}

export function syncNow(): Promise<void> {
  if (typeof window === "undefined" || !state.stored || state.stored.out) return Promise.resolve();
  if (inFlight) return inFlight;
  inFlight = runSync().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

// --- browsing history reported by signed-in readers ------------------------------------------
// Anonymous browsing never reaches the server: every function here returns before the fetch when
// there is no signed-in account. The server keeps item ids, open times and visit counts for 90 days
// and at most 500 rows per account; reading seconds, the per-day buckets and the list snapshot stay
// in this browser. Reporting is best effort — a failure never surfaces as a sync error.
const HISTORY_REPORT_SIZE = 200;
const HISTORY_REPORT_DEBOUNCE_MS = 1500;

let historyTimer: ReturnType<typeof setTimeout> | null = null;
let historyInFlight = false;
let historyAgain = false;
/** What the last successful report carried, per item, so reading seconds do not trigger a resend. */
const historySent = new Map<string, string>();

/** Forget what was reported to the previous account (sign-out, account switch, delete). */
function resetHistoryState(): void {
  historySent.clear();
  if (historyTimer !== null) {
    clearTimeout(historyTimer);
    historyTimer = null;
  }
}

function signedInAccount(): StoredAccount | null {
  const stored = state.stored;
  return stored && !stored.out ? stored : null;
}

function historyKey(item: { first: number; last: number; visits: number }): string {
  return `${item.first}|${item.last}|${item.visits}`;
}

/** The newest opened items this browser holds, capped to what one report may carry. */
function historyItems(): Array<{ id: string; first: number; last: number; visits: number }> {
  return getHistory()
    .slice(0, HISTORY_REPORT_SIZE)
    .map((item) => ({ id: item.id, first: item.firstOpenedAt, last: item.lastOpenedAt, visits: item.visits }));
}

async function postHistory(payload: Record<string, unknown>): Promise<boolean> {
  if (!signedInAccount()) return false;
  try {
    await api("/history", { method: "POST", body: payload });
    return true;
  } catch (error) {
    if (error instanceof AccountApiError && error.status === 401) markSignedOut();
    return false;
  }
}

function flushHistory(): void {
  const account = signedInAccount();
  if (!account) return;
  if (historyInFlight) {
    historyAgain = true;
    return;
  }
  const items = historyItems();
  const changed = items.filter((item) => historySent.get(item.id) !== historyKey(item));
  if (!changed.length) return;
  historyInFlight = true;
  void postHistory({ items: changed }).then((sent) => {
    if (sent && signedInAccount()?.account === account.account) {
      for (const item of changed) historySent.set(item.id, historyKey(item));
    }
  }).finally(() => {
    historyInFlight = false;
    if (historyAgain) {
      historyAgain = false;
      flushHistory();
    }
  });
}

/** Queue a report of the local browsing entries that changed; signed-in readers only. */
export function reportHistory(): void {
  if (typeof window === "undefined" || !signedInAccount()) return;
  if (historyTimer !== null) clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    historyTimer = null;
    flushHistory();
  }, HISTORY_REPORT_DEBOUNCE_MS);
}

/** The reader removed one entry on this device: drop the same row from the account copy. */
export async function reportHistoryRemove(id: string): Promise<void> {
  if (typeof window === "undefined" || !signedInAccount()) return;
  if (await postHistory({ remove: [id] })) historySent.delete(id);
}

/** The reader cleared the local list: clear the account copy too. */
export async function reportHistoryClear(): Promise<void> {
  if (typeof window === "undefined" || !signedInAccount()) return;
  if (await postHistory({ clear: true })) historySent.clear();
}

/** Upload a prepared (512px WebP) avatar for the signed-in reader; resolves to the sync-doc reference. */
export async function uploadReaderAvatar(blob: Blob): Promise<string> {
  const stored = signedInAccount();
  if (typeof window === "undefined" || !stored) {
    throw new AccountApiError(401, { code: "unauthorized", detail: "请先登录账号。" });
  }
  const form = new FormData();
  form.append("avatar", blob, "avatar.webp");
  let res: Response;
  try {
    res = await fetch(publicPath("/api/site/account/avatar"), {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json", "x-reader-account": stored.account },
      body: form,
    });
  } catch {
    throw new AccountApiError(0, { code: "network", detail: "网络暂时不可用，请稍后再试。" });
  }
  const text = await res.text().catch(() => "");
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const p = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const error = new AccountApiError(res.status, {
      code: typeof p.code === "string" ? p.code : "request_failed",
      detail: typeof p.detail === "string" ? p.detail : `HTTP ${res.status}`,
      ...(typeof p.retryAfter === "number" ? { retryAfter: p.retryAfter } : {}),
    });
    if (res.status === 401) markSignedOut();
    throw error;
  }
  const avatar = body && typeof body === "object" ? (body as { avatar?: unknown }).avatar : null;
  if (typeof avatar !== "string" || !isUploadedAvatarValue(avatar)) {
    throw new AccountApiError(502, { code: "request_failed", detail: "上传响应不完整，请稍后再试。" });
  }
  return avatar;
}

async function refreshOptions(): Promise<void> {
  try {
    const res = await api("/options");
    const mail = !!(res.body && typeof res.body === "object" && (res.body as { mail?: unknown }).mail === true);
    state.mailAvailable = mail;
    notify();
  } catch {
    /* keep null; the panel still lets the reader try, and the server answers mail_off if unset */
  }
}

function wake(staleMs = 0): void {
  const stored = state.stored;
  if (!stored || stored.out || inFlight) return;
  const stale = !stored.syncedAt || Date.now() - stored.syncedAt >= staleMs;
  if (hasPending(stored) || stale) void syncNow();
}

export function initAccount(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  state.ready = true;
  state.stored = loadStored();
  state.cached = loadCached();
  notify();
  unsubLocal = subscribeLocalData(onLocalDataChanged);
  unsubHistory = subscribeHistory(reportHistory);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") wake(STALE_SYNC_MS);
  });
  window.addEventListener("online", () => wake());
  window.setInterval(() => {
    if (document.visibilityState === "visible") wake(STALE_SYNC_MS);
  }, 15_000);
  void refreshOptions();
  if (state.stored && !state.stored.out) {
    recordLocalChanges();
    notify();
    void syncNow();
    reportHistory();
  }
}

/** Test/shutdown helper: stops listeners (the module singleton can be initialised once per page). */
export function stopAccountForTests(): void {
  unsubLocal?.();
  unsubLocal = null;
  unsubHistory?.();
  unsubHistory = null;
  if (syncTimer !== null) clearTimeout(syncTimer);
  syncTimer = null;
  if (historyTimer !== null) clearTimeout(historyTimer);
  historyTimer = null;
  initialized = false;
}

export function openAccountPanel(): void {
  state.panelOpen = true;
  notify();
  void refreshOptions();
}

export function closeAccountPanel(): void {
  state.panelOpen = false;
  notify();
}

export async function sendAccountCode(email: string, purpose: AccountPurpose = "login"): Promise<{ retryAfter: number }> {
  const res = await api("/code", { method: "POST", body: { email, purpose } });
  const body = res.body && typeof res.body === "object" ? (res.body as { retryAfter?: unknown }) : null;
  return { retryAfter: typeof body?.retryAfter === "number" ? body.retryAfter : 60 };
}

function initializeLogin(account: ReaderAccount, previous: StoredAccount | null): void {
  if (previous) {
    previous.out = false;
    previous.email = account.email;
    state.stored = previous;
    saveStored(previous);
    recordLocalChanges();
    return;
  }
  const local = localReaderData();
  const fps = fingerprintsOf(local);
  const now = Date.now();
  const stamps: Stamps = { stars: {}, read: {}, prefs: {} };
  for (const item of local.stars) stamps.stars![item.id] = now;
  for (const id of local.read) stamps.read![id] = now;
  if (local.prefs.theme !== null) stamps.prefs!.theme = now;
  if (local.prefs.timelineOrder !== "desc") stamps.prefs!.timelineOrder = now;
  if (local.prefs.nickname) stamps.prefs!.nickname = now;
  if (local.prefs.avatar && local.prefs.avatar !== DEFAULT_AVATAR) stamps.prefs!.avatar = now;
  const stored: StoredAccount = { v: 1, account: account.id, email: account.email, rev: 0, fp: fps, stamps, syncedAt: null };
  state.stored = stored;
  state.cached = null;
  writeJson(DOC_KEY, null);
  saveStored(stored);
}

export async function verifyAccountCode(email: string, code: string): Promise<void> {
  const res = await api("/verify", { method: "POST", body: { email, code } });
  const account = res.body && typeof res.body === "object" ? (res.body as { account?: ReaderAccount }).account : undefined;
  if (!account || typeof account.id !== "string" || typeof account.email !== "string") {
    throw new AccountApiError(502, { code: "request_failed", detail: "登录响应不完整，请稍后再试。" });
  }
  const previous = state.stored;
  if (previous && previous.account !== account.id) {
    // A different account's synced data is on this device: do not carry it into the new account.
    // Browsing history is account-linked too now, so the previous account's list is cleared as well.
    applying = true;
    try {
      await applySyncedLocal({ stars: [], read: [] });
      await clearHistory();
      // Identity is account-linked too: do not show (or upload) the previous account's avatar or name.
      setNickname(null);
      setAvatar(DEFAULT_AVATAR);
    } finally {
      applying = false;
    }
    resetHistoryState();
    state.cached = null;
    writeJson(DOC_KEY, null);
    initializeLogin(account, null);
  } else {
    initializeLogin(account, previous);
  }
  state.status = "idle";
  state.error = null;
  state.retryAt = null;
  notify();
  await syncNow();
  reportHistory();
}

export async function logoutAccount(): Promise<"done" | "unsent"> {
  const stored = state.stored;
  if (!stored) return "done";
  if (!stored.out) {
    if (hasPending(stored)) await syncNow();
    if (state.stored && !state.stored.out && hasPending(state.stored)) return "unsent";
  }
  try {
    await api("/logout", { method: "POST", body: {} });
  } catch (error) {
    if (!(error instanceof AccountApiError && error.status === 401)) throw error;
  }
  const live = state.stored;
  if (live) {
    live.out = true;
    saveStored(live);
  }
  resetHistoryState();
  setSyncState("idle", null, null);
  return "done";
}

/** Confirm a sensitive account action with a 6-digit code sent to the account's email. */
export async function confirmAccountAction(purpose: "logout-all" | "delete", email: string, code: string): Promise<void> {
  await api("/" + purpose, { method: "POST", body: { email, code } });
  if (purpose === "logout-all") {
    const live = state.stored;
    if (live) {
      live.out = true;
      saveStored(live);
    }
  } else {
    state.stored = null;
    state.cached = null;
    writeJson(STATE_KEY, null);
    writeJson(DOC_KEY, null);
    // The uploaded avatar file is deleted with the account; do not keep a dangling image URL locally.
    if (isUploadedAvatarValue(getAvatar())) setAvatar(DEFAULT_AVATAR);
  }
  resetHistoryState();
  setSyncState("idle", null, null);
}

/** Try a full sync right now (the panel's "sync now" button). */
export async function syncNowForced(): Promise<void> {
  state.retryAt = null;
  await syncNow();
}

function subscribeAccount(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAccount(): AccountView {
  return useSyncExternalStore(subscribeAccount, () => cachedView ?? (cachedView = buildView()), () => SERVER_VIEW);
}
