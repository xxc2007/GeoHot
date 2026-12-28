import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import type { Route } from "./+types/feedback";
import { Presence } from "../components/ui/Presence";
import { pageMeta } from "../lib/seo";
import { localeAppPath, localeFromPath, useLocale } from "../lib/i18n";
import { copy } from "../lib/i18n/pages/feedback";
import { ChineseContentNotice } from "../components/ui/ChineseNotice";
import { KEYS } from "../lib/local-state";
import { publicPath } from "../lib/public-path";
import { safeBlobSrc } from "../lib/safe-url.ts";
import { IconCheck, IconClose, IconImage } from "../components/icons";
import { RingMark } from "../components/Logo";

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeFromPath(location.pathname);
  const c = copy[locale];
  return pageMeta({ title: c.metaTitle, description: c.metaDescription, path: "/feedback", image: "/og/pages/feedback.png", noindex: true, locale });
}

interface Draft {
  content: string;
  email: string;
  pageUrl: string;
}

function readDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(KEYS.feedbackDraft);
    if (!raw) return null;
    const d = JSON.parse(raw);
    return typeof d === "object" && d ? { content: String(d.content ?? ""), email: String(d.email ?? ""), pageUrl: String(d.pageUrl ?? "") } : null;
  } catch {
    return null;
  }
}

function writeDraft(d: Draft | null) {
  try {
    if (d === null) localStorage.removeItem(KEYS.feedbackDraft);
    else localStorage.setItem(KEYS.feedbackDraft, JSON.stringify({ ...d, savedAt: new Date().toISOString() }));
  } catch {
    // storage unavailable: the form still works
  }
}

const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_TEXT = 2000;

const FIELD =
  "w-full rounded-control border border-line-strong bg-surface px-3.5 text-[14.5px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)]";

/** One numbered step in the sheet. The number is a quiet index, not a decorative badge. */
function Step({ index, title, hint }: { index: number; title: ReactNode; hint?: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mono mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">
        {String(index).padStart(2, "0")}
      </span>
      <div className="min-w-0">
        <h2 className="text-[14px] font-semibold leading-6 text-ink">{title}</h2>
        {hint && <p className="mt-0.5 text-[12px] leading-relaxed text-ink-4">{hint}</p>}
      </div>
    </div>
  );
}

function pageLabel(raw: string): string {
  try {
    const url = new URL(raw);
    return url.host + url.pathname;
  } catch {
    return raw;
  }
}

export default function FeedbackPage() {
  const locale = useLocale();
  const c = copy[locale];
  const [params] = useSearchParams();
  const [draft, setDraft] = useState<Draft>({ content: "", email: "", pageUrl: params.get("from") ?? "" });
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  const [state, setState] = useState<{ kind: "idle" | "sending" | "done" | "error"; message?: string; id?: number }>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // 预览地址交给 <img src> 前先过 scheme 白名单（只认本页 createObjectURL 的 blob:，见 lib/safe-url.ts）。
  // 值虽然只来自上面那次 createObjectURL，但这一层不假设上游——也是 CodeQL js/xss-through-dom 的出口。
  const shotSrc = safeBlobSrc(shot?.url);

  useEffect(() => {
    const saved = readDraft();
    if (saved) setDraft((d) => ({ ...saved, pageUrl: d.pageUrl || saved.pageUrl }));
    else if (!params.get("from") && document.referrer.startsWith(location.origin)) setDraft((d) => ({ ...d, pageUrl: document.referrer }));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => writeDraft(draft.content || draft.email ? draft : null), 400);
    return () => clearTimeout(t);
  }, [draft]);

  useEffect(() => {
    if (!shot) return;
    return () => URL.revokeObjectURL(shot.url);
  }, [shot]);

  const pick = (file: File | null | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return setState({ kind: "error", message: c.shotTypeError });
    if (file.size > MAX_IMAGE) return setState({ kind: "error", message: c.shotSizeError });
    setShot({ file, url: URL.createObjectURL(file) });
    setState({ kind: "idle" });
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (file) pick(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (draft.content.trim().length < 2) return setState({ kind: "error", message: c.emptyContentError });
    setState({ kind: "sending" });
    try {
      const form = new FormData();
      form.set("content", draft.content);
      form.set("email", draft.email);
      form.set("pageUrl", draft.pageUrl);
      if (shot) form.set("screenshot", shot.file);
      const res = await fetch(publicPath("/api/site/feedback"), { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      // body.detail 是接口的报错文案，保持原样不算漏翻；缺省兜底才走字典。
      if (!res.ok) return setState({ kind: "error", message: body.detail ?? c.sendFailed });
      writeDraft(null);
      setState({ kind: "done", id: body.id });
      setDraft({ content: "", email: "", pageUrl: "" });
      setShot(null);
    } catch {
      setState({ kind: "error", message: c.networkFailed });
    }
  };

  if (state.kind === "done") {
    // 成功页脱离表单：整块可用视口内水平垂直居中，内容直接坐在页面背景上。状态恒为「已收到」：
    // 刚提交的反馈只可能是这个状态。
    return (
      <div className="flex min-h-[calc(100dvh-9rem)] w-full flex-col items-center justify-center px-4 py-10 text-center">
        <div className="anim-pop-in flex size-16 items-center justify-center rounded-full bg-ok text-white">
          <IconCheck size={30} />
        </div>
        <p className="mt-6 text-[11px] font-medium tracking-[0.16em] text-ink-4">{c.eyebrow}</p>
        <h1 className="mt-2 text-[24px] font-semibold text-ink">{c.doneTitle}</h1>
        <p className="mt-2 text-[14px] text-ink-3">
          {c.doneBodyPre}
          <span className="mono font-semibold text-ink">#{state.id}</span>
          {c.doneBodyPost}
        </p>
        <p className="mt-4">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-bg-sunk px-3 py-1 text-[12.5px] text-ink-3 ring-1 ring-line-soft">
            <span className="size-1.5 rounded-full bg-ok" />
            {c.doneStatus}
          </span>
        </p>
        <p className="mt-3 text-[13px] text-ink-4">{c.doneHint}</p>
        <Link to="/" reloadDocument className="mt-8 inline-flex h-10 items-center rounded-full bg-ink px-6 text-[14px] font-medium text-bg transition-opacity hover:opacity-90">
          {c.backHome}
        </Link>
      </div>
    );
  }

  const canSend = draft.content.trim().length >= 2 && state.kind !== "sending";
  return (
    <div className="mx-auto w-full max-w-[760px] pb-14">
      <header className="pt-1 sm:pt-3">
        <p className="text-[11px] font-medium tracking-[0.16em] text-ink-4">{c.eyebrow}</p>
        <h1 className="mt-2 text-[26px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink sm:text-[30px]">{c.headline}</h1>
        <p className="mt-2 max-w-[580px] text-[14px] leading-relaxed text-ink-3">{c.lead}</p>
      </header>

      <form
        onSubmit={submit}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          pick(e.dataTransfer.files[0]);
        }}
        className={`mt-6 overflow-hidden rounded-sheet border bg-surface transition-[border-color,box-shadow] ${dragging ? "border-accent shadow-[0_0_0_3px_var(--accent-soft)]" : "border-line shadow-[0_1px_2px_rgba(21,34,36,0.04)]"}`}
      >
        <div className="divide-y divide-line-soft">
          <section className="p-5 sm:p-6">
            <Step index={1} title={c.contentLabel} hint={c.contentHint} />
            <div className="relative mt-3">
              <textarea
                id="fb-content"
                required
                rows={7}
                maxLength={MAX_TEXT}
                value={draft.content}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                placeholder={c.contentPlaceholder}
                className={`${FIELD} block resize-y bg-bg-sunk/40 py-3 pb-9 leading-relaxed focus:bg-surface`}
              />
              <span className="mono pointer-events-none absolute bottom-3 right-3.5 text-[11px] text-ink-4">
                {draft.content.length} / {MAX_TEXT}
              </span>
            </div>
          </section>

          <section className="p-5 sm:p-6">
            <Step
              index={2}
              title={<>{c.emailLabel} <span className="font-normal text-ink-4">{c.optional}</span></>}
              hint={c.contactHint}
            />
            <div className="mt-3">
              <input
                id="fb-email"
                type="email"
                value={draft.email}
                onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                placeholder={c.emailPlaceholder}
                className={`${FIELD} h-11`}
              />
              {draft.pageUrl && (
                <p className="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-ink-4">
                  <span>{c.pageContextLabel}</span>
                  <span className="mono max-w-full truncate rounded-full bg-bg-sunk px-2 py-0.5 text-[11.5px] text-ink-3">{pageLabel(draft.pageUrl)}</span>
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, pageUrl: "" })}
                    className="text-ink-4 underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink-2"
                  >
                    {c.pageContextRemove}
                  </button>
                </p>
              )}
            </div>
          </section>

          <section className="p-5 sm:p-6">
            <Step index={3} title={<>{c.shotLabel} <span className="font-normal text-ink-4">{c.optional}</span></>} hint={c.shotHint} />
            <div className="mt-3">
              {shot ? (
                <div className="flex items-center gap-3.5 rounded-card border border-line-soft bg-bg-sunk/50 p-3">
                  {shotSrc && (
                    <div
                      role="img"
                      aria-label={c.shotPreviewAlt}
                      className="h-16 w-24 shrink-0 rounded-control border border-line bg-surface bg-cover bg-center"
                      // The blob URL is drawn as a CSS background, never as an HTML attribute; safeBlobSrc
                      // still whitelists the blob: scheme.
                      style={{ backgroundImage: `url(${JSON.stringify(shotSrc)})` }}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-ink-2">{shot.file.name}</div>
                    <div className="mono mt-0.5 text-[11.5px] text-ink-4">{(shot.file.size / 1024 / 1024).toFixed(2)} MB</div>
                  </div>
                  <button
                    type="button"
                    aria-label={c.removeShot}
                    onClick={() => setShot(null)}
                    className="grid size-8 shrink-0 place-items-center rounded-full text-ink-4 transition-colors hover:bg-surface hover:text-ink"
                  >
                    <IconClose size={15} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className={`group flex w-full items-center gap-3.5 rounded-card border border-dashed px-4 py-3.5 text-left transition-colors ${dragging ? "border-accent bg-accent-softer" : "border-line-strong hover:border-ink-4 hover:bg-bg-sunk/50"}`}
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-tile bg-bg-sunk text-ink-3 transition-colors group-hover:text-accent">
                    <IconImage size={19} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-semibold text-ink-2">{c.shotButton}</span>
                    <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-4">{c.shotButtonHint}</span>
                  </span>
                </button>
              )}
              {/* The visible button is the control; this input is how it opens the OS picker. Leaving it in
                  the tab order gave an unnamed 1×1 control a focus stop of its own. */}
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => pick(e.target.files?.[0])} />
            </div>
          </section>
        </div>

        <div className="px-5 sm:px-6">
          <Presence show={state.kind === "error"} enter="anim-notice-in" exit="anim-fade-out" duration={160}>
            <p role="alert" className="mt-4 rounded-tile bg-hot-soft px-3.5 py-2.5 text-[13px] text-hot">
              {state.kind === "error" ? state.message : ""}
            </p>
          </Presence>
        </div>

        <div className="mt-4 flex flex-col-reverse gap-3 border-t border-line-soft bg-bg-sunk/40 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="text-[12px] leading-relaxed text-ink-4 sm:max-w-[420px]">
            {c.privacyPre}
            <Link to={localeAppPath("/privacy", locale)} className="text-accent hover:underline">
              {c.privacyLink}
            </Link>
            {c.privacyPost}
          </p>
          <button
            type="submit"
            disabled={!canSend}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 self-start rounded-full bg-accent px-6 text-[14px] font-medium text-accent-contrast transition-[background-color,opacity] hover:bg-accent-ink disabled:bg-line-strong disabled:text-ink-4 sm:self-auto"
          >
            {state.kind === "sending" && <RingMark className="size-4" spinning />}
            {c.send}
          </button>
        </div>
      </form>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <section className="rounded-card border border-line-soft bg-bg-sunk/40 p-4 sm:p-5">
          <h2 className="text-[13px] font-semibold text-ink">{c.tipsTitle}</h2>
          <ol className="mt-2.5 space-y-2">
            {c.tips.map((t, i) => (
              <li key={t} className="flex gap-2 text-[12.5px] leading-relaxed text-ink-3">
                <span className="mono pt-px text-[10.5px] font-bold text-accent">{String(i + 1).padStart(2, "0")}</span>
                {t}
              </li>
            ))}
          </ol>
        </section>
        <section className="rounded-card border border-line-soft bg-bg-sunk/40 p-4 sm:p-5">
          <h2 className="text-[13px] font-semibold text-ink">{c.sourcesTitle}</h2>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-3">{c.sourcesBody}</p>
        </section>
      </div>

      <StatusLookup />
    </div>
  );
}

/** 状态词的键是接口返回的中文枚举值（展示时原样输出，不算漏翻），这里只用来决定配色。 */
const STATUS_ZH: Record<string, string> = { 已收到: "ok", 处理中: "warn", 已回复: "ok", 已解决: "ok" };

/** 折叠的「查询处理状态」卡：编号 + 提交时留的邮箱 → 一个状态词。接口对查不到的回答是同一个
 *  通用空态（不区分编号不存在与邮箱不匹配），因此页面也只给一种提示，不给探测留缝。 */
function StatusLookup() {
  const c = copy[useLocale()];
  const [open, setOpen] = useState(true);
  const [id, setId] = useState("");
  const [email, setEmail] = useState("");
  const [result, setResult] = useState<{ kind: "status" | "missing" | "error"; status?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const lookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(id);
    if (!Number.isInteger(num) || num <= 0) return setResult({ kind: "error" });
    setBusy(true);
    setResult(null);
    try {
      const qs = new URLSearchParams({ id: String(num) });
      if (email.trim()) qs.set("email", email.trim());
      const res = await fetch(publicPath(`/api/site/feedback-status?${qs}`));
      const body = (await res.json().catch(() => ({}))) as { status?: string | null };
      if (res.status === 429) setResult({ kind: "error" });
      else setResult(body.status ? { kind: "status", status: body.status } : { kind: "missing" });
    } catch {
      setResult({ kind: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-5 overflow-hidden rounded-sheet border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left"
      >
        <span className="min-w-0">
          <span className="block text-[14px] font-semibold text-ink">{c.lookupTitle}</span>
          <span className="mt-0.5 block text-[12.5px] text-ink-4">{c.lookupHint}</span>
        </span>
        <span
          aria-hidden
          className={`grid size-7 shrink-0 place-items-center rounded-full bg-bg-sunk text-[11px] text-ink-4 transition-transform ${open ? "rotate-180" : ""}`}
        >
          ▾
        </span>
      </button>
      {open && (
        <form onSubmit={lookup} className="space-y-4 border-t border-line-soft px-5 pb-5 pt-4">
          {/* 本页唯一的数据库动态内容是查询结果里的状态词（接口返回中文，保持原样）：英文页在这段
              动态内容之前放一行说明。中文页渲染为空。 */}
          <ChineseContentNotice />
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="fb-lookup-id" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{c.lookupIdLabel}</label>
              <input id="fb-lookup-id" inputMode="numeric" value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, ""))} placeholder={c.lookupIdPlaceholder} className={`${FIELD} h-11`} />
            </div>
            <div>
              <label htmlFor="fb-lookup-email" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
                {c.emailLabel} <span className="font-normal text-ink-4">{c.lookupEmailNote}</span>
              </label>
              <input id="fb-lookup-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="reader@example.com" className={`${FIELD} h-11`} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={busy || !id.trim()}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-ink px-5 text-[13.5px] font-medium text-bg transition-opacity hover:opacity-90 disabled:bg-line-strong disabled:text-ink-4"
            >
              {busy && <RingMark className="size-4" spinning />}
              {c.lookupSubmit}
            </button>
            {result?.kind === "status" && (
              <span className={`inline-flex items-center gap-1.5 rounded-full bg-bg-sunk px-3 py-1 text-[13px] ring-1 ring-line-soft ${STATUS_ZH[result.status ?? ""] === "warn" ? "text-ink" : "text-ink-2"}`}>
                <span className={`size-1.5 rounded-full ${STATUS_ZH[result.status ?? ""] === "warn" ? "bg-amber" : "bg-ok"}`} />
                {c.statusPrefix}
                {result.status}
              </span>
            )}
          </div>
          <Presence show={result?.kind === "missing"} enter="anim-notice-in" exit="anim-fade-out" duration={160}>
            <p role="status" className="rounded-tile bg-bg-sunk px-3.5 py-2.5 text-[13px] text-ink-3">
              {c.lookupMissing}
            </p>
          </Presence>
          <Presence show={result?.kind === "error"} enter="anim-notice-in" exit="anim-fade-out" duration={160}>
            <p role="alert" className="rounded-tile bg-hot-soft px-3.5 py-2.5 text-[13px] text-hot">
              {busy ? "" : c.lookupError}
            </p>
          </Presence>
        </form>
      )}
    </section>
  );
}
