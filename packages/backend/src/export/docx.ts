// DOCX renderer for item articles and report editions. Native OOXML through the `docx` package:
// A4 pages, real heading/body spacing, grey callout tables with a teal rule, external hyperlinks,
// embedded images and a QR code, and running headers/footers with PAGE / NUMPAGES fields.
// Fonts are referenced by their common Chinese names (宋体 / 微软雅黑) so Word/WPS opens the file
// with the expected faces on any normal desktop; Word substitutes on macOS automatically.
import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, Footer, Header, ImageRun, LineRuleType, Packer,
  PageNumber, Paragraph, ShadingType, TabStopType, Table, TableCell, TableLayoutType, TableRow, TextRun,
  UnderlineType, VerticalAlign, WidthType,
} from "docx";
import { itemUrl } from "../publication/links.ts";
import { fmtDateTime, fmtGeneratedAt, reportDateParts } from "./dates.ts";
import { throwIfAborted } from "./errors.ts";
import { loadExportImages, qrPng } from "./images.ts";
import { labelsFor, type ExportLabels, type MetricParts } from "./labels.ts";
import type { ExportBlock, ExportRun, ItemExportData, ReportExportData } from "./types.ts";

export interface RenderDocxOptions { signal?: AbortSignal; now?: Date }

const C = {
  ink: "202A30", ink2: "303C42", ink3: "59656B", ink4: "616D72", line: "DFE4E1", lineSoft: "E9EDE9",
  accent: "176B75", accentInk: "145F68", panel: "F5F6F3", warnFill: "FAF5EA", warnBorder: "B8873A", warnInk: "6B5122",
} as const;

type FontSpec = { ascii: string; hAnsi: string; eastAsia: string; cs: string };
const F = {
  serif: { ascii: "Georgia", hAnsi: "Georgia", eastAsia: "宋体", cs: "Georgia" },
  sans: { ascii: "Segoe UI", hAnsi: "Segoe UI", eastAsia: "微软雅黑", cs: "Segoe UI" },
} satisfies Record<string, FontSpec>;

const CONTENT_W = 9638; // A4 (11906) minus 2cm left/right margins
const PAGE_W = 11906, PAGE_H = 16838;

function R(text: string, o: { font?: FontSpec; size?: number; bold?: boolean; italics?: boolean; color?: string; cs?: number; underline?: boolean } = {}): TextRun {
  return new TextRun({
    text, font: o.font ?? F.serif, size: o.size ?? 21, bold: o.bold, italics: o.italics,
    color: o.color ?? C.ink, characterSpacing: o.cs,
    underline: o.underline ? { type: UnderlineType.SINGLE, color: o.color ?? C.accent } : undefined,
  });
}
function Href(text: string, url: string, o: { font?: FontSpec; size?: number; bold?: boolean; underline?: boolean } = {}): ExternalHyperlink {
  return new ExternalHyperlink({
    link: url,
    children: [new TextRun({
      text, font: o.font ?? F.sans, size: o.size ?? 16, color: C.accent, bold: o.bold,
      underline: o.underline === false ? undefined : { type: UnderlineType.SINGLE, color: C.accent },
    })],
  });
}
const border = (color: string = C.line, size = 4, space = 4) => ({ style: BorderStyle.SINGLE, size, color, space });
const NONE = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };

interface ParaOpts {
  after?: number; before?: number; line?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType];
  indent?: { firstLine?: number; left?: number; right?: number; hanging?: number };
  keepNext?: boolean; keepLines?: boolean; border?: Record<string, unknown>;
  shading?: { type: (typeof ShadingType)[keyof typeof ShadingType]; color: string; fill: string };
  tabStops?: Array<{ type: (typeof TabStopType)[keyof typeof TabStopType]; position: number }>;
  spacingAuto?: boolean;
}
function P(children: unknown, o: ParaOpts = {}): Paragraph {
  const kids: unknown[] = Array.isArray(children) ? children : (typeof children === "string" ? (children ? [new TextRun(children)] : []) : [children]);
  return new Paragraph({
    children: kids as never,
    alignment: o.align,
    spacing: { before: o.before ?? 0, after: o.after ?? 0, line: o.line ?? 340, lineRule: LineRuleType.AUTO },
    indent: o.indent,
    keepNext: o.keepNext,
    keepLines: o.keepLines,
    tabStops: o.tabStops,
    border: o.border as never,
    shading: o.shading as never,
    widowControl: true,
  });
}

function headerBlock(L: ExportLabels, rightText: string): Header {
  return new Header({
    children: [P([
      R(L.brandHeader, { font: F.sans, size: 15, bold: true, color: C.ink4, cs: 10 }),
      R("\t" + rightText, { font: F.sans, size: 15, color: C.ink4 }),
    ], { border: { bottom: border(C.line, 4, 4) }, line: 240, tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_W }] })],
  });
}
function footerBlock(L: ExportLabels, leftText: string): Footer {
  const fp = L.footerPage;
  return new Footer({
    children: [P([
      new TextRun({ text: leftText, font: F.sans, size: 14, color: C.ink4 }),
      new ExternalHyperlink({ link: "https://" + "xxc2007.me/geohot", children: [R("  xxc2007.me/geohot", { font: F.sans, size: 14, color: C.accent })] }),
      R("\t" + fp.prefix, { font: F.sans, size: 14, color: C.ink4, bold: true }),
      new TextRun({ children: [PageNumber.CURRENT], font: F.sans, size: 14, color: C.ink4, bold: true }),
      R(fp.middle, { font: F.sans, size: 14, color: C.ink4 }),
      new TextRun({ children: [PageNumber.TOTAL_PAGES], font: F.sans, size: 14, color: C.ink4 }),
      R(fp.suffix, { font: F.sans, size: 14, color: C.ink4 }),
    ], { border: { top: border(C.line, 4, 4) }, line: 240, tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_W }] })],
  });
}

function panelTable(children: Paragraph[], o: { bar?: string; fill?: string } = {}): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: { top: NONE, bottom: NONE, left: { style: BorderStyle.SINGLE, size: 18, color: o.bar ?? C.accent, space: 0 }, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
    rows: [new TableRow({
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, color: "auto", fill: o.fill ?? C.panel },
        margins: { top: 150, bottom: 150, left: 240, right: 200 },
        children,
      })],
    })],
  });
}
function noticeTable(L: ExportLabels, text: string, tone: "warn" | "info"): Table {
  const color = tone === "warn" ? C.warnInk : C.accent;
  return panelTable([
    P([R(L.noteLabel + "  ", { font: F.sans, size: 18, bold: true, color }), R(text, { size: 19, color: C.ink2 })], { line: 320 }),
  ], { bar: tone === "warn" ? C.warnBorder : C.accent, fill: tone === "warn" ? C.warnFill : C.panel });
}
function spacer(after = 100): Paragraph { return P("", { after, line: 200 }); }

function runsToDocx(runs: ExportRun[], size = 21): Array<TextRun | ExternalHyperlink> {
  return runs.map((r) => {
    const font = r.bold ? F.serif : F.serif;
    if (r.link) return new ExternalHyperlink({ link: r.link, children: [new TextRun({ text: r.text, font, size, bold: r.bold || undefined, italics: r.italic || undefined, color: C.accent })] });
    return new TextRun({ text: r.text, font, size, bold: r.bold || undefined, italics: r.italic || undefined, color: C.ink });
  });
}

/* ------------------------------- ITEM ------------------------------- */
export async function renderItemDocx(data: ItemExportData, opts: RenderDocxOptions = {}): Promise<Buffer> {
  const L = labelsFor(data.lang);
  const images = await loadExportImages(data, { signal: opts.signal });
  throwIfAborted(opts.signal);
  const now = opts.now ?? new Date();
  const generatedAt = fmtGeneratedAt(now, data.lang);
  const category = L.category(data.category);
  const children: Array<Paragraph | Table> = [];

  children.push(P(R([category, ...data.tags.slice(0, 2)].filter(Boolean).join("  ·  "), { font: F.sans, size: 16, bold: true, color: C.accent, cs: 16 }), { after: 160, line: 280 }));
  children.push(P(R(data.title, { font: F.serif, size: 46, bold: true }), { after: 120, line: 560, keepNext: true }));
  if (data.originalTitle) {
    children.push(P([R(L.originalTitle + "  ", { size: 19, color: C.ink3 }), R(data.originalTitle, { size: 19, color: C.ink3 })], { after: 200, line: 300 }));
  }

  // meta bar: 2-col table with top/bottom hairlines
  const leftMeta = P([
    R(data.sourceName, { font: F.sans, size: 18, bold: true, color: C.ink2 }),
    R("   ·   " + fmtDateTime(data.publishedAt ?? now.toISOString(), data.lang) + L.beijingSuffix, { font: F.sans, size: 16, color: C.ink3 }),
  ], { line: 260 });
  const rightParts: Array<TextRun> = [];
  if (data.selected) rightParts.push(R(" " + L.selectedBadge + " ", { font: F.sans, size: 14, bold: true, color: C.accentInk }));
  if (data.score !== null) rightParts.push(R(L.aiScore + " ", { font: F.sans, size: 15, color: C.ink4 }), R(String(data.score), { size: 23, bold: true }));
  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
    borders: { top: border(C.line, 4, 6), bottom: border(C.line, 4, 6), left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
    rows: [new TableRow({ children: [
      new TableCell({ width: { size: 72, type: WidthType.PERCENTAGE }, margins: { top: 90, bottom: 90, left: 0, right: 0 }, children: [leftMeta] }),
      new TableCell({ width: { size: 28, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.CENTER, margins: { top: 90, bottom: 90, left: 0, right: 0 }, children: [P(rightParts.length ? rightParts : [R("")], { align: AlignmentType.RIGHT, line: 260 })] }),
    ] })],
  }));
  children.push(spacer(80));

  if (data.lang === "en" && data.textLocale !== "en" && L.itemFallbackNotice) {
    children.push(noticeTable(L, L.itemFallbackNotice, "info"));
    children.push(spacer(100));
  }
  if (data.summary) {
    children.push(panelTable([
      P(R(L.aiDigest, { font: F.sans, size: 15, bold: true, color: C.accent, cs: 16 }), { after: 80, line: 240 }),
      P(R(data.summary, { size: 21, color: C.ink2 }), { line: 360 }),
    ]));
    children.push(spacer(100));
  }
  if (data.reason) {
    children.push(P(R(L.whyMatters, { font: F.sans, size: 15, bold: true, color: C.ink4, cs: 16 }), { after: 60, line: 240, keepNext: true }));
    children.push(P(R(data.reason, { size: 20, color: C.ink2 }), { after: 200, line: 340 }));
  }
  children.push(P("", { border: { bottom: border(C.line, 4, 4) }, after: 160, line: 240 }));

  if (data.summaryOnly) {
    children.push(noticeTable(L, L.summaryOnlyNotice, "warn"));
    children.push(spacer(120));
  } else {
    children.push(P(R(L.bodyLabel, { font: F.sans, size: 15, bold: true, color: C.ink4, cs: 30 }), { after: 160, line: 240, keepNext: true }));
    if (data.truncated) {
      children.push(noticeTable(L, L.truncatedNotice(data.shownChars ?? 0, data.totalChars ?? 0), "warn"));
      children.push(spacer(100));
    }
    const blocks: ExportBlock[] = data.blocks;
    for (const blk of blocks) {
      throwIfAborted(opts.signal);
      if (blk.kind === "heading") {
        children.push(P(R(blk.text, { font: F.serif, size: blk.level <= 2 ? 28 : 24, bold: true }), { before: blk.level <= 2 ? 220 : 140, after: 100, line: 360, keepNext: true, keepLines: true }));
      } else if (blk.kind === "paragraph") {
        children.push(P(runsToDocx(blk.runs, 21), { after: 130, line: 360, indent: { firstLine: 420 }, align: AlignmentType.JUSTIFIED }));
      } else if (blk.kind === "listItem") {
        const marker = blk.ordered ? blk.index + ".  " : "·  ";
        children.push(P([R(marker, { font: F.sans, bold: true, color: C.accent, size: 21 }), ...runsToDocx(blk.runs, 20.5)], { after: 70, line: 340, indent: { left: 340, hanging: 220 }, align: AlignmentType.JUSTIFIED }));
      } else if (blk.kind === "quote") {
        children.push(P(R(blk.text, { size: 20, color: C.ink2 }), { after: 160, line: 340, indent: { left: 300, right: 200 }, border: { left: border(C.accent, 18, 10) }, shading: { type: ShadingType.CLEAR, color: "auto", fill: C.panel } }));
      } else if (blk.kind === "divider") {
        children.push(P("", { border: { bottom: border(C.line, 4, 4) }, after: 160, line: 240 }));
      } else if (blk.kind === "code") {
        children.push(P(R(blk.text, { font: { ascii: "Consolas", hAnsi: "Consolas", eastAsia: "微软雅黑", cs: "Consolas" }, size: 17, color: C.ink2 }), { after: 160, line: 300, shading: { type: ShadingType.CLEAR, color: "auto", fill: C.panel } }));
      } else if (blk.kind === "image") {
        const img = images.get(blk.url);
        if (!img) continue;
        const w = 420, h = Math.round(420 * img.height / img.width);
        children.push(P(new ImageRun({ data: img.data, transformation: { width: w, height: h }, type: "jpg", altText: { name: "Image", description: blk.caption ?? blk.alt ?? "image", title: "Image" } }), { align: AlignmentType.CENTER, before: 120, after: blk.caption ? 60 : 180, line: 240, keepNext: !!blk.caption }));
        if (blk.caption) children.push(P(R(blk.caption, { font: F.sans, size: 17, color: C.ink3 }), { align: AlignmentType.CENTER, after: 200, line: 280 }));
      }
    }
  }

  // End mark + colophon
  children.push(P(R(L.endMark, { font: F.sans, size: 15, color: C.ink4, cs: 20 }), { align: AlignmentType.CENTER, before: 260, after: 160, line: 260 }));
  const qr = await qrPng(data.pageUrl, 240);
  const colLeft: Paragraph[] = [
    P(R(L.sourceOriginalLabel, { font: F.sans, size: 14, bold: true, color: C.ink4, cs: 14 }), { after: 90, line: 240 }),
    P([R(L.sourceLabel + "   ", { font: F.sans, size: 16, color: C.ink3 }), R(data.sourceName, { font: F.sans, size: 17, color: C.ink2 })], { after: 60, line: 280 }),
  ];
  if (data.originalUrl) colLeft.push(P([R(L.originalLabel + "   ", { font: F.sans, size: 16, color: C.ink3 }), Href(data.originalUrl, data.originalUrl, { size: 16, underline: false })], { after: 60, line: 280 }));
  colLeft.push(P([R(L.siteReadLabel + "   ", { font: F.sans, size: 16, color: C.ink3 }), Href(data.pageUrl, data.pageUrl, { size: 16, underline: false })], { line: 280 }));
  colLeft.push(P("", { border: { bottom: border(C.line, 4, 4) }, before: 80, after: 100, line: 240 }));
  colLeft.push(P(R(L.colophonItemNote(generatedAt), { font: F.sans, size: 14, color: C.ink4 }), { line: 260 }));
  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
    borders: { top: NONE, bottom: NONE, left: { style: BorderStyle.SINGLE, size: 18, color: C.accent, space: 0 }, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
    rows: [new TableRow({ children: [
      new TableCell({ width: { size: 84, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, color: "auto", fill: C.panel }, margins: { top: 150, bottom: 150, left: 240, right: 180 }, children: colLeft }),
      new TableCell({ width: { size: 16, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, color: "auto", fill: C.panel }, margins: { top: 150, bottom: 150, left: 60, right: 140 }, children: [
        P(new ImageRun({ data: qr, transformation: { width: 62, height: 62 }, type: "png", altText: { name: "QR", description: L.qrArticleCaption, title: "QR" } }), { align: AlignmentType.CENTER, after: 30, line: 240 }),
        P(R(L.qrArticleCaption, { font: F.sans, size: 12, color: C.ink4 }), { align: AlignmentType.CENTER, line: 200 }),
      ] }),
    ] })],
  }));

  const doc = new Document({
    creator: "GEOHOT 地理热点", title: data.title + " · GEOHOT", description: data.summary ?? "", subject: "GEOHOT export",
    styles: { default: { document: { run: { font: F.serif, size: 21, color: C.ink }, paragraph: { spacing: { line: 340, lineRule: LineRuleType.AUTO } } } } },
    sections: [{
      properties: { page: { size: { width: PAGE_W, height: PAGE_H }, margin: { top: 1304, bottom: 1247, left: 1134, right: 1134, header: 600, footer: 600 } } },
      headers: { default: headerBlock(L, L.itemHeaderRight(category)) },
      footers: { default: footerBlock(L, L.footerLeft) },
      children,
    }],
  });
  return Packer.toBuffer(doc);
}

/* ------------------------------- REPORT ------------------------------- */
export async function renderReportDocx(data: ReportExportData, opts: RenderDocxOptions = {}): Promise<Buffer> {
  throwIfAborted(opts.signal);
  const L = labelsFor(data.lang);
  const generatedAt = fmtGeneratedAt(opts.now ?? new Date(), data.lang);
  const date = reportDateParts(data.kind, data.key, data.windowStart, data.windowEnd, data.lang);
  const children: Array<Paragraph | Table> = [];

  // Masthead
  const nameSize = data.lang === "zh" ? 72 : 56;
  const nameplate: Paragraph[] = [
    P(R(L.kindName(data.kind), { font: F.serif, size: nameSize, bold: true }), { after: 40, line: 700 }),
    P(R(L.mastheadSub, { font: F.sans, size: 15, bold: true, color: C.ink4, cs: 24 }), { line: 260 }),
  ];
  const issueBox: Paragraph[] = [];
  if (data.issueNo !== null) issueBox.push(P(R(L.issueNo(data.issueNo), { font: F.sans, size: 15, bold: true, color: C.ink4, cs: 14 }), { align: AlignmentType.CENTER, after: 40, line: 240 }));
  issueBox.push(P(R(date.big, { font: F.serif, size: 68, bold: true }), { align: AlignmentType.CENTER, after: 20, line: 660 }));
  issueBox.push(P(R(date.top, { font: F.sans, size: 14, color: C.ink3 }), { align: AlignmentType.CENTER, after: 0, line: 220 }));
  issueBox.push(P(R(date.bottom, { font: F.sans, size: 14, color: C.ink4 }), { align: AlignmentType.CENTER, line: 220 }));
  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
    borders: { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
    rows: [new TableRow({ children: [
      new TableCell({ width: { size: 72, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.CENTER, margins: { top: 0, bottom: 0, left: 0, right: 0 }, children: nameplate }),
      new TableCell({ width: { size: 28, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.CENTER, shading: { type: ShadingType.CLEAR, color: "auto", fill: C.panel }, margins: { top: 160, bottom: 160, left: 120, right: 120 }, children: issueBox }),
    ] })],
  }));
  children.push(P("", { border: { bottom: border(C.line, 8, 6) }, before: 160, after: 120, line: 240 }));

  // Metrics row
  const metrics = metricsParts(data, L);
  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
    borders: { top: NONE, bottom: border(C.line, 4, 4), left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: { style: BorderStyle.SINGLE, size: 4, color: C.line } },
    rows: [new TableRow({ children: metrics.map((m) => new TableCell({
      width: { size: Math.floor(100 / metrics.length), type: WidthType.PERCENTAGE },
      margins: { top: 100, bottom: 100, left: 120, right: 120 },
      children: [P([m.prefix ? R(m.prefix, { font: F.sans, size: 15, color: C.ink4 }) : null, R(m.value, { font: F.serif, size: 30, bold: true }), R("  " + m.suffix, { font: F.sans, size: 15, color: C.ink3 })].filter(Boolean) as TextRun[], { line: 320 })],
    })) })],
  }));
  children.push(spacer(120));

  if (data.lang === "en" && data.textLocale !== "en" && L.reportFallbackNotice) {
    children.push(noticeTable(L, L.reportFallbackNotice, "info"));
    children.push(spacer(120));
  }

  if (data.lead) {
    children.push(P(R(L.leadKicker, { font: F.sans, size: 16, bold: true, color: C.accent, cs: 18 }), { after: 110, line: 240, keepNext: true }));
    children.push(P(R(data.lead.title, { font: F.serif, size: 43, bold: true }), { after: 140, line: 560, keepNext: true }));
    if (data.lead.leadParagraph) children.push(P(R(data.lead.leadParagraph, { size: 21, color: C.ink2 }), { after: 120, line: 370, align: AlignmentType.JUSTIFIED }));
  }
  if (data.overview && data.overview !== data.lead?.leadParagraph) children.push(P(R(data.overview, { size: 20, color: C.ink2 }), { after: 160, line: 350 }));

  const sectionHead = (title: string, en: string) => {
    children.push(P([
      R("▍ ", { font: F.sans, size: 24, bold: true, color: C.accent }),
      R(title, { font: F.serif, size: 26, bold: true }),
      ...(en ? [R("  " + en, { font: F.sans, size: 13, color: C.ink4, cs: 20 })] : []),
    ], { before: 220, after: 40, line: 420, keepNext: true, keepLines: true }));
    children.push(P("", { border: { bottom: border(C.line, 4, 4) }, after: 140, line: 240 }));
  };

  const highlights = data.highlights.slice(0, 4);
  if (highlights.length) {
    sectionHead(L.highlightsKicker(data.kind), data.lang === "zh" ? L.highlightsEn : "");
    highlights.forEach((h, i) => {
      const num = String(i + 1).padStart(2, "0");
      const link = h.itemId ? itemUrl(h.itemId) : (h.sourceUrl ?? null);
      const titleRun = link
        ? new ExternalHyperlink({ link, children: [new TextRun({ text: h.title, font: F.serif, size: 22, bold: true, color: C.ink })] })
        : R(h.title, { size: 22, bold: true });
      children.push(P([R(num + "\t", { font: F.serif, size: 23, bold: true, color: C.accent }), titleRun], {
        after: 50, line: 320, indent: { left: 600, hanging: 600 }, tabStops: [{ type: TabStopType.LEFT, position: 600 }], keepNext: true, keepLines: true,
      }));
      const meta: Array<TextRun | ExternalHyperlink> = [R(h.sourceName ?? "", { font: F.sans, size: 15, color: C.ink4 })];
      if (h.sourceUrl) meta.push(R("  ·  ", { font: F.sans, size: 15, color: C.ink4 }), Href(L.originalLink, h.sourceUrl, { size: 14, bold: true }));
      children.push(P(meta, { after: 140, line: 260, indent: { left: 600 }, border: i < highlights.length - 1 ? { bottom: border(C.lineSoft, 4, 6) } : undefined }));
    });
  }

  for (const sec of data.sections) {
    sectionHead(sec.label || L.fallbackSection, data.lang === "zh" ? L.sectionEn : "");
    if (sec.summary) children.push(P(R(sec.summary, { size: 20, color: C.ink3 }), { after: 140, line: 330 }));
    sec.items.forEach((s, i) => {
      const link = s.itemId ? itemUrl(s.itemId) : (s.sourceUrl ?? null);
      const titleRun = link
        ? new ExternalHyperlink({ link, children: [new TextRun({ text: s.title, font: F.serif, size: 25, bold: true, color: C.ink })] })
        : R(s.title, { size: 25, bold: true });
      children.push(P([titleRun], { before: 60, after: 70, line: 340, keepNext: true, keepLines: true }));
      if (s.summary) children.push(P(R(s.summary, { size: 20, color: C.ink2 }), { after: 80, line: 350, align: AlignmentType.JUSTIFIED }));
      const meta: Array<TextRun | ExternalHyperlink> = [
        R(L.sourceLabel + "  ", { font: F.sans, size: 14, bold: true, color: C.ink4 }),
        R(s.sourceName || "—", { font: F.sans, size: 15, color: C.ink3 }),
      ];
      if (s.sourceUrl) meta.push(R("  ·  ", { font: F.sans, size: 14, color: C.ink4 }), Href(L.originalLink, s.sourceUrl, { size: 14, bold: true }));
      if (s.itemId) meta.push(R("  ·  ", { font: F.sans, size: 14, color: C.ink4 }), Href(L.siteReadLink, itemUrl(s.itemId), { size: 14, bold: true }));
      children.push(P(meta, { after: i < sec.items.length - 1 ? 200 : 160, line: 250, border: i < sec.items.length - 1 ? { bottom: border(C.lineSoft, 4, 8) } : undefined }));
    });
  }

  if (data.flashes.length) {
    sectionHead(L.flashesKicker, data.lang === "zh" ? L.flashesEn : "");
    for (const f of data.flashes) {
      const link = f.itemId ? itemUrl(f.itemId) : (f.sourceUrl ?? null);
      const titleRun = link
        ? new ExternalHyperlink({ link, children: [new TextRun({ text: f.title, font: F.serif, size: 19, color: C.ink })] })
        : R(f.title, { size: 19 });
      children.push(P([
        R("·  ", { font: F.sans, size: 19, bold: true, color: C.accent }),
        titleRun,
        ...(f.sourceName ? [R("  —  " + f.sourceName, { font: F.sans, size: 14.5, color: C.ink4 })] : []),
      ], { after: 70, line: 300, indent: { left: 240, hanging: 240 } }));
    }
    children.push(spacer(120));
  }

  // Colophon
  children.push(P("", { border: { bottom: border(C.line, 6, 4) }, before: 180, after: 140, line: 240 }));
  const qr = await qrPng(data.pageUrl, 240);
  const events = data.metrics.totalEvents ?? data.sections.reduce((n, s) => n + s.items.length, 0);
  const sources = data.metrics.sourcesCount ?? new Set([...data.sections.flatMap((s) => s.items), ...data.flashes].map((c) => c.sourceName)).size;
  const note = L.reportColophonNote({ events, flashes: data.flashes.length, sources, generatedAt }) + (data.omittedUnavailable > 0 ? " " + L.omittedUnavailable(data.omittedUnavailable) : "");
  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
    borders: { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
    rows: [new TableRow({ children: [
      new TableCell({ width: { size: 84, type: WidthType.PERCENTAGE }, margins: { top: 0, bottom: 0, left: 0, right: 160 }, children: [
        P(R(L.colophonLabel, { font: F.sans, size: 14, bold: true, color: C.ink4, cs: 14 }), { after: 80, line: 240 }),
        P(R(note, { font: F.sans, size: 14.5, color: C.ink3 }), { after: 80, line: 290 }),
        P([R(L.onlineLabel + "  ", { font: F.sans, size: 16, color: C.ink3 }), Href(data.pageUrl, data.pageUrl, { size: 16, underline: false })], { line: 280 }),
      ] }),
      new TableCell({ width: { size: 16, type: WidthType.PERCENTAGE }, margins: { top: 0, bottom: 0, left: 0, right: 0 }, children: [
        P(new ImageRun({ data: qr, transformation: { width: 62, height: 62 }, type: "png", altText: { name: "QR", description: L.qrIssueCaption, title: "QR" } }), { align: AlignmentType.CENTER, after: 20, line: 240 }),
        P(R(L.qrIssueCaption, { font: F.sans, size: 12, color: C.ink4 }), { align: AlignmentType.CENTER, line: 200 }),
      ] }),
    ] })],
  }));

  const doc = new Document({
    creator: "GEOHOT 地理热点", title: data.title + " · GEOHOT", description: data.lead?.title ?? "", subject: "GEOHOT export",
    styles: { default: { document: { run: { font: F.serif, size: 21, color: C.ink }, paragraph: { spacing: { line: 340, lineRule: LineRuleType.AUTO } } } } },
    sections: [{
      properties: { page: { size: { width: PAGE_W, height: PAGE_H }, margin: { top: 1304, bottom: 1247, left: 1134, right: 1134, header: 600, footer: 600 } } },
      headers: { default: headerBlock(L, L.reportHeaderRight(data.kind, data.issueNo, data.key)) },
      footers: { default: footerBlock(L, L.footerLeft) },
      children,
    }],
  });
  return Packer.toBuffer(doc);
}

function metricsParts(data: ReportExportData, L: ExportLabels): MetricParts[] {
  const sectionCount = data.sections.reduce((n, s) => n + s.items.length, 0);
  const events = data.metrics.totalEvents ?? sectionCount;
  const sources = data.metrics.sourcesCount ?? new Set([...data.sections.flatMap((s) => s.items), ...data.flashes].map((c) => c.sourceName)).size;
  const out = [L.metrics.events(events), L.metrics.sources(sources)];
  if (data.metrics.firstPartyEvents !== null) out.push(L.metrics.firstParty(data.metrics.firstPartyEvents));
  if (data.metrics.readingMinutes !== null) out.push(L.metrics.reading(data.metrics.readingMinutes));
  return out;
}
