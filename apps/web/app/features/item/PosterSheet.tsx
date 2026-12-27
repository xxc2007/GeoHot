// Share poster sheet: the server-rendered FULL-ARTICLE long image (everything the article page shows,
// with a QR code to the article), to preview by scrolling, save, or hand to the system share sheet.
// Loaded on demand from the article page; slides up on phones, centred on desktop.
import { useEffect, useRef, useState } from "react";
import { SITE } from "@aihot/industry/site";
import { Presence } from "../../components/ui/Presence";
import { IconClose, IconDownload, IconShare } from "../../components/icons";
import { focusWhenReady, returnFocus } from "../../lib/focus-when-ready.ts";
import { useLocale } from "../../lib/i18n";
import { copy } from "../../lib/i18n/item-ui";
import { longPosterPath } from "../../lib/poster-url.ts";

export default function PosterSheet({ id, title, open, onClose }: { id: string; title: string; open: boolean; onClose: () => void }) {
  // 海报文案随页面语言（lib/i18n/item-ui.ts 的 poster 段）；条目标题本身是内容，不翻。
  const locale = useLocale();
  const t = copy[locale].poster;
  // The poster follows the page language, carries the deployment prefix, and is cached by the server by
  // content hash + ETag. attempt only changes the URL after a failed request so the retry is a fresh fetch.
  const baseSrc = longPosterPath(id, locale);
  const [attempt, setAttempt] = useState(0);
  const src = attempt === 0 ? baseSrc : `${baseSrc}${baseSrc.includes("?") ? "&" : "?"}retry=${attempt}`;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [canShareFile, setCanShareFile] = useState(false);
  const [shareFailed, setShareFailed] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  // A temporary image failure must not survive closing and reopening the sheet.
  // The item route keeps this component mounted after its first use.
  useEffect(() => {
    if (!open) return;
    setLoaded(false);
    setFailed(false);
    setDims(null);
    setAttempt(0);
  }, [open, baseSrc]);

  // The sheet claims to be a modal dialog, so it has to behave like one: the same three things
  // components/ui/Lightbox.tsx and features/item/TocSheet.tsx do. Focus moves in on open, Tab and
  // Shift-Tab stay inside, Escape closes, and focus goes back to the button that opened it.
  useEffect(() => {
    if (!open) return;
    setShareFailed(false);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const stopFocusRetry = focusWhenReady(() => closeButton.current);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])") ?? [])].filter((el) => el.offsetParent !== null);
      if (!focusable.length) return;
      const at = focusable.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : at === focusable.length - 1 || at === -1 ? 0 : at + 1;
      focusable[next]!.focus();
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    try {
      setCanShareFile(!!navigator.canShare?.({ files: [new File([], "p.png", { type: "image/png" })] }));
    } catch {
      setCanShareFile(false);
    }
    return () => {
      stopFocusRetry();
      document.removeEventListener("keydown", onKey);
      root.style.overflow = overflow;
      returnFocus(opener);
    };
  }, [open, onClose]);

  // A newly opened poster always starts at the top of the article.
  useEffect(() => {
    if (open) preview.current?.scrollTo({ top: 0 });
  }, [open, src]);

  async function share() {
    try {
      const res = await fetch(src);
      if (!res.ok) throw new Error(`poster ${res.status}`);
      const blob = await res.blob();
      await navigator.share({ files: [new File([blob], `${SITE.mcpPrefix}-${id}.png`, { type: "image/png" })], title });
      setShareFailed(false);
    } catch (e) {
      // 取图失败或系统分享面板拒绝，都要说出来；读者按「取消」关掉面板不算失败，保存那条路一直在。
      if ((e as DOMException)?.name !== "AbortError") setShareFailed(true);
    }
  }

  return (
    <Presence show={open} enter="anim-fade-in" exit="anim-fade-out" duration={220}>
      <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
        <button type="button" aria-label={t.close} tabIndex={-1} className="absolute inset-0 bg-[rgba(8,14,15,0.55)] backdrop-blur-[3px]" onClick={onClose} />
        <div
          ref={dialog}
          role="dialog"
          aria-modal="true"
          aria-label={t.dialogAria}
          className="poster-sheet anim-sheet-in relative flex max-h-[92dvh] w-full flex-col rounded-t-sheet bg-surface px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3 shadow-[0_-12px_40px_rgba(0,0,0,0.18)] sm:w-[min(560px,calc(100vw-32px))] sm:rounded-sheet sm:px-6 sm:pb-5 sm:pt-4 sm:shadow-[0_12px_40px_rgba(0,0,0,0.18)]"
        >
          <span className="mx-auto mb-3 h-1 w-10 rounded-full bg-line-strong sm:hidden" aria-hidden="true" />
          <div className="mb-3 flex w-full items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-[14px] font-semibold text-ink">{t.title}</span>
              <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-ink">{t.longBadge}</span>
            </div>
            <button ref={closeButton} type="button" onClick={onClose} className="grid size-8 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink" aria-label={t.close}>
              <IconClose size={16} />
            </button>
          </div>

          {/* Scrollable preview: the poster is wider than the frame and as tall as the article. */}
          <div
            ref={preview}
            className="relative h-[min(58dvh,620px)] w-full overflow-y-auto overscroll-contain rounded-card border border-line bg-bg-sunk sm:h-[min(62dvh,660px)]"
          >
            {!failed && (
              <img
                key={src}
                src={src}
                alt={t.imageAlt(title)}
                className={`block h-auto w-full transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`}
                onLoad={(e) => {
                  setLoaded(true);
                  setFailed(false);
                  setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
                  preview.current?.scrollTo({ top: 0 });
                }}
                onError={() => {
                  setFailed(true);
                  setLoaded(false);
                }}
              />
            )}
            {!loaded && !failed && (
              <div role="status" aria-live="polite" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[linear-gradient(110deg,var(--bg-sunk)_35%,var(--surface)_50%,var(--bg-sunk)_65%)] bg-[length:200%_100%] px-6 text-center">
                <span className="size-6 animate-spin rounded-full border-2 border-line-strong border-t-accent" aria-hidden="true" />
                <span className="text-[13px] text-ink-3">{t.generating}</span>
              </div>
            )}
            {failed && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
                <p className="text-[13px] leading-relaxed text-ink-3">{t.failed}</p>
                <button
                  type="button"
                  onClick={() => {
                    setFailed(false);
                    setLoaded(false);
                    setAttempt((n) => n + 1);
                  }}
                  className="inline-flex h-9 items-center rounded-full border border-line-strong px-4 text-[13px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink"
                >
                  {t.retry}
                </button>
              </div>
            )}
          </div>

          <p className="mt-3 text-center text-[12.5px] leading-relaxed text-ink-3">
            {t.saveHint}
            <span className="mx-1.5 text-ink-4" aria-hidden="true">·</span>
            <span>{t.scrollHint}</span>
            {dims && <span className="num ml-1.5 text-ink-4">{dims.w} × {dims.h}</span>}
          </p>
          <div className="mt-3 flex w-full gap-2">
            {failed ? (
              <button
                type="button"
                onClick={() => {
                  setFailed(false);
                  setLoaded(false);
                  setAttempt((n) => n + 1);
                }}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-accent text-[13.5px] font-medium text-accent-contrast transition-colors hover:bg-accent-ink"
              >
                {t.retry}
              </button>
            ) : (
              <a
                href={src}
                download={`${SITE.mcpPrefix}-${id}.png`}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-accent text-[13.5px] font-medium text-accent-contrast transition-colors hover:bg-accent-ink"
              >
                <IconDownload size={15} /> {t.save}
              </a>
            )}
            {canShareFile && loaded && !failed && (
              <button type="button" onClick={share} className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface text-[13.5px] font-medium text-ink transition-colors hover:border-ink-4">
                <IconShare size={15} /> {t.share}
              </button>
            )}
          </div>
          {shareFailed && <p role="status" className="mt-2 text-center text-[12.5px] text-ink-3">{t.shareFailed}</p>}
        </div>
      </div>
    </Presence>
  );
}
