// Build the canonical export snapshots from the same read layer the pages use. Nothing here invents
// content: summary-licence items carry only what their page shows, unavailable citations are left out.
import { sql } from "../db.ts";
import { beijingDate } from "@aihot/contracts/time";
import type { ReportCitation, ReportKind, SiteLang } from "@aihot/contracts/site";
import { loadItemDetail, siteItemDetail } from "../publication/detail.ts";
import { loadReport } from "../publication/reports.ts";
import { itemUrl, reportUrl } from "../publication/links.ts";
import { resolveImageSource } from "../publication/poster-content.ts";
import { parseArticleHtml } from "./content.ts";
import { labelsFor } from "./labels.ts";
import type { ExportBlock, ExportData, ExportFormat, ExportRun, ItemExportData, ReportCitationExport, ReportExportData, ReportSectionExport } from "./types.ts";

/** Strip characters that are illegal or misleading in a download filename and bound the length. */
export function sanitizeFilenamePart(raw: string, max = 42): string {
  return raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return /^https?:\/\//i.test(raw) ? raw : null;
}

function xMediaBlocks(item: ReturnType<typeof siteItemDetail>): ExportBlock[] {
  if (item.channel !== "x" || !item.x) return [];
  const out: ExportBlock[] = [];
  for (const m of (item.x.media ?? []).slice(0, 4)) {
    if (m.kind !== "image") continue;
    const url = resolveImageSource(m.fullUrl ?? m.url);
    if (url) out.push({ kind: "image", url, alt: m.alt ?? null, caption: null });
  }
  return out;
}

/**
 * Item snapshot, or null when the public page would not exist (withdrawn, unreleased, unpublished,
 * label-only wreck). Summary-licence pages and strict-English fallback pages are exported as what
 * the reader actually sees: headline + summary, with the notice added by the renderer.
 */
export async function buildItemExportData(id: string, lang: SiteLang, now = new Date()): Promise<ItemExportData | null> {
  const loaded = await loadItemDetail(id, { lang, now });
  if (loaded.kind !== "found") return null;
  const item = siteItemDetail(loaded.detail, false, lang);
  if (!item.title?.trim()) return null;
  const labels = labelsFor(lang);
  const html = item.body?.en ?? item.body?.zh ?? item.body?.original ?? null;
  const fullHtml = item.readingMode === "full" && html && html.trim();
  const blocks: ExportBlock[] = fullHtml ? parseArticleHtml(html) : [];
  if (item.readingMode === "full") blocks.push(...xMediaBlocks(item));
  const summaryOnly = item.readingMode !== "full" || blocks.length === 0;
  const published = item.publishedAt ?? item.timelineAt ?? item.discoveredAt;
  const date = beijingDate(published).slice(0, 10);
  const short = sanitizeFilenamePart(item.title) || id;
  const filenameBase = lang === "en"
    ? `GEOHOT-article-${short}-${date}`
    : `GEOHOT-条目-${short}-${date}`;
  return {
    type: "item",
    lang,
    id: item.id,
    revision: item.revision,
    title: item.title,
    originalTitle: item.originalTitle && item.originalTitle.trim() !== item.title.trim() ? item.originalTitle : null,
    summary: item.summary?.trim() || null,
    reason: item.reason?.trim() || null,
    score: typeof item.score === "number" ? item.score : null,
    selected: !!item.selected,
    category: item.category,
    tags: [...(item.tags ?? [])],
    sourceName: item.source?.name?.trim() || labels.siteName,
    sourceFirstParty: !!item.source?.firstParty,
    author: item.author?.trim() || null,
    publishedAt: published,
    readingMode: item.readingMode,
    bodyLanguage: item.bodyLanguage,
    textLocale: item.textLocale,
    markdownAvailable: item.markdownAvailable,
    blocks,
    summaryOnly,
    truncated: !!item.body?.truncated,
    shownChars: typeof item.body?.shownChars === "number" ? item.body.shownChars : null,
    totalChars: typeof item.body?.totalChars === "number" ? item.body.totalChars : null,
    originalUrl: safeHttpUrl(item.links?.original),
    pageUrl: itemUrl(item.id),
    filenameBase,
    asciiBase: `geohot-item-${item.id}`,
  };
}

function citationExport(c: ReportCitation): ReportCitationExport | null {
  if (!c.available) return null;
  const hasPage = c.hasPage !== false && !!c.itemId;
  return {
    itemId: hasPage ? c.itemId : null,
    title: c.title,
    summary: c.summary?.trim() || null,
    sourceName: c.sourceName,
    sourceUrl: safeHttpUrl(c.sourceUrl),
    publishedAt: c.publishedAt ?? null,
  };
}

/**
 * Report snapshot (daily/weekly/monthly), or null when the edition does not exist or is not readable
 * (the same gate the archive/page uses). Withdrawn citations are omitted rather than linked.
 */
export async function buildReportExportData(kind: ReportKind, key: string, lang: SiteLang): Promise<ReportExportData | null> {
  const report = await loadReport(kind, key, lang);
  if (!report || !report.readable) return null;
  const [issueRow] = await sql<{ issue_no: number | null }[]>`SELECT issue_no FROM reports WHERE kind = ${kind} AND key = ${key} LIMIT 1`;
  const issueNo = typeof issueRow?.issue_no === "number" ? issueRow.issue_no : null;
  let omitted = 0;
  const mapList = (list: ReportCitation[]): ReportCitationExport[] => {
    const out: ReportCitationExport[] = [];
    for (const c of list) {
      const e = citationExport(c);
      if (e) out.push(e); else omitted++;
    }
    return out;
  };
  // Highlights refer to the same citations as the sections; map them independently so a withdrawn
  // citation is dropped from both, and count it once per surface (only a hint in the colophon).
  const highlights = mapList(report.highlights ?? []);
  const sections: ReportSectionExport[] = (report.sections ?? []).map((s) => ({
    label: s.label || "",
    summary: s.summary?.trim() || null,
    items: mapList(s.items ?? []),
  }));
  const flashes = mapList(report.flashes ?? []);
  const labels = labelsFor(lang);
  const base = lang === "en"
    ? `GEOHOT-${labels.kindFile(kind)}-${key}${issueNo !== null ? `-issue-${issueNo}` : ""}`
    : `GEOHOT-${labels.kindFile(kind)}-${key}${issueNo !== null ? `-第${issueNo}期` : ""}`;
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const metrics = report.metrics ?? {};
  return {
    type: "report",
    lang,
    kind,
    key,
    issueNo,
    title: report.title,
    textLocale: report.textLocale,
    windowStart: report.windowStart,
    windowEnd: report.windowEnd,
    generatedAt: report.generatedAt,
    revision: report.revision,
    lead: report.lead && report.lead.title?.trim()
      ? { title: report.lead.title, leadParagraph: report.lead.leadParagraph ?? "" }
      : null,
    overview: report.overview?.trim() || null,
    highlights,
    sections,
    flashes,
    metrics: {
      totalEvents: num(metrics.totalEvents),
      sourcesCount: num(metrics.sourcesCount),
      firstPartyEvents: num(metrics.firstPartyEvents),
      readingMinutes: num(report.readingMinutes),
    },
    omittedUnavailable: omitted,
    pageUrl: reportUrl(kind, key),
    filenameBase: base,
    asciiBase: `geohot-${kind}-${key}`,
  };
}

/** Content-Disposition with an ASCII fallback and RFC 5987 UTF-8 filename (CR/LF impossible after sanitising). */
export function contentDisposition(data: ExportData, format: ExportFormat): string {
  const ext = format === "pdf" ? "pdf" : "docx";
  const utf8 = `${data.filenameBase}.${ext}`;
  const ascii = `${data.asciiBase}.${ext}`;
  const encoded = encodeURIComponent(utf8).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Fingerprint + data for a request; used by both the API and the exporter. */
export { exportFingerprint as fingerprintOf } from "./cache.ts";
export type { ExportData, ExportFormat, ExportBlock, ExportRun };
