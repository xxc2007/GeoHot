// One report with a newspaper's structure in the site's own look: a nameplate with its 报眼 (the box
// beside it for the issue and date), a band of the issue's figures, the front page (the lead, today's
// highlights and the page index), then one page per section in two columns, the neighbouring issues
// and a colophon. Colours, type and components are the site's; only the structure is a paper's.
// Rules are hairlines in two weights: line-strong closes the masthead and underlines a page's heading
// and the neighbours; line parts stories, columns and list rows. Nothing is set in solid ink. Stories
// sit in rows of two whose rules run across the page, each story as tall as its neighbour.
import { SITE } from "@aihot/industry/site";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { ReportCitation, ReportDetail, ReportKind, ReportNavigationEntry } from "@aihot/contracts/site";
import { shortSourceName } from "../../lib/format";
import { safeExternalHref } from "../../lib/safe-url.ts";
import { publicPath } from "../../lib/public-path";
import { useLocale, type Locale } from "../../lib/i18n";
import { copy } from "../../lib/i18n/report";
import { Badge } from "../../components/ui/Badge";
import { Lightbox } from "../../components/ui/Lightbox";
import { IconArrowLeft, IconArrowRight, IconArrowUpRight } from "../../components/icons";
import { Kicker } from "../../components/ui/Kicker";
import { SourceAvatar } from "../../components/ui/SourceAvatar";
import { Halftone } from "./Halftone";
import { Nameplate } from "./Nameplate";
import { IssueDots } from "./IssueDots";
import { dateLine, dateMark, headline, isDue, issueNumber, leadAbsentNote, leadCountLine, metricItems, neighbourLabel, reportPath, sectionHeading, shortDay } from "./format";
import { localeAppPath } from "../../lib/i18n";

const pad = (n: number) => String(n).padStart(2, "0");
/**
 * 「今日 / 本周 / 本月」只对读者手上那一份**还当令**的报纸成立：窗口合上之后、下一期该合上的时刻之前
 * （一个周期长度）。回填会印出几百个历史期次，而 `isDue` 只回答"窗口合上了没有"——历史期次对它永远为真，
 * 拿它当"是不是今天"用，1 月的报纸就会写着「今日看点」。
 *
 * 宽限期不能取这一期自己的长度：日报恒 24 小时、周报恒 7 天，月报是**整个自然月**，28 到 31 天不等。
 * 取自己的长度会让长的那一期活过下一期的合上时刻——8 月（31 天）在 10 月 1 日仍写着「本月看点」就是这么来的，
 * 而那时读者的"本月"是 10 月。所以按**最短可能的那一期**给：日 1 天、周 7 天、月 28 天。
 * 取短只会让期次提前退回「本期」（2 月那期在 3 月 29—31 日会说「本期」而不是「本月」），
 * 那是安全方向；取长则是当着读者说假话。
 */
const GRACE_DAYS: Record<ReportKind, number> = { daily: 1, weekly: 7, monthly: 28 };
/** 返回值是 lib/i18n/report.ts highlightsKicker 的键，字面量联合而不是 string。 */
export function periodWord(kind: ReportKind, windowStart: string, windowEnd: string, now: number): "本期" | "今日" | "本周" | "本月" {
  const open = Date.parse(windowStart);
  const close = Date.parse(windowEnd);
  if (!Number.isFinite(open) || !Number.isFinite(close) || close > now) return "本期";
  if (now - close >= Math.min(close - open, GRACE_DAYS[kind] * 86_400_000)) return "本期";
  return kind === "daily" ? "今日" : kind === "weekly" ? "本周" : "本月";
}
const keyOf = (c: ReportCitation) => c.itemId ?? c.title;
const anchorOf = (c: ReportCitation) => (c.itemId ? `r-${c.itemId}` : null);
const LINK = "tap-hit inline-flex min-h-7 items-center gap-0.5 font-medium transition-colors hover:text-accent";

function Masthead({ report, index, now }: { report: ReportDetail; index: ReportNavigationEntry[]; now: number }) {
  const locale = useLocale();
  const c = copy[locale];
  const issue = issueNumber(index, report.key);
  const mark = dateMark(report.kind, report.key, locale);
  // 一份窗口还没合上的期只是稿样：报头不写它什么时候出，只写它还没出。
  // 同一句话也不能对一份读者翻不开的期说「每天 08:00 出刊」——归档把那一天叫「未出刊」，
  // 这一格就不能给它的承诺背书（`readable` 与读取层那道门是同一个判据）。
  const due = isDue(report.kind, report.key, now);
  // The tiers below are keyed to the paper's own container (`@container` on `ReportPaper`), not the
  // window: 报眼 desktop sizing used to ask for 880px of container, which a 1024–1280px laptop never
  // reached and so showed the phone-size nameplate on a full-size page. It now asks for 760px, which the
  // container has from about a 1000px window up (see `ReportLayout` for the arithmetic).
  return (
    <header className="pt-5 lg:pt-0">
      <div className="flex items-center justify-between gap-4 text-caption text-ink-4">
        <span className="num">{dateLine(report.kind, report.key, locale)}</span>
        <span className="hidden tracking-[0.3em] @[640px]:inline">{c.motto[report.kind]}</span>
        <span>{due && report.readable ? c.edition[report.kind] : c.notOut}</span>
      </div>

      <div className="flex items-stretch justify-between gap-5 py-6 @[760px]:gap-10 @[760px]:py-8">
        <div className="flex min-w-0 flex-col justify-center">
          <h1 id="report-start">
            <span className="sr-only">
              {c.kindSubject[report.kind]} · {dateLine(report.kind, report.key, locale)}
            </span>
            <Nameplate which={report.kind} className="block h-[54px] w-auto max-w-full @[520px]:h-[74px] @[760px]:h-[98px] @[1040px]:h-[112px]" />
          </h1>
          <p className="mt-3 text-[11.5px] tracking-[0.36em] text-ink-4 @[760px]:mt-4 @[760px]:text-meta">{SITE.name.toUpperCase()}</p>
        </div>
        {/* 报眼: the box beside the nameplate, as a Chinese daily sets it: the issue and the date in the
            nameplate's dots, and on wider paper the issue calendar beside them. */}
        <div className="flex shrink-0 items-stretch well rounded-panel">
          <div className="flex w-[112px] flex-col items-center justify-center px-2 py-3 text-center @[760px]:w-[150px] @[760px]:py-4">
            {issue && <span className="text-label tracking-[0.2em] text-ink-4">{c.issueNo(issue)}</span>}
            <Halftone seed={`${report.kind}-${report.key}-date`} className="num mt-2 whitespace-nowrap text-[44px] font-black leading-[0.95] tracking-[-0.04em] text-ink @[760px]:text-[64px]">
              {mark.figure}
            </Halftone>
            <span className="mt-2 text-[11.5px] text-ink-2">{mark.top}</span>
            <span className="text-[11.5px] text-ink-4">{mark.bottom}</span>
          </div>
          <IssueDots kind={report.kind} reportKey={report.key} index={index} className="hidden w-[176px] border-l border-line px-4 py-4 @[760px]:block @[880px]:w-[196px]" />
        </div>
      </div>

      {/* 指标带写的是成刊那一刻的数（`report.metrics` / `readingMinutes`），不是此刻还能读几条。
          所以它跟着 `readable` 一起出现：翻不开的那一期，报眼说「本期未出刊」，这一带却报「5 件大事 ·
          约 4 分钟读完」——同一页两个答案，而且第二个是永远修不掉的旧数。 */}
      {report.readable && (
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-1.5 border-y border-line-strong py-3">
          {metricItems(report.metrics, locale).map((m) => (
            <span key={m.unit} className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="num text-[22px] font-bold leading-none tracking-[-0.02em] text-ink @[760px]:text-heading">{m.value}</span>
              <span className="text-caption text-ink-4">{m.unit}</span>
            </span>
          ))}
          {report.readingMinutes > 0 && <span className="ml-auto whitespace-nowrap text-caption text-ink-4">{c.minutesRead(report.readingMinutes)}</span>}
        </div>
      )}
    </header>
  );
}

/** Source face and name, and the site's 一手 mark when first-hand. */
function Source({ c, size = 16 }: { c: ReportCitation; size?: number }) {
  const w = copy[useLocale()];
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <SourceAvatar name={c.sourceName} iconUrl={c.sourceIconUrl} iconSrcSet={c.sourceIconSrcSet} size={size} />
      <span className="truncate">{shortSourceName(c.sourceName)}</span>
      {c.firstParty && <Badge tone="accent">{w.firstHand}</Badge>}
    </span>
  );
}

/**
 * The way on from a story: its original. Each story is one report (for an event, the one the edition
 * chose: first-hand first, then the best scored), so there is one place to go.
 */
function Original({ c, className = "" }: { c: ReportCitation; className?: string }) {
  const w = copy[useLocale()];
  // 引文的来源地址来自采集链，只有 http(s) 才配成为链接（lib/safe-url.ts）；不安全时按纯文本显示。
  const sourceHref = safeExternalHref(c.sourceUrl);
  if (!sourceHref) return c.sourceUrl ? (
    <span title={w.originalNotHttp} className={`${LINK} text-meta text-ink-4 ${className}`}>
      {w.original}
    </span>
  ) : null;
  return (
    <a href={sourceHref} target="_blank" rel="noopener noreferrer" aria-label={w.originalAria(shortSourceName(c.sourceName), c.title)} className={`${LINK} text-meta text-ink-3 ${className}`}>
      {w.original} <IconArrowUpRight size={12} />
    </a>
  );
}

/** Imported citations keep their published copy even when their item page is absent locally. */
function CitationTitle({ c, children, anchor, className = "transition-colors hover:text-accent" }: { c: ReportCitation; children: ReactNode; anchor?: string; className?: string }) {
  const locale = useLocale();
  const w = copy[locale];
  if (anchor) return <Link to={anchor} className={className}>{children}</Link>;
  // 目标选择（2026-10-31 二修）：有公开条目页 → 站内页；条目存在但读者页不可得
  // （hasPage=false：来源仅准摘要等）→ 原文，绝不送读者去 404；两者皆无 → 纯文本。
  // 原文那一格同样只认 http(s)（lib/safe-url.ts）：不安全的地址按纯文本，不写进 href。
  // 站内页带语言前缀：英文页点标题若落回 /items 会整页换成中文 chrome（2026-11-22 第 2 轮验收）。
  const sourceHref = safeExternalHref(c.sourceUrl);
  if (c.itemId && c.hasPage !== false) return <Link to={localeAppPath(`/items/${c.itemId}`, locale)} prefetch="intent" className={className}>{children}</Link>;
  if (sourceHref) return <a href={sourceHref} target="_blank" rel="noopener noreferrer" className={className} aria-label={w.originalPlainAria(c.title)}>{children}</a>;
  return <span className={className}>{children}</span>;
}

/** One story: source, headline, at most four lines of summary, and the original at the foot. */
function Story({ c, dated, className = "" }: { c: ReportCitation; dated: boolean; className?: string }) {
  const w = copy[useLocale()];
  return (
    <article id={anchorOf(c) ?? undefined} className={`flex min-w-0 scroll-mt-6 flex-col py-6 ${className}`}>
      <div className="flex items-center gap-2 text-caption text-ink-3">
        <Source c={c} />
        {dated && c.publishedAt && <span className="num ml-auto shrink-0 text-ink-4">{shortDay(c.publishedAt)}</span>}
      </div>
      {c.available ? (
        <>
          <h3 className="mt-3 text-[21px] font-display font-bold leading-[1.45] tracking-[-0.01em] text-ink [overflow-wrap:anywhere] [text-wrap:pretty] @[760px]:text-[26px] @[760px]:leading-[1.4]">
            <CitationTitle c={c}>{c.title}</CitationTitle>
          </h3>
          {c.summary && <p className="mt-2.5 line-clamp-4 text-[16px] leading-[1.8] text-ink-2 [overflow-wrap:anywhere] @[760px]:text-[17.5px] @[760px]:leading-[1.75] @[560px]:text-justify">{c.summary}</p>}
          <div className="mt-auto pt-3">
            <Original c={c} />
          </div>
        </>
      ) : (
        <p className="mt-3 text-body leading-relaxed text-ink-4">
          {/* 2026-10-31 站长要求：标题一律可点。条目存在（非 withdrawn）→ 站内条目页（公开的诊断级信息）；
              条目页不可用但有原文链接 → 原文；撤回的保持纯文本不复活。 */}
          <CitationTitle c={c}>
            <span className={c.unavailableReason === "withdrawn" ? "line-through" : undefined}>{c.title}</span>
          </CitationTitle>
          {c.unavailableReason === "source-restricted" ? w.unavailable.sourceRestricted : c.unavailableReason === "workflow-pending" ? w.unavailable.workflowPending : w.unavailable.other}
          {c.sourceUrl && <span className="ml-2 inline-block"><Original c={c} /></span>}
        </p>
      )}
    </article>
  );
}

/**
 * Rows of two once the page is wide enough: both cells as tall as the taller, a hairline between them
 * and one rule under the row across the whole page, even under a single cell.
 */
export function Rows<T>({ items, children }: { items: T[]; children: (item: T, cell: string) => ReactNode }) {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2));
  return (
    <div>
      {rows.map((row, r) => (
        <div key={r} className="grid border-b border-line @[760px]:grid-cols-2">
          {row.map((item, i) => children(item, i === 0 ? "@[760px]:pr-10 @[1040px]:pr-12" : "border-t border-line @[760px]:border-l @[760px]:border-t-0 @[760px]:pl-10 @[1040px]:pl-12"))}
        </div>
      ))}
    </div>
  );
}

interface Page {
  id: string;
  label: string;
  summary: string | null;
  items: ReportCitation[];
}

/** A daily without an editors' lead leads with its first highlight (else its first story). */
function leadStoryOf(report: ReportDetail): ReportCitation | null {
  if (report.lead || report.kind !== "daily") return null;
  return report.highlights[0] ?? report.sections.find((s) => s.items.length > 0)?.items[0] ?? null;
}

/**
 * Sections as pages. A story cited twice appears once, and
 * the story leading the front page is not repeated inside.
 */
function pagesOf(report: ReportDetail, leadStory: ReportCitation | null, locale: Locale): Page[] {
  const seen = new Set<string>(leadStory ? [keyOf(leadStory)] : []);
  return report.sections
    .map((s, i) => ({
      id: `s-${i + 1}`,
      label: sectionHeading(s.label, locale),
      summary: s.summary,
      items: s.items
        .filter((c) => {
          const k = keyOf(c);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        }),
    }))
    .filter((p) => p.items.length > 0);
}

/**
 * The lead's picture; landscape pictures are cropped to between 16:10 and 2:1. A picture that is not
 * the lead's own (a weekly or monthly's, from its first highlight) is captioned with its story.
 */
function LeadPicture({ cover, title, onError, priority = false, className = "", onOpen }: { cover: NonNullable<ReportDetail["cover"]>; title: string; onError: () => void; priority?: boolean; className?: string; onOpen: () => void }) {
  const w = copy[useLocale()];
  const ratio = cover.width && cover.height ? cover.width / cover.height : 16 / 9;
  const shown = ratio >= 1.25 ? Math.min(2, Math.max(1.6, ratio)) : Math.max(0.8, ratio);
  return (
    <figure className={className}>
      <div className="overflow-hidden well rounded-panel" style={{ aspectRatio: shown }}>
        <img src={cover.url} srcSet={cover.srcSet}
          sizes={priority ? "(min-width: 1700px) 780px, (min-width: 1580px) calc(100vw - 920px), (min-width: 1420px) calc(100vw - 880px), (min-width: 1024px) calc(100vw - 540px), (min-width: 640px) 608px, calc(100vw - 32px)" : "auto, (min-width: 1180px) 300px, (min-width: 640px) 608px, calc(100vw - 32px)"}
          width={cover.width ?? undefined} height={cover.height ?? undefined}
          alt={cover.caption ? "" : w.pictureAlt(title)} loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} decoding="async" onError={onError} onClick={onOpen}
          className="size-full cursor-zoom-in object-cover transition-opacity hover:opacity-95" />
      </div>
      {cover.caption && <figcaption className="mt-2.5 line-clamp-2 text-[12.5px] leading-[1.6] text-ink-4">{w.captionPre}{cover.caption}</figcaption>}
    </figure>
  );
}

/** The front page: the lead beside a column of the issue's highlights and the index of pages. */
function FrontPage({ report, pages, leadStory, count, now }: { report: ReportDetail; pages: Page[]; leadStory: ReportCitation | null; count: number; now: number }) {
  const locale = useLocale();
  const w = copy[locale];
  // 期刊图与 P1 文章图共用同一只查看器：点击放大、滚轮/双击缩放、键盘与拖动（2026-10-31 站长要求）。
  const [viewing, setViewing] = useState(false);
  // A picture that fails to load is dropped, and the lead is set as if it had none.
  const [broken, setBroken] = useState<string | null>(null);
  const cover = report.cover && report.cover.url !== broken ? report.cover : null;
  // A landscape picture opens the lead above its headline; a squarer one sits beside the paragraph.
  const wide = !cover?.width || !cover.height || cover.width / cover.height >= 1.25;
  const title = report.lead?.title ?? leadStory?.title ?? headline(report.kind, report.key, count, locale);
  // 导语自己报的条数要和这一版排出来的一样多；对不上时改写那句（leadCountLine）。
  const rawDek = report.lead?.leadParagraph ?? leadStory?.summary ?? report.overview;
  const dek = rawDek ? leadCountLine(rawDek, count) : rawDek;
  const highlights = report.highlights.filter((h) => !leadStory || keyOf(h) !== keyOf(leadStory)).slice(0, 3);
  const inPage = new Set(pages.flatMap((p) => p.items.map((c) => c.itemId)).filter(Boolean));
  const period = periodWord(report.kind, report.windowStart, report.windowEnd, now);
  const index = [...pages.map((p) => ({ id: p.id, label: p.label, n: w.itemsCount(p.items.length) })), ...(report.flashes.length > 0 ? [{ id: "s-flash", label: w.flashesKicker, n: w.flashesCount(report.flashes.length) }] : [])];

  return (
    <section aria-label={w.frontPageAria} className="grid @[880px]:grid-cols-[minmax(0,1fr)_300px] @[1040px]:grid-cols-[minmax(0,1fr)_340px]">
      <div id={leadStory ? (anchorOf(leadStory) ?? undefined) : undefined} className="min-w-0 scroll-mt-6 py-7 @[880px]:border-r @[880px]:border-line @[880px]:py-10 @[880px]:pr-10">
        <Kicker>{w.kickerLead(report.kind)}</Kicker>
        {cover && wide && <LeadPicture cover={cover} title={title} onError={() => setBroken(cover.url)} onOpen={() => setViewing(true)} priority className="mt-5" />}
        <h2 className="mt-4 text-display font-display font-black leading-[1.28] tracking-[-0.03em] text-ink [text-wrap:balance] @[520px]:text-display-lg @[1040px]:text-display-xl @[1040px]:leading-[1.22]">
          {leadStory ? <CitationTitle c={leadStory}>{title}</CitationTitle> : title}
        </h2>
        <div className={cover && !wide ? "mt-6 grid gap-6 @[640px]:grid-cols-[minmax(0,1fr)_minmax(0,38%)] @[880px]:mt-7" : ""}>
          {dek ? (
            <p className={`text-[16.5px] leading-[1.9] text-ink-2 @[880px]:text-[17.5px] ${cover && !wide ? "" : "mt-6 @[560px]:text-justify @[880px]:mt-7"}`}>{dek}</p>
          ) : (
            <p className="mt-5 text-[13.5px] leading-[1.8] text-ink-3 @[880px]:mt-6">{leadAbsentNote(report.kind, locale)}</p>
          )}
          {cover && !wide && <LeadPicture cover={cover} title={title} onError={() => setBroken(cover.url)} onOpen={() => setViewing(true)} />}
        </div>
        {leadStory && (
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-3">
            <Source c={leadStory} size={18} />
            <Original c={leadStory} />
          </div>
        )}
      </div>

      <aside className="min-w-0 border-t border-line py-7 @[880px]:border-t-0 @[880px]:py-10 @[880px]:pl-8">
        {highlights.length > 0 && (
          <>
            <Kicker>{w.highlightsKicker[period]}</Kicker>
            <ol className="mt-2">
              {highlights.map((h, i) => {
                const anchor = anchorOf(h);
                const inPageAnchor = anchor && inPage.has(h.itemId) ? `#${anchor}` : undefined;
                return (
                  <li key={keyOf(h)}>
                    <CitationTitle c={h} anchor={inPageAnchor} className="group flex gap-3.5 border-b border-line py-4">
                      <span className="num w-6 shrink-0 text-[26px] font-black leading-[0.95] tracking-[-0.03em] text-accent">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="block text-lead font-display font-bold leading-[1.55] text-ink transition-colors group-hover:text-accent">{h.title}</span>
                        <span className="mt-1.5 block truncate text-caption text-ink-4">{shortSourceName(h.sourceName)}</span>
                      </span>
                    </CitationTitle>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        {index.length > 0 && (
          <nav aria-label={w.pagesKicker} className={highlights.length > 0 ? "mt-8" : ""}>
            <Kicker>{w.pagesKicker}</Kicker>
            <ol className="mt-3">
              {index.map((p, i) => (
                <li key={p.id}>
                  <a href={`#${p.id}`} className="group flex items-baseline gap-2 py-1.5 text-[13.5px]">
                    <span className="num w-7 shrink-0 text-[14px] font-bold text-ink">{pad(i + 1)}</span>
                    <span className="min-w-0 flex-1 truncate text-ink-2 transition-colors group-hover:text-accent">{p.label}</span>
                    <span className="num shrink-0 text-[12px] text-ink-4">{p.n}</span>
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        )}
      </aside>
      {report.cover && <Lightbox fill images={[{ src: report.cover.url, alt: report.lead?.title ?? "" }]} index={viewing ? 0 : null} onIndex={() => {}} onClose={() => setViewing(false)} />}
    </section>
  );
}

/** A page of the report: its number in the accent beside its name. */
export function SectionPage({ id, no, label, children }: { id: string; no?: number; label: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-t`} tabIndex={-1} className="scroll-mt-6 pt-12 @[760px]:pt-16">
      <header className="flex items-baseline gap-3 border-b border-line-strong pb-3 @[760px]:gap-4">
        {no !== undefined && <span className="num text-[26px] font-black leading-none tracking-[-0.03em] text-accent @[760px]:text-[30px]">{pad(no)}</span>}
        <h2 id={`${id}-t`} className="min-w-0 text-heading font-display font-black leading-[1.25] tracking-[-0.02em] text-ink @[760px]:text-[28px]">
          {label}
        </h2>
      </header>
      {children}
    </section>
  );
}

/** Two columns with a hairline between them, once the page is wide enough (快讯). */
const COLUMNS = "@[760px]:columns-2 @[760px]:gap-x-12 @[760px]:[column-rule:1px_solid_var(--line)]";

function Neighbours({ report, index }: { report: ReportDetail; index: ReportNavigationEntry[] }) {
  const locale = useLocale();
  const w = copy[locale];
  const titleOf = (key: string) => index.find((e) => e.key === key)?.title ?? w.titleFallback(report.kind, key);
  const cell = "group flex min-w-0 flex-col py-6";
  const title = "mt-2.5 line-clamp-2 text-[16px] font-display font-bold leading-[1.5] text-ink transition-colors group-hover:text-accent @[760px]:text-[18px]";
  return (
    <nav aria-label={w.neighboursAria(report.kind)} className="mt-16 grid grid-cols-2 border-y border-line-strong">
      {report.prev ? (
        <Link to={reportPath(report.kind, report.prev, locale)} className={`${cell} pr-5 @[760px]:pr-10`}>
          <span className="inline-flex items-center gap-1 text-caption text-ink-4">
            <IconArrowLeft size={13} /> {neighbourLabel(report.kind, report.key, report.prev, "prev", locale)}
          </span>
          <span className={title}>{titleOf(report.prev)}</span>
        </Link>
      ) : (
        <span />
      )}
      {report.next ? (
        <Link to={reportPath(report.kind, report.next, locale)} className={`${cell} items-end border-l border-line pl-5 text-right @[760px]:pl-10`}>
          <span className="inline-flex items-center gap-1 text-caption text-ink-4">
            {neighbourLabel(report.kind, report.key, report.next, "next", locale)} <IconArrowRight size={13} />
          </span>
          <span className={title}>{titleOf(report.next)}</span>
        </Link>
      ) : (
        <span className="border-l border-line" />
      )}
    </nav>
  );
}

function History({ report, index }: { report: ReportDetail; index: ReportNavigationEntry[] }) {
  // 这一格只对周报与月报渲染（`hasHistory`）：日报有 `/daily/archive` 那一整页可去，而周报月报**没有归档页**，
  // 手机上的「更早」就是从这一格往下走（`ReportPhoneNav` 把它们指向 `#report-history`）。
  // 补刊会补出约 40 期周报：原先截到 12 期，等于把后面 25 期对读者藏起来，所以这里不截断。
  const locale = useLocale();
  const w = copy[locale];
  const others = index.filter((e) => e.key !== report.key);
  if (others.length === 0) return null;
  return (
    <section id="report-history" className="scroll-mt-6 pt-12">
      <Kicker>{w.historyKicker(report.kind)}</Kicker>
      <ul className="mt-3">
        {others.map((e) => (
          <li key={e.key}>
            <Link to={reportPath(report.kind, e.key, locale)} className="group flex items-baseline gap-4 border-b border-line py-3">
              <span className="num w-[76px] shrink-0 text-[12.5px] text-ink-4">{e.key}</span>
              <span className="min-w-0 flex-1 truncate text-[14px] text-ink-2 transition-colors group-hover:text-accent">{e.title ?? w.historyFallback(report.kind, e.key)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReportPaper({ report, index, now }: { report: ReportDetail; index: ReportNavigationEntry[]; now: number }) {
  const locale = useLocale();
  const c = copy[locale];
  const daily = report.kind === "daily";
  const leadStory = leadStoryOf(report);
  const pages = pagesOf(report, leadStory, locale);
  const count = pages.reduce((sum, p) => sum + p.items.length, 0) + (leadStory ? 1 : 0);
  // `History` renders only when the index holds an issue other than this one; the colophon's link points
  // at its anchor, so it has to appear on the same condition. It used to appear always, and on the first
  // weekly or monthly of a series (#report-history matched nothing) it sat there as a dead in-page link.
  const hasHistory = !daily && index.some((e) => e.key !== report.key);
  const exportBase = `/api/site/reports/${report.kind}/${report.key}/export`;
  return (
    <article data-paper="" className="@container">
      {report.readable && (
        <div data-print="hide" className="flex flex-wrap items-center justify-end gap-1.5 pt-2 text-caption text-ink-4">
          <span>{c.exportLead}</span>
          <a className="font-medium text-accent underline-offset-2 hover:underline" href={publicPath(`${exportBase}/pdf?lang=${locale}`)} download>{c.exportPdf}</a>
          <span aria-hidden="true">·</span>
          <a className="font-medium text-accent underline-offset-2 hover:underline" href={publicPath(`${exportBase}/docx?lang=${locale}`)} download>{c.exportWord}</a>
        </div>
      )}
      <Masthead report={report} index={index} now={now} />
      {/* 一条判据：读者能不能真的翻开这一期。以前这里数的是 `count`，而 `count` 不看条目还在不在——
          引注全部下架的那一期于是同一页上既写着报眼的「本期未出刊」，又印着一版导语、
          「N 件大事」和按已下架标题算出来的「约 N 分钟读完」。读取层、归档、MCP 说的是 `readable`，页面也说它。 */}
      {!report.readable ? (
        <p className="py-16 text-center text-body text-ink-4">
          {report.sections.some((s) => s.items.length > 0) || report.flashes.length > 0
            ? c.emptyWithdrawn
            : c.emptyNoContent}
        </p>
      ) : (
        <FrontPage report={report} pages={pages} leadStory={leadStory} count={count} now={now} />
      )}

      {report.readable && pages.map((p, i) => (
        <SectionPage key={p.id} id={p.id} no={i + 1} label={p.label}>
          {p.summary && (
            <p className="border-b border-line py-5 text-[15.5px] leading-[1.9] text-ink-2 @[560px]:text-justify">
              <span className="mr-2 font-semibold text-accent">{c.sectionBrief}</span>
              {p.summary}
            </p>
          )}
          <Rows items={p.items}>{(c, cell) => <Story key={`${p.id}-${keyOf(c)}`} c={c} dated={!daily} className={cell} />}</Rows>
        </SectionPage>
      ))}

      {report.readable && report.flashes.length > 0 && (
        <SectionPage id="s-flash" no={pages.length + 1} label={c.flashesKicker}>
          <ul className={`${COLUMNS} @[1040px]:columns-3`}>
            {report.flashes.map((f, i) => (
              <li key={`${keyOf(f)}-${i}`} className="flex break-inside-avoid gap-2.5 border-b border-line py-3 text-[14.5px] leading-[1.65]">
                <span className="mt-[9px] size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span className="min-w-0">
                  <CitationTitle c={f} className="text-ink transition-colors hover:text-accent">{f.title}</CitationTitle>
                  <span className="ml-2 text-[12px] text-ink-4">{shortSourceName(f.sourceName)}</span>
                </span>
              </li>
            ))}
          </ul>
        </SectionPage>
      )}

      <Neighbours report={report} index={index} />
      {hasHistory && <History report={report} index={index} />}
      <footer className="py-10 text-center">
        <div className="text-ui font-semibold tracking-[0.6em] text-ink-4">{report.readable ? c.endMark : c.endNotOut}</div>
        <p className="mt-3 text-caption text-ink-4">
          {c.colophon(report.kind)}
          {report.readable ? c.colophonReadable : ""}
          {daily || hasHistory ? (
            <>
              {" · "}
              <Link to={daily ? localeAppPath("/daily/archive", locale) : "#report-history"} className="inline-flex min-h-6 items-center font-medium text-ink-3 transition-colors hover:text-accent">
                {daily ? c.boundLink : c.pastIssues}
              </Link>
            </>
          ) : report.readable ? (
            // 这一期还没有往期：不写一个点了不会动的锚点。
            <>
              {" · "}
              <span className="text-ink-4">{c.firstIssue(report.kind)}</span>
            </>
          ) : null}
        </p>
      </footer>
    </article>
  );
}
