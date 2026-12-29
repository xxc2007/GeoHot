// Personal space: identity header, reading stats, browsing history and saved items in one page.
// Collections: saved/read sync through the account document; the history list and reading time live
// in this browser (local-state.ts), and while signed in only item ids/open times/visits are reported.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import type { Route } from "./+types/me";
import { AVATAR_COLORS, AVATAR_MARKS, DEFAULT_AVATAR, NICKNAME_MAX, avatarValue, isNicknameValue, isUploadedAvatarValue, parseAvatar } from "@aihot/contracts/account";
import { CATEGORY_LABELS } from "@aihot/contracts/taxonomy";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { pageMeta } from "../lib/seo";
import { localeAppPath, localeFromPath, useLocale, type Locale } from "../lib/i18n";
import { SNAPSHOT_CHINESE_TITLE_EN, isChineseSnapshot, snapshotText } from "../lib/local-display";
import { copy } from "../lib/i18n/pages/me";
import { copy as feedCopy } from "../lib/i18n/feed";
import { AccountApiError, openAccountPanel, reportHistoryClear, reportHistoryRemove, syncNowForced, uploadReaderAvatar, useAccount } from "../lib/account.ts";
import { prepareAvatarImage } from "../lib/avatar-image";
import {
  clearHistory,
  removeHistoryItem,
  removeStar,
  setAvatar,
  setNickname,
  useAvatar,
  useHistory,
  useNickname,
  useReadSet,
  useStarred,
  type LocalHistoryItem,
  type LocalStarredItem,
} from "../lib/local-state";
import { buildSpaceStats, dayHeading, durationLabel, groupHistoryByDay, weekdayShort } from "../lib/space-stats";
import { fullDateTime, shortSourceName } from "../lib/format";
import { buttonClass } from "../components/ui/Controls";
import { ReaderAvatar } from "../components/ui/ReaderAvatar";
import { publicPath } from "../lib/public-path";
import {
  IconBookmark,
  IconChart,
  IconChevronRight,
  IconClock,
  IconClose,
  IconDownload,
  IconHistory,
} from "../components/icons";

export function headers() {
  return { "Cache-Control": "private, no-store" };
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeFromPath(location.pathname);
  const c = copy[locale];
  return pageMeta({ title: c.metaTitle, description: c.metaDescription, path: "/me", noindex: true, locale });
}

type Tab = "overview" | "history" | "saved";

function clockLabel(ms: number, locale: Locale): string {
  try {
    return new Date(ms).toLocaleTimeString(locale === "en" ? "en-US" : "zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

/** Category label for the current locale; history snapshots keep the key, not the label. */
function categoryLabel(key: string | null, locale: Locale): string | null {
  if (!key) return null;
  if (locale === "en") {
    const labels = feedCopy.en.category as Record<string, string>;
    return labels[key] ?? key;
  }
  return (CATEGORY_LABELS as Record<string, string>)[key] ?? key;
}

function syncLabelFor(status: string, pending: boolean, c: (typeof copy)["zh"]): string {
  if (status === "syncing") return c.statusSyncing;
  if (status === "offline") return c.statusOffline;
  if (status === "error") return c.statusError;
  if (pending) return c.statusPending;
  return c.statusIdle;
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint: string }) {
  return (
    <div className="bg-surface px-4 py-4 lg:px-5 lg:py-5">
      <div className="text-[11.5px] font-medium tracking-[0.04em] text-ink-4">{label}</div>
      <div className="num mt-2 whitespace-nowrap text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink lg:text-[28px]">{value}</div>
      <div className="mt-2 text-[11.5px] leading-snug text-ink-4">{hint}</div>
    </div>
  );
}

function EmptyBlock({ icon, title, body, cta, to }: { icon: ReactNode; title: string; body: string; cta: string; to: string }) {
  return (
    <div className="flex flex-col items-center rounded-card border border-dashed border-line-strong px-6 py-10 text-center">
      <div className="text-ink-4">{icon}</div>
      <p className="mt-3 text-[14px] font-medium text-ink">{title}</p>
      <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-ink-3">{body}</p>
      <Link to={to} reloadDocument className="mt-4 text-[12.5px] font-medium text-accent hover:text-accent-ink">{cta}</Link>
    </div>
  );
}

function HistoryRow({
  item,
  locale,
  c,
  compact = false,
}: {
  item: LocalHistoryItem;
  locale: Locale;
  c: (typeof copy)["zh"];
  compact?: boolean;
}) {
  const cat = categoryLabel(item.category, locale);
  const titleChinese = isChineseSnapshot(item.title, locale);
  const title = snapshotText(item.title, locale, SNAPSHOT_CHINESE_TITLE_EN);
  const sourceName = snapshotText(item.sourceName, locale, "");
  const titleClass = "block text-[15px] font-semibold leading-[1.55] text-ink transition-colors hover:text-accent";
  return (
    <li className="group flex items-start gap-3 px-4 py-3.5 lg:px-5">
      <span className="num hidden w-10 shrink-0 pt-0.5 text-right text-[12px] text-ink-4 sm:block">{beijingTime(item.lastOpenedAt)}</span>
      <div className="min-w-0 flex-1">
        {titleChinese ? (
          <span className="block text-[15px] font-semibold leading-[1.55] text-ink">{title}</span>
        ) : (
          <Link to={localeAppPath("/items/" + item.id, locale)} className={titleClass}>{title}</Link>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4">
          {sourceName && <span className="max-w-[16rem] truncate">{shortSourceName(sourceName)}</span>}
          {cat && <><span aria-hidden="true">·</span><span>{cat}</span></>}
          <span className="num sm:hidden">· {beijingTime(item.lastOpenedAt)}</span>
          {item.activeSeconds > 0 && (
            <><span aria-hidden="true">·</span><span className="num text-ink-3">{c.history.readFor(durationLabel(item.activeSeconds, locale))}</span></>
          )}
          {item.visits > 1 && <><span aria-hidden="true">·</span><span>{c.history.visits(item.visits)}</span></>}
          {!compact && item.score !== null && item.aiSelected && (
            <><span aria-hidden="true">·</span><span className="num text-accent">{item.score}</span></>
          )}
        </div>
      </div>
      <button
        type="button"
        aria-label={c.history.remove}
        title={c.history.remove}
        onClick={() => { void removeHistoryItem(item.id); void reportHistoryRemove(item.id); }}
        className="-my-1 grid size-7 shrink-0 place-items-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink"
      >
        <IconClose size={14} />
      </button>
    </li>
  );
}

function SavedRow({
  item,
  status,
  locale,
  c,
  showNotes = true,
}: {
  item: LocalStarredItem;
  status: string | undefined;
  locale: Locale;
  c: (typeof copy)["zh"];
  showNotes?: boolean;
}) {
  const unavailable = status === "unavailable";
  const titleChinese = isChineseSnapshot(item.title, locale);
  const title = snapshotText(item.title, locale, SNAPSHOT_CHINESE_TITLE_EN);
  const sourceName = snapshotText(item.sourceName, locale, "");
  const summary = snapshotText(item.summary, locale, "");
  return (
    <li className={"flex items-start gap-3 px-4 py-4 lg:px-5" + (unavailable ? " opacity-70" : "")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4">
          {sourceName && <span className="max-w-[16rem] truncate text-ink-3">{shortSourceName(sourceName)}</span>}
          {item.publishedAt && <><span aria-hidden="true">·</span><span className="num">{fullDateTime(item.publishedAt)}</span></>}
          <span className="hidden sm:inline">· {c.saved.savedAtPrefix}<span className="num">{fullDateTime(item.savedAt)}</span></span>
        </div>
        <h3 className="mt-1.5 text-[15px] font-semibold leading-[1.55] text-ink">
          {unavailable || titleChinese ? title : (
            <Link to={localeAppPath("/items/" + item.id, locale)} className="transition-colors hover:text-accent">{title}</Link>
          )}
        </h3>
        {summary && <p className="mt-1 line-clamp-2 text-[13.5px] leading-[1.7] text-ink-3">{summary}</p>}
        {showNotes && unavailable && <p className="mt-1.5 text-[12px] text-hot">{c.saved.unavailable}</p>}
        {showNotes && status === "summary-only" && <p className="mt-1.5 text-[12px] text-amber-ink">{c.saved.summaryOnly}</p>}
      </div>
      <button
        type="button"
        aria-label={c.saved.remove}
        title={c.saved.remove}
        onClick={() => { void removeStar(item.id); }}
        className="-my-1 grid size-7 shrink-0 place-items-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink"
      >
        <IconClose size={14} />
      </button>
    </li>
  );
}

export default function MySpacePage() {
  const locale = useLocale();
  const c = copy[locale];
  const view = useAccount();
  const history = useHistory();
  const starred = useStarred();
  const readSet = useReadSet();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab");
  const tab: Tab = rawTab === "history" || rawTab === "saved" ? rawTab : "overview";
  const [confirmClear, setConfirmClear] = useState(false);
  const [availability, setAvailability] = useState<Record<string, string>>({});

  const signedIn = view.ready && view.signedIn;
  const email = signedIn ? view.email ?? "" : "";
  const nickname = useNickname();
  const avatar = useAvatar();
  const displayName = nickname ?? (signedIn && email ? email : c.guestName);
  const stats = useMemo(() => buildSpaceStats(history, Date.now()), [history]);
  const groups = useMemo(() => groupHistoryByDay(history), [history]);
  const today = beijingDate(Date.now());

  // Star availability: the same batched endpoint the saved page uses so a withdrawn item is shown
  // without a link. 100 ids per request keeps the query string under the gateway URL limit.
  const starredIds = starred.map((s) => s.id).join(",");
  useEffect(() => {
    if (!starredIds) {
      setAvailability({});
      return;
    }
    const ids = starredIds.split(",");
    const controller = new AbortController();
    void (async () => {
      const out: Record<string, string> = {};
      for (let i = 0; i < ids.length; i += 100) {
        try {
          const res = await fetch(
            publicPath("/api/site/items/availability?ids=" + encodeURIComponent(ids.slice(i, i + 100).join(",")) + (locale === "en" ? "&lang=en" : "")),
            { signal: controller.signal },
          );
          if (!res.ok) continue;
          Object.assign(out, (await res.json()) as Record<string, string>);
        } catch {
          if (controller.signal.aborted) return;
        }
      }
      if (!controller.signal.aborted) setAvailability(out);
    })();
    return () => controller.abort();
  }, [starredIds]);

  const selectTab = (next: Tab) => {
    const nextParams = new URLSearchParams(params);
    if (next === "overview") nextParams.delete("tab");
    else nextParams.set("tab", next);
    setParams(nextParams, { replace: true, preventScrollReset: true });
  };

  const syncStatus = syncLabelFor(view.status, view.pending, c);
  const statusDot = view.status === "syncing"
    ? "bg-accent"
    : view.pending || view.status === "offline" || view.status === "error"
      ? "bg-amber"
      : "bg-ok";

  const statusLine = signedIn
    ? [
        <span key="dot" className={"inline-block size-1.5 rounded-full " + statusDot} aria-hidden="true" />,
        <span key="label">{syncStatus}</span>,
        view.syncedAt ? <span key="time" className="num text-ink-4">· {c.lastSynced(clockLabel(view.syncedAt, locale))}</span> : null,
      ]
    : [<span key="guest" className="text-ink-4">{c.guestStatus}</span>];

  // Identity editor: nickname, built-in avatar or an uploaded photo. The picked photo is centre-cropped
  // and compressed in the browser for preview; it is uploaded only when the reader saves, so cancelling
  // leaves neither a server file nor a changed sync document.
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [avatarDraft, setAvatarDraft] = useState(DEFAULT_AVATAR);
  const [pendingAvatar, setPendingAvatar] = useState<{ blob: Blob; previewUrl: string; name: string } | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const previewUrlRef = useRef<string | null>(null);
  const { mark: avatarMark, color: avatarColor } = parseAvatar(avatarDraft);
  const uploadedDraft = isUploadedAvatarValue(avatarDraft);
  const builtinSelected = !pendingAvatar && !uploadedDraft;

  const releasePreview = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  };
  useEffect(() => releasePreview, []);

  const clearPendingAvatar = () => {
    releasePreview();
    setPendingAvatar(null);
  };

  const avatarErrorText = (error: unknown): string => {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
    const messages = c.identity.uploadErrors as Record<string, string>;
    if (code && messages[code]) return messages[code]!;
    if (error instanceof AccountApiError && error.detail) return error.detail;
    return c.identity.uploadErrors.fallback;
  };

  const openIdentity = () => {
    setNicknameDraft(nickname ?? "");
    setAvatarDraft(avatar);
    clearPendingAvatar();
    setAvatarBusy(false);
    setIdentityError(null);
    setEditingIdentity(true);
  };

  const closeIdentity = () => {
    clearPendingAvatar();
    setAvatarBusy(false);
    setIdentityError(null);
    setEditingIdentity(false);
  };

  const pickAvatarFile = async (file: File | null | undefined) => {
    if (!file) return;
    setIdentityError(null);
    try {
      const blob = await prepareAvatarImage(file);
      releasePreview();
      const previewUrl = URL.createObjectURL(blob);
      previewUrlRef.current = previewUrl;
      setPendingAvatar({ blob, previewUrl, name: file.name });
    } catch (error) {
      setIdentityError(avatarErrorText(error));
    }
  };

  const chooseBuiltinAvatar = (value: string) => {
    clearPendingAvatar();
    setAvatarDraft(value);
  };

  const saveIdentity = async () => {
    if (avatarBusy) return;
    const trimmed = nicknameDraft.trim();
    if (trimmed && !isNicknameValue(trimmed)) {
      setIdentityError(c.identity.invalid);
      return;
    }
    setIdentityError(null);
    setAvatarBusy(true);
    try {
      let nextAvatar = avatarDraft;
      if (pendingAvatar) {
        if (!signedIn) {
          setIdentityError(c.identity.uploadSignIn);
          return;
        }
        nextAvatar = await uploadReaderAvatar(pendingAvatar.blob);
      }
      setNickname(trimmed || null);
      setAvatar(nextAvatar);
      clearPendingAvatar();
      setEditingIdentity(false);
    } catch (error) {
      setIdentityError(avatarErrorText(error));
    } finally {
      setAvatarBusy(false);
    }
  };

  const homeHref = localeAppPath("/", locale);
  const weeklyMax = Math.max(0, ...stats.weekly.map((p) => p.seconds));
  const weeklyTotal = stats.weekly.reduce((sum, p) => sum + p.seconds, 0);
  const categoryMax = Math.max(1, ...stats.categories.map((cat) => (cat.seconds > 0 ? cat.seconds : cat.count)));
  const recentHistory = history.slice(0, 4);
  const recentSaved = starred.slice(0, 3);

  return (
    <div className="mx-auto max-w-[1000px] pb-12">
      <header className="flex flex-col gap-5 pb-6 pt-5 lg:flex-row lg:items-center lg:justify-between lg:pt-1">
        <div className="flex min-w-0 items-center gap-4">
          <ReaderAvatar value={avatar} name={displayName} className="size-14 lg:size-16" />
          <div className="min-w-0">
            <p className="text-[11px] font-medium tracking-[0.16em] text-ink-4 lg:text-[11.5px]">{c.eyebrow}</p>
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <h1 className="truncate text-[24px] font-bold leading-[1.25] tracking-[-0.01em] text-ink lg:text-[28px]">{displayName}</h1>
              <button
                type="button"
                onClick={openIdentity}
                aria-expanded={editingIdentity}
                className="shrink-0 rounded-full px-2 py-0.5 text-[12px] text-ink-3 ring-1 ring-line-strong transition-colors hover:text-ink"
              >
                {c.identity.edit}
              </button>
            </div>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">{signedIn ? c.signedInLead : c.guestLead}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-ink-3">{statusLine}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {signedIn ? (
            <>
              <button
                type="button"
                disabled={view.status === "syncing"}
                onClick={() => { void syncNowForced(); }}
                className={buttonClass("primary", "sm")}
              >
                {view.status === "syncing" ? c.syncingNow : c.syncNow}
              </button>
              <button type="button" onClick={openAccountPanel} className={buttonClass("secondary", "sm")}>
                {c.openAccount}
              </button>
            </>
          ) : (
            <button type="button" onClick={openAccountPanel} className={buttonClass("primary", "sm")}>
              {c.signIn}
            </button>
          )}
        </div>
      </header>

      {editingIdentity && (
        <section aria-label={c.identity.title} className="rounded-card border border-line-soft bg-surface p-4 lg:p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-ink">{c.identity.title}</h2>
            <p className="text-[12px] text-ink-4">{c.identity.hint}</p>
          </div>
          <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-start">
            {pendingAvatar ? (
              <img src={pendingAvatar.previewUrl} alt={c.identity.uploadPreviewAlt} className="size-14 shrink-0 rounded-full object-cover ring-1 ring-line" />
            ) : (
              <ReaderAvatar value={avatarDraft} name={nicknameDraft.trim() || displayName} className="size-14" />
            )}
            <div className="min-w-0 flex-1 space-y-4">
              <label className="block">
                <span className="text-[12px] font-medium text-ink-3">{c.identity.nicknameLabel}</span>
                <input
                  value={nicknameDraft}
                  onChange={(event) => setNicknameDraft(event.target.value)}
                  maxLength={NICKNAME_MAX}
                  placeholder={c.identity.placeholder}
                  aria-label={c.identity.nicknameLabel}
                  className="mt-1.5 h-10 w-full rounded-control border border-line-strong bg-surface px-3 text-[14px] text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-accent"
                />
                <span className="mt-1 block text-[11.5px] text-ink-4">{c.identity.nicknameHint}</span>
              </label>
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-ink-3">{c.identity.avatarLabel}</span>
                  <span className="text-[11.5px] text-ink-4">{c.identity.uploadOrBuiltin}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {signedIn ? (
                    <>
                      <input
                        ref={avatarInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        aria-label={c.identity.uploadButton}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = "";
                          void pickAvatarFile(file);
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => avatarInputRef.current?.click()}
                        disabled={avatarBusy}
                        className={buttonClass("secondary", "sm")}
                      >
                        {pendingAvatar ? c.identity.uploadReplace : c.identity.uploadButton}
                      </button>
                      {(pendingAvatar || uploadedDraft) && (
                        <button
                          type="button"
                          disabled={avatarBusy}
                          onClick={() => {
                            if (pendingAvatar) clearPendingAvatar();
                            else setAvatarDraft(DEFAULT_AVATAR);
                          }}
                          className={buttonClass("ghost", "sm")}
                        >
                          {c.identity.removeUpload}
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="text-[11.5px] text-ink-4">{c.identity.uploadSignIn}</span>
                  )}
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-4">{c.identity.uploadHint}</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {AVATAR_MARKS.map((mark) => {
                    const active = builtinSelected && avatarMark === mark;
                    return (
                      <button
                        key={mark}
                        type="button"
                        aria-label={c.identity.marks[mark]}
                        aria-pressed={active}
                        onClick={() => chooseBuiltinAvatar(avatarValue(mark, avatarColor))}
                        className={"rounded-full p-0.5 transition-shadow " + (active ? "ring-2 ring-accent" : "ring-1 ring-transparent hover:ring-line-strong")}
                      >
                        <ReaderAvatar value={avatarValue(mark, avatarColor)} name="" className="size-8" />
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {AVATAR_COLORS.map((color) => {
                    const active = builtinSelected && avatarColor === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        aria-label={c.identity.colors[color]}
                        aria-pressed={active}
                        onClick={() => chooseBuiltinAvatar(avatarValue(avatarMark, color))}
                        className={"rounded-full p-0.5 transition-shadow " + (active ? "ring-2 ring-accent" : "ring-1 ring-transparent hover:ring-line-strong")}
                      >
                        <ReaderAvatar value={avatarValue(avatarMark, color)} name="" className="size-6" />
                      </button>
                    );
                  })}
                </div>
              </div>
              {identityError && <p role="alert" className="text-[12px] text-hot">{identityError}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => { void saveIdentity(); }} disabled={avatarBusy} className={buttonClass("primary", "sm")}>{avatarBusy ? c.identity.uploadBusy : c.identity.save}</button>
                <button type="button" onClick={closeIdentity} disabled={avatarBusy} className={buttonClass("ghost", "sm")}>{c.identity.cancel}</button>
                <span className="text-[11.5px] text-ink-4">{signedIn ? c.identity.syncedNote : c.identity.localNote}</span>
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line-soft bg-line-soft lg:grid-cols-4" aria-label={c.title}>
        <Stat label={c.stats.read} value={readSet.size} hint={c.stats.readHint} />
        <Stat label={c.stats.saved} value={starred.length} hint={c.stats.savedHint} />
        <Stat label={c.stats.time} value={durationLabel(stats.totalSeconds, locale)} hint={c.stats.timeHint} />
        <Stat label={c.stats.today} value={durationLabel(stats.todaySeconds, locale)} hint={c.stats.todayHint(stats.todayCount, stats.streakDays)} />
      </section>

      <div role="tablist" aria-label={c.title} className="mt-6 flex items-center gap-1 overflow-x-auto border-b border-line-soft">
        {([
          ["overview", c.tabs.overview, null],
          ["history", c.tabs.history, history.length],
          ["saved", c.tabs.saved, starred.length],
        ] as Array<[Tab, string, number | null]>).map(([key, label, count]) => {
          const active = tab === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(key)}
              className={
                "relative shrink-0 px-3 pb-2.5 pt-2 text-[13px] font-medium transition-colors after:absolute after:inset-x-2 after:bottom-[-1px] after:h-[2px] after:rounded-full " +
                (active ? "text-ink after:bg-accent" : "text-ink-3 hover:text-ink after:bg-transparent")
              }
            >
              {label}
              {count !== null && <span className="num ml-1.5 text-[11.5px] font-normal text-ink-4">{count}</span>}
            </button>
          );
        })}
      </div>

      {tab === "overview" && (
        <div role="tabpanel" className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-5">
            <section className="overflow-hidden rounded-card border border-line-soft bg-surface">
              <header className="flex items-center justify-between gap-3 px-4 pb-3 pt-4 lg:px-5">
                <h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-ink">
                  <IconHistory size={15} className="text-accent" /> {c.overview.recentHistory}
                </h2>
                {history.length > 0 && (
                  <button type="button" onClick={() => selectTab("history")} className="inline-flex items-center gap-0.5 text-[12px] text-ink-3 transition-colors hover:text-accent">
                    {c.overview.viewAll} <IconChevronRight size={13} />
                  </button>
                )}
              </header>
              {recentHistory.length === 0 ? (
                <div className="border-t border-line-soft px-4 py-5 lg:px-5">
                  <EmptyBlock icon={<IconHistory size={20} />} title={c.overview.emptyHistoryTitle} body={c.overview.emptyHistoryBody} cta={c.overview.emptyHistoryCta} to={homeHref} />
                </div>
              ) : (
                <ul className="divide-y divide-line-soft border-t border-line-soft">
                  {recentHistory.map((item) => <HistoryRow key={item.id} item={item} locale={locale} c={c} compact />)}
                </ul>
              )}
            </section>

            <section className="overflow-hidden rounded-card border border-line-soft bg-surface">
              <header className="flex items-center justify-between gap-3 px-4 pb-3 pt-4 lg:px-5">
                <h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-ink">
                  <IconBookmark size={15} className="text-accent" /> {c.overview.recentSaved}
                </h2>
                {starred.length > 0 && (
                  <button type="button" onClick={() => selectTab("saved")} className="inline-flex items-center gap-0.5 text-[12px] text-ink-3 transition-colors hover:text-accent">
                    {c.overview.manageSaved} <IconChevronRight size={13} />
                  </button>
                )}
              </header>
              {recentSaved.length === 0 ? (
                <div className="border-t border-line-soft px-4 py-5 lg:px-5">
                  <EmptyBlock icon={<IconBookmark size={20} />} title={c.overview.emptySavedTitle} body={c.overview.emptySavedBody} cta={c.overview.emptySavedCta} to={homeHref} />
                </div>
              ) : (
                <ul className="divide-y divide-line-soft border-t border-line-soft">
                  {recentSaved.map((item) => <SavedRow key={item.id} item={item} status={availability[item.id]} locale={locale} c={c} showNotes={false} />)}
                </ul>
              )}
            </section>
          </div>

          <aside className="min-w-0 space-y-4">
            <section className="rounded-card border border-line-soft bg-surface p-4 lg:p-5">
              <header className="flex items-center justify-between gap-3">
                <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                  <IconChart size={15} className="text-accent" /> {c.overview.weeklyTitle}
                </h2>
                <span className="num text-[12px] text-ink-3">{durationLabel(weeklyTotal, locale)}</span>
              </header>
              {weeklyMax === 0 ? (
                <p className="mt-3 text-[12px] leading-relaxed text-ink-4">{c.overview.weeklyEmpty}</p>
              ) : (
                <div className="mt-5 flex h-28 items-end gap-1.5" aria-hidden="true">
                  {stats.weekly.map((point) => {
                    const pct = Math.max(5, Math.round((point.seconds / weeklyMax) * 100));
                    return (
                      <div key={point.date} className="flex min-w-0 flex-1 flex-col items-center gap-2">
                        <div className="flex h-20 w-full items-end justify-center">
                          <div
                            className={"w-full max-w-[20px] rounded-t-[4px] " + (point.isToday ? "bg-accent" : "bg-accent/25")}
                            style={{ height: point.seconds > 0 ? pct + "%" : "3px" }}
                            title={point.date + " · " + durationLabel(point.seconds, locale)}
                          />
                        </div>
                        <span className={"text-[10.5px] " + (point.isToday ? "font-semibold text-ink-2" : "text-ink-4")}>
                          {weekdayShort(point.date, locale)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="rounded-card border border-line-soft bg-surface p-4 lg:p-5">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                <IconClock size={15} className="text-accent" /> {c.overview.categoriesTitle}
              </h2>
              {stats.categories.length === 0 ? (
                <p className="mt-3 text-[12px] leading-relaxed text-ink-4">{c.overview.categoriesEmpty}</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {stats.categories.slice(0, 4).map((cat) => {
                    const label = categoryLabel(cat.key, locale) ?? c.overview.uncategorized;
                    const raw = cat.seconds > 0 ? cat.seconds : cat.count;
                    const pct = Math.max(5, Math.round((raw / categoryMax) * 100));
                    return (
                      <li key={cat.key ?? "none"}>
                        <div className="flex items-center justify-between gap-2 text-[12.5px]">
                          <span className="min-w-0 truncate text-ink-2">{label}</span>
                          <span className="num shrink-0 text-ink-4">
                            {cat.seconds > 0 ? durationLabel(cat.seconds, locale) : c.history.count(cat.count)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-bg-sunk">
                          <div className="h-full rounded-full bg-accent/70" style={{ width: pct + "%" }} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="rounded-card border border-line-soft bg-bg-sunk/60 p-4 lg:p-5">
              <h2 className="text-[13.5px] font-semibold text-ink">{c.overview.dataTitle}</h2>
              <p className="mt-2 text-[12px] leading-relaxed text-ink-3">{signedIn ? c.overview.dataRemote : c.overview.dataLocal}</p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-ink-3">{signedIn ? c.overview.dataSync : c.syncNote}</p>
              <Link to={localeAppPath("/starred", locale)} className="mt-3 inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:text-accent-ink">
                {c.overview.dataExport} <IconChevronRight size={13} />
              </Link>
            </section>
          </aside>
        </div>
      )}

      {tab === "history" && (
        <div role="tabpanel" className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[12.5px] leading-relaxed text-ink-3">{c.history.lead}</p>
            {history.length > 0 && !confirmClear && (
              <button type="button" onClick={() => setConfirmClear(true)} className="text-[12.5px] text-ink-3 transition-colors hover:text-hot">
                {c.history.clear}
              </button>
            )}
          </div>
          {confirmClear && (
            <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line-soft bg-bg-sunk/70 px-4 py-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-ink">{c.history.clearConfirmTitle(history.length)}</p>
                <p className="mt-0.5 text-[12px] text-ink-4">{signedIn ? c.history.clearConfirmBodyRemote : c.history.clearConfirmBody}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button type="button" onClick={() => { setConfirmClear(false); void clearHistory(); void reportHistoryClear(); }} className={buttonClass("primary", "sm")}>{c.history.clearConfirm}</button>
                <button type="button" onClick={() => setConfirmClear(false)} className={buttonClass("ghost", "sm")}>{c.history.cancel}</button>
              </div>
            </div>
          )}
          {history.length === 0 ? (
            <div className="mt-4">
              <EmptyBlock icon={<IconHistory size={20} />} title={c.history.emptyTitle} body={readSet.size > 0 ? c.history.legacyEmpty(readSet.size) : c.history.emptyBody} cta={c.history.emptyCta} to={homeHref} />
              <p className="mt-3 text-[12px] leading-relaxed text-ink-4">{signedIn ? c.history.reportedNote : c.history.localNote}</p>
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {groups.map((group) => (
                <section key={group.date} className="overflow-hidden rounded-card border border-line-soft bg-surface">
                  <header className="flex items-baseline justify-between gap-3 border-b border-line-soft px-4 py-3 lg:px-5">
                    <h2 className="text-[13px] font-semibold text-ink">{dayHeading(group.date, today, locale)}</h2>
                    <span className="num text-[12px] text-ink-4">{c.history.count(group.items.length)}</span>
                  </header>
                  <ul className="divide-y divide-line-soft">
                    {group.items.map((item) => <HistoryRow key={item.id} item={item} locale={locale} c={c} />)}
                  </ul>
                </section>
              ))}
              <p className="text-[12px] leading-relaxed text-ink-4">{signedIn ? c.history.reportedNote : c.history.localNote}</p>
            </div>
          )}
        </div>
      )}

      {tab === "saved" && (
        <div role="tabpanel" className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[12.5px] leading-relaxed text-ink-3">{c.saved.lead}</p>
            <Link to={localeAppPath("/starred", locale)} className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:text-accent-ink">
              <IconDownload size={13} /> {c.saved.manage}
            </Link>
          </div>
          {starred.length === 0 ? (
            <div className="mt-4">
              <EmptyBlock icon={<IconBookmark size={20} />} title={c.saved.emptyTitle} body={c.saved.emptyBody} cta={c.saved.emptyCta} to={homeHref} />
            </div>
          ) : (
            <div className="mt-4 overflow-hidden rounded-card border border-line-soft bg-surface">
              <ul className="divide-y divide-line-soft">
                {starred.map((item) => <SavedRow key={item.id} item={item} status={availability[item.id]} locale={locale} c={c} />)}
              </ul>
            </div>
          )}
          {!signedIn && <p className="mt-3 text-[12px] leading-relaxed text-ink-4">{c.saved.localNote}</p>}
        </div>
      )}
    </div>
  );
}
