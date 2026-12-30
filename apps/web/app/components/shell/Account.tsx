// Account entry (desktop sidebar) and the optional email-code sign-in / sync dialog. Anonymous
// readers never need this; the dialog only opens when they ask for it. Styling follows the site's
// paper tokens and rounded-sheet dialogs (TocSheet / Lightbox focus and Escape conventions).
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import {
  AccountApiError,
  closeAccountPanel,
  confirmAccountAction,
  logoutAccount,
  openAccountPanel,
  sendAccountCode,
  syncNowForced,
  useAccount,
  verifyAccountCode,
  type AccountProblem,
  type AccountView,
} from "../../lib/account.ts";
import { localeAppPath, useLocale } from "../../lib/i18n.ts";
import { copy as copySet, type AccountCopy } from "../../lib/i18n/account.ts";
import { accountEntryAvatar, accountEntryText } from "../../lib/account-entry.ts";
import { useAvatar, useNickname } from "../../lib/local-state.ts";
import { focusWhenReady, returnFocus } from "../../lib/focus-when-ready.ts";
import { Presence } from "../ui/Presence.tsx";
import { buttonClass } from "../ui/Controls.tsx";
import { ReaderAvatar } from "../ui/ReaderAvatar.tsx";
import { IconClose, IconUsers } from "../icons.tsx";

const INPUT_CLASS =
  "h-11 w-full rounded-control border border-line-strong bg-surface px-3.5 text-[14px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)]";

function problemText(problem: AccountProblem, c: AccountCopy): string {
  switch (problem.code) {
    case "invalid_email": return c.errors.invalid_email();
    case "too_many": return c.errors.too_many(problem.retryAfter);
    case "mail_full": return c.errors.mail_full();
    case "mail_off":
    case "temporarily_unavailable": return c.errors.mail_off();
    case "wrong_code": return c.errors.wrong_code(problem.triesLeft);
    case "code_expired": return c.errors.code_expired();
    case "rate_limited": return c.errors.rate_limited();
    case "too_large": return c.errors.too_large();
    case "sync_limited": return c.errors.sync_limited();
    case "conflict": return c.errors.conflict();
    case "account_changed": return c.errors.account_changed();
    default: return c.errors.default();
  }
}

function errorText(error: unknown, c: AccountCopy): string {
  if (error instanceof AccountApiError) {
    return problemText({ status: error.status, code: error.code, detail: error.detail, retryAfter: error.retryAfter, triesLeft: error.triesLeft }, c);
  }
  return c.errors.network();
}

function syncLabel(view: AccountView, c: AccountCopy): string {
  if (view.status === "syncing") return c.statusSyncing;
  if (view.status === "offline") return c.statusOffline;
  if (view.status === "error") return c.statusError;
  if (view.pending) return c.statusPending;
  return c.statusIdle;
}

function clock(ms: number, locale: "zh" | "en"): string {
  try {
    return new Date(ms).toLocaleTimeString(locale === "en" ? "en-US" : "zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

/** Sidebar button: "Sign in / sync" when anonymous; when signed in, the reader's avatar and nickname
 *  (falling back to the account email) with a status dot. Avatar and nickname both read the same
 *  local-state stores as My Space, so edits there re-render this entry immediately without a reload. */
export function AccountSidebarButton() {
  const view = useAccount();
  const nickname = useNickname();
  const avatar = useAvatar();
  const locale = useLocale();
  const c = copySet[locale];
  const { label, title } = accountEntryText(view, nickname, c);
  const avatarValue = accountEntryAvatar(view, avatar);
  const dot = view.pending || view.status === "offline" || view.status === "error" ? "bg-amber" : view.status === "syncing" ? "bg-accent" : "bg-ok";
  return (
    <button
      type="button"
      onClick={openAccountPanel}
      title={title}
      aria-label={title}
      className="flex h-10 w-full items-center gap-2 rounded-control border border-line-soft px-2 text-left text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-bg-sunk hover:text-ink"
    >
      {avatarValue ? (
        <ReaderAvatar value={avatarValue} name="" className="size-6 ring-1 ring-line" />
      ) : (
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-bg-sunk text-ink-3 ring-1 ring-line-soft" aria-hidden="true">
          <IconUsers size={14} />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {view.signedIn && <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />}
    </button>
  );
}

type Step = "email" | "code";
type ConfirmAction = "logout-all" | "delete";

export function AccountDialog() {
  const view = useAccount();
  const locale = useLocale();
  const c = copySet[locale];
  const open = view.panelOpen;
  const [step, setStep] = useState<Step>("email");
  // True right after a code was accepted: shows a slim green success notice at the top centre of the
  // page (non-modal) instead of the management panel. "Account & sync" in the bar opens the panel, and
  // the sidebar/More entry keeps working as before. Dismissed by the close button, Escape or after 8 s.
  const [justVerified, setJustVerified] = useState(false);
  const [successHold, setSuccessHold] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmSent, setConfirmSent] = useState(false);
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmCooldown, setConfirmCooldown] = useState(0);

  const dialogRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const confirmCodeRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const resetForm = () => {
    setStep("email");
    setCode("");
    setBusy(false);
    setError(null);
    setNotice(null);
    setCooldown(0);
    setConfirmAction(null);
    setConfirmSent(false);
    setConfirmCode("");
    setConfirmCooldown(0);
  };

  useEffect(() => {
    if (!open) {
      resetForm();
      setEmail("");
    }
  }, [open]);

  // Opening the account panel (sidebar, More page) always takes over from the success notice.
  useEffect(() => {
    if (open) setJustVerified(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      setCooldown((v) => (v > 0 ? v - 1 : 0));
      setConfirmCooldown((v) => (v > 0 ? v - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  // Dialog mechanics: lock page scroll, move focus in, trap Tab, close on Escape, restore focus on close.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const stopFocus = focusWhenReady(() => (view.signedIn ? closeRef.current : emailRef.current) ?? closeRef.current);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeAccountPanel();
        return;
      }
      if (e.key !== "Tab") return;
      const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled])") ?? [])].filter((el) => el.offsetParent !== null);
      if (!focusable.length) return;
      const at = focusable.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : at === focusable.length - 1 || at === -1 ? 0 : at + 1;
      focusable[next]!.focus();
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      stopFocus();
      document.removeEventListener("keydown", onKey);
      root.style.overflow = overflow;
      returnFocus(opener);
    };
  }, [open, view.signedIn]);

  useEffect(() => {
    if (!open || view.signedIn) return;
    if (step === "code") return focusWhenReady(() => codeRef.current);
    return focusWhenReady(() => emailRef.current);
  }, [open, step, view.signedIn]);

  useEffect(() => {
    if (!open || !confirmSent) return;
    return focusWhenReady(() => confirmCodeRef.current);
  }, [open, confirmSent]);

  // The success bar is a status notice, not a dialog: no focus trap or scroll lock, but Escape dismisses
  // it and it folds away on its own after 8 s (paused while the pointer or keyboard focus is on it).
  const showSuccessBar = view.ready && view.signedIn && justVerified;
  useEffect(() => {
    if (!showSuccessBar) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setJustVerified(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showSuccessBar]);
  useEffect(() => {
    if (!showSuccessBar || successHold) return;
    const timer = window.setTimeout(() => setJustVerified(false), 8000);
    return () => window.clearTimeout(timer);
  }, [showSuccessBar, successHold]);

  const sendCode = async (target: string, resend: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await sendAccountCode(target, "login");
      setEmail(target.toLowerCase());
      setStep("code");
      setCode("");
      setCooldown(res.retryAfter);
      if (resend) setNotice(locale === "en" ? "A new code is on its way." : "新的验证码已经发出。");
    } catch (err) {
      setError(errorText(err, c));
    } finally {
      setBusy(false);
    }
  };

  const onSubmitEmail = (e: FormEvent) => {
    e.preventDefault();
    const target = email.trim();
    if (target && !busy) void sendCode(target, false);
  };

  const onResend = () => {
    if (email && !busy && cooldown === 0) void sendCode(email, true);
  };

  const onVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (code.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await verifyAccountCode(email, code);
      setStep("email");
      setCode("");
      setCooldown(0);
      // Only if the reader is still looking at the dialog; closing it mid-request should not pop the
      // success notice on the next open. The dialog closes first, then the top bar appears over the page.
      if (openRef.current) {
        closeAccountPanel();
        setJustVerified(true);
      }
    } catch (err) {
      setError(errorText(err, c));
    } finally {
      setBusy(false);
    }
  };

  const onLogout = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await logoutAccount();
      if (result === "unsent") setError(c.logoutUnsent);
      else resetForm();
    } catch (err) {
      setError(errorText(err, c));
    } finally {
      setBusy(false);
    }
  };

  const beginConfirm = (action: ConfirmAction) => {
    setConfirmAction(action);
    setConfirmSent(false);
    setConfirmCode("");
    setConfirmCooldown(0);
    setError(null);
    setNotice(null);
  };

  const sendConfirm = async () => {
    const action = confirmAction;
    const target = view.email;
    if (!action || !target) return;
    setBusy(true);
    setError(null);
    try {
      const res = await sendAccountCode(target, action);
      setConfirmSent(true);
      setConfirmCooldown(res.retryAfter);
    } catch (err) {
      setError(errorText(err, c));
    } finally {
      setBusy(false);
    }
  };

  const onConfirmSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const action = confirmAction;
    const target = view.email;
    if (!action || !target || confirmCode.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await confirmAccountAction(action, target, confirmCode);
      resetForm();
    } catch (err) {
      setError(errorText(err, c));
    } finally {
      setBusy(false);
    }
  };

  const errorBlock = error ? (
    <p role="alert" className="mt-3 rounded-card bg-hot-soft px-3 py-2 text-[12.5px] leading-relaxed text-hot">{error}</p>
  ) : null;
  const noticeBlock = notice ? (
    <p role="status" className="mt-3 rounded-card bg-accent-soft px-3 py-2 text-[12.5px] leading-relaxed text-accent-ink">{notice}</p>
  ) : null;

  const closeButton = (
    <button
      ref={closeRef}
      type="button"
      aria-label={c.closeAria}
      onClick={closeAccountPanel}
      className="grid size-8 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink"
    >
      <IconClose size={16} />
    </button>
  );

  const privacyFooter = (
    <p className="mt-4 text-center text-[12px] leading-relaxed text-ink-4">
      {c.agreePrefix}{" "}
      <Link to={localeAppPath("/terms", locale)} onClick={closeAccountPanel} className="text-accent hover:underline">{c.terms}</Link>{" "}
      {c.andText}{" "}
      <Link to={localeAppPath("/privacy", locale)} onClick={closeAccountPanel} className="text-accent hover:underline">{c.privacy}</Link>
    </p>
  );

  let body: ReactNode;
  if (view.ready && view.signedIn) {
    const actionLabel = confirmAction === "logout-all" ? c.logoutAll : confirmAction === "delete" ? c.deleteAccount : "";
    body = (
      <>
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="account-dialog-title" className="text-[17px] font-semibold text-ink">{c.titleAccount}</h2>
            <p className="mt-1 truncate text-[13px] text-ink-3">{view.email}</p>
          </div>
          {closeButton}
        </header>
        <div className="mt-4 grid gap-2 rounded-card border border-line-soft bg-bg-sunk/60 p-3 text-[13px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink-2">{syncLabel(view, c)}</span>
            <span className="num text-[12px] text-ink-4">{view.syncedAt ? `${c.lastSynced} ${clock(view.syncedAt, locale)}` : ""}</span>
          </div>
          <div className="text-ink-3">{c.counts(view.counts.starred, view.counts.read)}</div>
          {view.status === "error" && view.error && <p role="alert" className="text-[12.5px] leading-relaxed text-hot">{problemText(view.error, c)}</p>}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to={localeAppPath("/me", locale)} onClick={closeAccountPanel} className={buttonClass("primary", "sm")}>
            {c.openSpace}
          </Link>
          <button type="button" disabled={view.status === "syncing" || busy} onClick={() => { void syncNowForced(); }} className={buttonClass("secondary", "sm")}>
            {view.status === "syncing" ? c.syncingNow : c.syncNow}
          </button>
          <button type="button" onClick={() => void onLogout()} disabled={busy} className={buttonClass("secondary", "sm")}>{c.logout}</button>
        </div>
        {errorBlock}
        {noticeBlock}
        <p className="mt-3 text-[12px] leading-relaxed text-ink-4">{c.logoutHint}</p>
        <div className="mt-4 border-t border-line-soft pt-3">
          {confirmAction ? (
            <div>
              <p className="text-[12.5px] leading-relaxed text-ink-2">{c.confirmLead(actionLabel, view.email ?? "")}</p>
              {confirmSent ? (
                <form onSubmit={(e) => void onConfirmSubmit(e)} className="mt-2.5 space-y-2">
                  <input
                    ref={confirmCodeRef}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    aria-label={c.codeLabel}
                    placeholder={c.codePlaceholder}
                    value={confirmCode}
                    onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className={`${INPUT_CLASS} tracking-[0.3em]`}
                  />
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={busy || confirmCode.length !== 6} className={buttonClass("primary", "sm")}>{busy ? c.confirming : c.confirm}</button>
                    <button type="button" onClick={() => void sendConfirm()} disabled={busy || confirmCooldown > 0} className={buttonClass("ghost", "sm")}>
                      {confirmCooldown > 0 ? c.resendIn(confirmCooldown) : c.resend}
                    </button>
                    <button type="button" onClick={() => setConfirmAction(null)} className={buttonClass("ghost", "sm")}>{c.back}</button>
                  </div>
                </form>
              ) : (
                <div className="mt-2.5 flex gap-2">
                  <button type="button" onClick={() => void sendConfirm()} disabled={busy} className={buttonClass("primary", "sm")}>{busy ? c.sending : c.sendConfirmCode}</button>
                  <button type="button" onClick={() => setConfirmAction(null)} className={buttonClass("ghost", "sm")}>{c.back}</button>
                </div>
              )}
              {errorBlock}
            </div>
          ) : (
            <>
              <p className="text-[12px] leading-relaxed text-ink-4">{c.dangerHint}</p>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
                <button type="button" onClick={() => beginConfirm("logout-all")} className="text-ink-3 transition-colors hover:text-accent">{c.logoutAll}</button>
                <button type="button" onClick={() => beginConfirm("delete")} className="text-ink-3 transition-colors hover:text-hot">{c.deleteAccount}</button>
              </div>
            </>
          )}
        </div>
      </>
    );
  } else {
    const mailState = view.mailAvailable;
    body = (
      <>
        <header className="flex items-start justify-between gap-3">
          <h2 id="account-dialog-title" className="text-[17px] font-semibold text-ink">{c.titleSignIn}</h2>
          {closeButton}
        </header>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-3">{c.lead}</p>
        {noticeBlock}
        {mailState === null && <p className="mt-4 text-[12.5px] text-ink-4">{c.mailChecking}</p>}
        {mailState === false && <p role="alert" className="mt-4 rounded-card bg-hot-soft px-3 py-2 text-[12.5px] leading-relaxed text-hot">{c.mailUnavailable}</p>}
        {mailState !== false && step === "email" && (
          <form onSubmit={onSubmitEmail} className="mt-4 space-y-2.5">
            <label htmlFor="account-email" className="sr-only">{c.emailLabel}</label>
            <input
              ref={emailRef}
              id="account-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder={c.emailPlaceholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={INPUT_CLASS}
            />
            <button type="submit" disabled={busy || !email.trim()} className={`${buttonClass("primary", "lg")} w-full`}>
              {busy ? c.sending : c.sendCode}
            </button>
            {errorBlock}
          </form>
        )}
        {mailState !== false && step === "code" && (
          <form onSubmit={(e) => void onVerify(e)} className="mt-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 rounded-control border border-line-soft bg-bg-sunk/60 px-3 py-2 text-[12.5px] text-ink-3">
              <span className="min-w-0 truncate">{c.sentTo(email)}</span>
              <button type="button" onClick={() => { setStep("email"); setCode(""); setError(null); setNotice(null); }} className="shrink-0 text-accent hover:underline">
                {c.changeEmail}
              </button>
            </div>
            <label htmlFor="account-code" className="sr-only">{c.codeLabel}</label>
            <div className="flex gap-2">
              <input
                ref={codeRef}
                id="account-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder={c.codePlaceholder}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className={`${INPUT_CLASS} min-w-0 flex-1 tracking-[0.35em]`}
              />
              <button
                type="button"
                disabled={busy || cooldown > 0}
                onClick={onResend}
                className="num h-11 shrink-0 rounded-full border border-line-strong px-4 text-[12px] text-ink-2 transition-colors hover:border-ink-4 disabled:text-ink-4"
              >
                {cooldown > 0 ? c.resendIn(cooldown) : c.resend}
              </button>
            </div>
            <button type="submit" disabled={busy || code.length !== 6} className={`${buttonClass("primary", "lg")} w-full`}>
              {busy ? c.verifying : c.verify}
            </button>
            {errorBlock}
          </form>
        )}
        {privacyFooter}
      </>
    );
  }

  const syncSummary = view.status === "syncing" ? c.successSyncing
    : view.status === "idle" && !view.pending && view.syncedAt ? c.successSynced
    : c.successSyncPending;

  const openPanelFromBar = () => {
    setJustVerified(false);
    openAccountPanel();
  };

  return (
    <>
      <Presence show={open} enter="anim-fade-in" exit="anim-fade-out" duration={180}>
        <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center">
          <button type="button" aria-label={c.closeAria} tabIndex={-1} className="absolute inset-0 bg-[rgba(8,14,15,0.5)] backdrop-blur-[2px]" onClick={closeAccountPanel} />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="account-dialog-title"
            className="anim-sheet-in relative max-h-[92dvh] w-full overflow-y-auto rounded-t-sheet border border-line bg-surface p-5 text-left shadow-[0_-12px_40px_rgba(0,0,0,0.18)] sm:mx-4 sm:max-w-[420px] sm:rounded-sheet sm:shadow-[0_12px_40px_rgba(0,0,0,0.18)]"
          >
            {body}
          </div>
        </div>
      </Presence>

      {/* Login success: a slim, non-modal notice pinned to the top centre (GitHub-style flash notice)
          instead of a full-screen takeover. The page behind stays scrollable and usable; the notice
          carries the account, sync status, the account-panel entry and a dismiss button. */}
      <Presence show={showSuccessBar} enter="anim-drop-in" exit="anim-fade-out" duration={160}>
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 top-0 z-[80] flex justify-center px-3 pt-[max(12px,env(safe-area-inset-top))] sm:px-6 sm:pt-5"
        >
          <div
            data-account-success="true"
            onPointerEnter={() => setSuccessHold(true)}
            onPointerLeave={() => setSuccessHold(false)}
            onFocusCapture={() => setSuccessHold(true)}
            onBlurCapture={() => setSuccessHold(false)}
            className="pointer-events-auto flex max-w-[calc(100vw-24px)] items-center gap-2 rounded-[20px] bg-[#1f7a58] py-2 pl-2.5 pr-1.5 text-white shadow-[0_10px_30px_rgba(9,38,28,0.24)] ring-1 ring-black/5 sm:max-w-[calc(100vw-48px)] sm:gap-3 sm:rounded-full sm:pl-3.5 sm:pr-2"
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white text-[#1f7a58]" aria-hidden="true">
              <svg viewBox="0 0 20 20" className="size-3.5" fill="none">
                <path d="M4.8 10.4 8.2 13.8 15.2 6.4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="anim-draw" />
              </svg>
            </span>
            <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2">
              <span className="whitespace-nowrap text-[13.5px] font-semibold leading-5">{c.successTitle}</span>
              <span className="truncate text-[12px] leading-4 text-white/80 sm:text-[12.5px] sm:leading-5">
                {view.email}
                <span className="mx-1 text-white/35" aria-hidden="true">·</span>
                {syncSummary}
              </span>
            </div>
            <span className="hidden h-4 w-px shrink-0 bg-white/25 sm:block" aria-hidden="true" />
            <button
              type="button"
              onClick={openPanelFromBar}
              className="shrink-0 whitespace-nowrap rounded-full px-2 py-1.5 text-[12.5px] font-medium text-white/95 transition-colors hover:bg-white/15 sm:px-2.5"
            >
              {c.successManage}
            </button>
            <button
              type="button"
              onClick={() => setJustVerified(false)}
              aria-label={c.successCloseAria}
              className="grid size-7 shrink-0 place-items-center rounded-full text-white/75 transition-colors hover:bg-white/15 hover:text-white"
            >
              <IconClose size={14} />
            </button>
          </div>
        </div>
      </Presence>
    </>
  );
}
