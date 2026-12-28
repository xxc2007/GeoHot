// PDF renderer for item articles and report editions (daily / weekly / monthly). Layout follows the
// research spec §4: warm-paper editorial styling with the site's ink/teal tokens, Songti display
// type, real selectable text with embedded font subsets, clickable links, page x / total footers,
// QR to the online page, and a source/copyright colophon.
import { config } from "../config.ts";
import { itemUrl } from "../publication/links.ts";
import { fmtDateTime, fmtGeneratedAt, reportDateParts } from "./dates.ts";
import { throwIfAborted } from "./errors.ts";
import { loadExportImages, type LoadedImage } from "./images.ts";
import { labelsFor, type ExportLabels } from "./labels.ts";
import { PdfBook, C, PAGE, type ExportFontName, type RawRun } from "./pdf-kit.ts";
import type { ExportBlock, ExportRun, ItemExportData, ReportCitationExport, ReportExportData } from "./types.ts";

export interface RenderPdfOptions { signal?: AbortSignal; now?: Date }

const siteLink = config.siteUrl;

function toSerifRuns(runs: ExportRun[], size: number): RawRun[] {
  return runs.map((r) => ({
    text: r.text,
    font: (r.bold ? "serifB" : "serif") as ExportFontName,
    size,
    color: r.link ? C.accent : C.ink,
    link: r.link,
    underline: false,
  }));
}
function splitLink(url: string, style: Omit<RawRun, "text"> = {}): RawRun[] {
  const out: RawRun[] = [];
  for (let i = 0; i < url.length; i += 42) out.push({ ...style, text: url.slice(i, i + 42) });
  return out;
}

function notice(book: PdfBook, L: ExportLabels, text: string, tone: "warn" | "info" = "warn"): void {
  book.panel({ fill: tone === "warn" ? C.warnFill : C.panel, bar: tone === "warn" ? C.warnBar : C.accent, padX: 14, padY: 10, radius: 4 }, [
    { runs: [{ text: L.noteLabel + "　", font: "sansB", size: 9.2, color: tone === "warn" ? "#6B5122" : C.accent }, { text, font: "serif", size: 9.2, color: C.ink2 }], opts: { size: 9.2, lineHeight: 16.2, justify: false, spaceAfter: 0 } },
  ]);
  book.y += 10;
}

/* ------------------------------- ITEM ------------------------------- */
export async function renderItemPdf(data: ItemExportData, opts: RenderPdfOptions = {}): Promise<Buffer> {
  const L = labelsFor(data.lang);
  const images = await loadExportImages(data, { signal: opts.signal });
  throwIfAborted(opts.signal);
  const now = opts.now ?? new Date();
  const category = L.category(data.category);
  const book = new PdfBook({
    title: data.title + " · " + L.siteName + " " + L.footerSummaryTitle,
    subject: data.summary ?? "",
    keywords: [category, ...data.tags].filter(Boolean).join(","),
    marginTop: 68, marginBottom: 68, skipHeaderOnPage1: false,
  });
  const b = book;
  const d = b.doc;
  const chrome = b.headerFooter({ runningLeft: L.brandHeader, runningRight: L.itemHeaderRight(category), footerLeft: L.footerLeft, siteUrl: siteLink });

  // kicker
  b.label([category, ...data.tags.slice(0, 2)].filter(Boolean).join("  ·  "), { color: C.accent, size: 7.7, cs: 1.0, spaceAfter: 9 });
  // headline
  b.paragraph([{ text: data.title }], { font: "serifB", size: 23.5, lineHeight: 33.5, color: C.ink, firstIndent: 0, spaceAfter: 9, justify: false });
  if (data.originalTitle) {
    b.paragraph([{ text: L.originalTitle + "　" }, { text: data.originalTitle }], { font: "serif", size: 9.9, lineHeight: 16.4, color: C.ink3, firstIndent: 0, spaceAfter: 12, justify: false });
  }

  // meta bar with right-aligned badges that never overlap wrapped source text
  b.rule(C.line, 0.7); b.y += 9;
  {
    const y = b.y;
    let rightW = 0;
    const pillW = data.selected ? b.measure(L.selectedBadge, "sansB", 7.2) + 14 : 0;
    const scoreLabelW = data.score !== null ? b.measure(L.aiScore, "sans", 7.8) : 0;
    const scoreW = data.score !== null ? b.measure(String(data.score), "serifB", 11.5) : 0;
    if (pillW) rightW += pillW;
    if (scoreLabelW) rightW += scoreLabelW + 4 + scoreW + (pillW ? 10 : 0);
    let rx = b.x + b.width;
    if (data.score !== null) {
      d.font("serifB").fontSize(11.5).fillColor(C.ink).text(String(data.score), rx - scoreW, y - 2.0, { lineBreak: false, baseline: "top" });
      d.font("sans").fontSize(7.8).fillColor(C.ink4).text(L.aiScore, rx - scoreW - 4 - scoreLabelW, y + 0.6, { lineBreak: false, baseline: "top" });
      rx -= scoreW + 4 + scoreLabelW + (pillW ? 10 : 0);
    }
    if (data.selected) {
      d.save().roundedRect(rx - pillW, y - 1.8, pillW, 14.5, 7.25).fill(C.accentSoft).restore();
      d.font("sansB").fontSize(7.2).fillColor(C.accentInk).text(L.selectedBadge, rx - pillW + 7, y + 1.7, { lineBreak: false, baseline: "top" });
    }
    const leftW = b.width - rightW - 14;
    const leftRuns: RawRun[] = [
      { text: data.sourceName, font: "sansB", size: 8.8, color: C.ink2 },
      { text: "  ·  ", font: "sans", size: 8.2, color: C.ink4 },
      { text: fmtDateTime(data.publishedAt ?? new Date().toISOString(), data.lang) + L.beijingSuffix, font: "sans", size: 8.2, color: C.ink3 },
    ];
    const lines = b.wrap(leftRuns, { size: 8.6, lineHeight: 13.2, width: leftW });
    b.drawLines(lines, { size: 8.6, lineHeight: 13.2, width: leftW, justify: false });
    b.y = Math.max(y + lines.length * 13.2, y + 15) + 4;
  }
  b.rule(C.line, 0.7); b.y += 14;

  if (data.lang === "en" && data.textLocale !== "en" && L.itemFallbackNotice) notice(b, L, L.itemFallbackNotice, "info");

  if (data.summary) {
    b.panel({ fill: C.panel, bar: C.accent, padX: 16, padY: 13 }, [
      { runs: [{ text: L.aiDigest, font: "sansB", size: 7.6, color: C.accent }], opts: { size: 7.6, lineHeight: 12, spaceAfter: 4, justify: false } },
      { runs: [{ text: data.summary }], opts: { size: 10.5, lineHeight: 18.6, color: C.ink2 } },
    ]);
    b.y += 11;
  }
  if (data.reason) {
    b.label(L.whyMatters, { color: C.ink4, size: 7.4, cs: 1.2, spaceAfter: 5 });
    b.paragraph([{ text: data.reason }], { size: 10.1, lineHeight: 17.8, color: C.ink2, firstIndent: 0, spaceAfter: 12, justify: true });
  }

  if (data.summaryOnly) {
    b.rule(C.line, 0.7); b.y += 11;
    notice(b, L, L.summaryOnlyNotice, "warn");
  } else {
    b.rule(C.line, 0.7); b.y += 11;
    b.label(L.bodyLabel, { color: C.ink4, size: 7.4, cs: 2.2, spaceAfter: 12 });
    if (data.truncated) {
      const shown = data.shownChars ?? 0, total = data.totalChars ?? 0;
      notice(b, L, L.truncatedNotice(shown, total), "warn");
    }
    for (const blk of data.blocks) {
      throwIfAborted(opts.signal);
      renderItemBlock(b, blk, images, data.lang, L);
    }
  }

  b.y += 10;
  drawItemColophon(b, data, L, images, fmtGeneratedAt(now, data.lang));
  return b.finish(chrome);
}

function renderItemBlock(b: PdfBook, blk: ExportBlock, images: Map<string, LoadedImage>, lang: ItemExportData["lang"], L: ExportLabels): void {
  if (blk.kind === "heading") {
    const is2 = blk.level <= 2;
    const size = is2 ? 14.2 : 12.2, lh = is2 ? 22.5 : 20;
    if (b.y + (is2 ? 14 : 6) + lh + 2 * 19.4 > b.bottom()) b.newPage();
    if (is2) {
      b.doc.save().rect(b.x, b.y + 2, 15, 2.2).fill(C.accent).restore();
      b.y += 14;
    }
    b.paragraph([{ text: blk.text }], { font: "serifB", size, lineHeight: lh, color: C.ink, firstIndent: 0, spaceAfter: 6, spaceBefore: is2 ? 4 : 6, justify: false });
  } else if (blk.kind === "paragraph") {
    const size = 10.8;
    b.paragraph(toSerifRuns(blk.runs, size), { size, lineHeight: 19.4, color: C.ink, spaceAfter: 9.5, firstIndent: size * 2, justify: true });
  } else if (blk.kind === "listItem") {
    const marker = blk.ordered ? blk.index + ".  " : "·  ";
    const runs: RawRun[] = [{ text: marker, font: "sansB", color: C.accent }, ...toSerifRuns(blk.runs, 10.6)];
    b.paragraph(runs, { size: 10.6, lineHeight: 18.8, color: C.ink, indent: 17, firstIndent: -17, spaceAfter: 5, justify: true });
  } else if (blk.kind === "quote") {
    const lines = b.wrap([{ text: blk.text }], { size: 10.3, lineHeight: 18.2, firstIndent: 0, width: b.width - 34 });
    if (b.y + lines.length * 18.2 + 22 > b.bottom()) b.newPage();
    b.panel({ fill: C.panel, bar: C.accent, padX: 16, padY: 11, radius: 4 }, [{ runs: [{ text: blk.text }], opts: { size: 10.3, lineHeight: 18.2, color: C.ink2 } }]);
    b.y += 10;
  } else if (blk.kind === "divider") {
    b.y += 8; b.rule(C.lineSoft, 0.7); b.y += 10;
  } else if (blk.kind === "code") {
    b.panel({ fill: C.panel, bar: C.line, padX: 12, padY: 10, radius: 4 }, [{ runs: [{ text: blk.text, font: "sans", size: 8.6 }], opts: { size: 8.6, lineHeight: 14, color: C.ink2, justify: false } }]);
    b.y += 10;
  } else if (blk.kind === "image") {
    const img = images.get(blk.url);
    if (img) b.imageBlock(img, { maxW: b.width * 0.80, maxH: 292, caption: blk.caption ?? blk.alt, spaceBefore: 6, spaceAfter: 12 });
  }
}

function drawItemColophon(b: PdfBook, data: ItemExportData, L: ExportLabels, _images: Map<string, LoadedImage>, generatedAt: string): void {
  const d = b.doc;
  const qrSize = 64, padX = 16, padY = 14;
  const leftW = b.width - padX * 2 - qrSize - 18;
  const innerX = b.x + padX;
  const size = 8.5, lh = 14.2;
  interface Row { label: string; lines: ReturnType<PdfBook["wrap"]>; }
  const rows: Row[] = [];
  const addRow = (label: string, runs: RawRun[]) => rows.push({ label, lines: b.wrap(runs, { size, lineHeight: lh, font: "sans", width: leftW - 30 }) });
  addRow(L.sourceLabel, [{ text: data.sourceName, font: "sans", size: 8.5, color: C.ink2 }]);
  if (data.originalUrl) addRow(L.originalLabel, splitLink(data.originalUrl, { link: data.originalUrl, color: C.accent, font: "sans", size: 8.3 }));
  addRow(L.siteReadLabel, splitLink(data.pageUrl, { link: data.pageUrl, color: C.accent, font: "sans", size: 8.3 }));
  let rowsH = 0; for (const r of rows) rowsH += r.lines.length * lh + 4;
  const note = L.colophonItemNote(generatedAt);
  const noteLines = b.wrap([{ text: note }], { size: 7.3, lineHeight: 11.8, font: "sans", width: b.width - padX * 2 });
  const boxH = padY + 14 + Math.max(rowsH, qrSize + 15) + 12 + noteLines.length * 11.8 + padY - 4;
  if (b.y + 20 + boxH > b.bottom()) b.newPage();
  {
    const txt = L.endMark;
    d.font("sans").fontSize(7.6).fillColor(C.ink4);
    const w = d.widthOfString(txt);
    d.text(txt, b.x + (b.width - w) / 2, b.y, { lineBreak: false, baseline: "top" });
    b.y += 20;
  }
  const y0 = b.y;
  d.save().roundedRect(b.x, y0, b.width, boxH, 6).fill(C.panel);
  d.roundedRect(b.x, y0, b.width, boxH, 6).clip(); d.rect(b.x, y0, 2.6, boxH).fill(C.accent); d.restore();
  const qrX = b.x + b.width - padX - qrSize;
  b.qr(data.pageUrl, qrX, y0 + padY, qrSize);
  d.font("sans").fontSize(6.8).fillColor(C.ink4);
  { const cap = L.qrArticleCaption; const cw = d.widthOfString(cap); d.text(cap, qrX + (qrSize - cw) / 2, y0 + padY + qrSize + 4, { lineBreak: false, baseline: "top" }); }
  let y = y0 + padY;
  d.font("sansB").fontSize(7.2).fillColor(C.ink4).text(L.sourceOriginalLabel, innerX, y, { lineBreak: false, characterSpacing: 1.2, baseline: "top" });
  y += 15;
  const oldX = b.x, oldW = b.width;
  for (const r of rows) {
    d.font("sansB").fontSize(7.4).fillColor(C.ink3).text(r.label, innerX, y + 2.3, { lineBreak: false, baseline: "top" });
    b.x = innerX + 30; b.width = leftW - 30; b.y = y;
    b.drawLines(r.lines, { size, lineHeight: lh, justify: false });
    y += r.lines.length * lh + 4;
  }
  b.x = oldX; b.width = oldW;
  const noteY = y0 + boxH - padY - noteLines.length * 11.8 + 2;
  d.save().moveTo(b.x + padX, noteY - 8).lineTo(b.x + b.width - padX, noteY - 8).lineWidth(0.5).strokeColor(C.line).stroke().restore();
  b.x = innerX; b.width = b.width - padX * 2; b.y = noteY;
  b.drawLines(noteLines, { size: 7.3, lineHeight: 11.8, justify: false });
  b.x = oldX; b.width = oldW;
  b.y = y0 + boxH + 4;
}

/* ------------------------------- REPORT ------------------------------- */
export async function renderReportPdf(data: ReportExportData, opts: RenderPdfOptions = {}): Promise<Buffer> {
  throwIfAborted(opts.signal);
  const L = labelsFor(data.lang);
  const generatedAt = fmtGeneratedAt(opts.now ?? new Date(), data.lang);
  const book = new PdfBook({
    title: data.title + " · " + L.siteName + " " + L.footerSummaryTitle,
    subject: data.lead?.title ?? "",
    keywords: [L.kindName(data.kind), L.siteName, data.key].join(", "),
    marginTop: 64, marginBottom: 68, skipHeaderOnPage1: true,
  });
  const b = book;
  const d = b.doc;
  const date = reportDateParts(data.kind, data.key, data.windowStart, data.windowEnd, data.lang);
  const chrome = b.headerFooter({
    runningLeft: L.brandHeader,
    runningRight: L.reportHeaderRight(data.kind, data.issueNo, data.key),
    footerLeft: L.footerLeft,
    siteUrl: siteLink,
  });

  // ---- Masthead
  d.font("sansB").fontSize(7.6).fillColor(C.ink4).text(L.brandHeader, b.x, 36, { lineBreak: false, characterSpacing: 0.7, baseline: "top" });
  { const t = L.kindKicker(data.kind); d.font("sans").fontSize(7.4).fillColor(C.ink4); d.text(t, b.x + b.width - d.widthOfString(t), 36, { lineBreak: false, characterSpacing: 0.4, baseline: "top" }); }
  d.save().moveTo(b.x, 50).lineTo(b.x + b.width, 50).lineWidth(0.6).strokeColor(C.line).stroke().restore();

  const mastY = 66;
  const kindName = L.kindName(data.kind);
  const boxW = 126, boxX = b.x + b.width - boxW, boxY = mastY - 4, boxH = 96;
  const maxNameW = boxX - b.x - 14;
  let nameSize = data.lang === "zh" ? 41 : 35;
  while (nameSize > 22 && b.measure(kindName, "serifB", nameSize) > maxNameW) nameSize -= 1;
  d.font("serifB").fontSize(nameSize).fillColor(C.ink).text(kindName, b.x, mastY + Math.max(0, 41 - nameSize) * 0.9, { lineBreak: false, baseline: "top" });
  d.font("sansB").fontSize(data.lang === "zh" ? 7.4 : 6.7).fillColor(C.ink4).text(L.mastheadSub, b.x + 2, mastY + 58, { lineBreak: false, characterSpacing: data.lang === "zh" ? 0.5 : 0.3, baseline: "top" });

  d.save().roundedRect(boxX, boxY, boxW, boxH, 8).fill(C.panel); d.restore();
  if (data.issueNo !== null) {
    const t = L.issueNo(data.issueNo);
    d.font("sansB").fontSize(7.4).fillColor(C.ink4);
    d.text(t, boxX + (boxW - d.widthOfString(t)) / 2, boxY + 10, { lineBreak: false, characterSpacing: 0.8, baseline: "top" });
  }
  d.font("serifB").fontSize(35).fillColor(C.ink);
  d.text(date.big, boxX, boxY + 23, { width: boxW, align: "center", lineBreak: false, baseline: "top" });
  d.font("sans").fontSize(7.2).fillColor(C.ink3);
  d.text(date.top, boxX, boxY + 66, { width: boxW, align: "center", lineBreak: false, baseline: "top" });
  d.font("sans").fontSize(7.2).fillColor(C.ink4);
  d.text(date.bottom, boxX, boxY + 77, { width: boxW, align: "center", lineBreak: false, baseline: "top" });

  b.y = mastY + 104;
  b.rule(C.line, 1.0); b.y += 9;
  // ---- metrics band
  {
    const labels = metricsParts(data, L);
    const colW = b.width / Math.max(1, labels.length);
    const y = b.y;
    labels.forEach((m, i) => {
      const x = b.x + i * colW + (i ? 14 : 0);
      let px = 0;
      if (m.prefix) {
        d.font("sans").fontSize(7.6).fillColor(C.ink4).text(m.prefix, x, y + 5, { lineBreak: false, baseline: "top" });
        px = d.widthOfString(m.prefix) + 2;
      }
      d.font("serifB").fontSize(15).fillColor(C.ink).text(m.value, x + px, y, { lineBreak: false, baseline: "top" });
      const nw = d.widthOfString(m.value);
      d.font("sans").fontSize(7.8).fillColor(C.ink3).text(m.suffix, x + px + nw + 4, y + 5.5, { lineBreak: false, baseline: "top" });
      if (i) d.save().moveTo(b.x + i * colW, y + 3).lineTo(b.x + i * colW, y + 18).lineWidth(0.5).strokeColor(C.line).stroke().restore();
    });
    b.y += 28;
  }
  b.rule(C.line, 0.7); b.y += 18;

  if (data.lang === "en" && data.textLocale !== "en" && L.reportFallbackNotice) notice(b, L, L.reportFallbackNotice, "info");

  // ---- lead
  if (data.lead) {
    b.label(L.leadKicker, { color: C.accent, size: 7.8, cs: 1.2, spaceAfter: 8 });
    b.paragraph([{ text: data.lead.title }], { font: "serifB", size: 21.5, lineHeight: 30.5, color: C.ink, firstIndent: 0, spaceAfter: 10, justify: false });
    if (data.lead.leadParagraph) b.paragraph([{ text: data.lead.leadParagraph }], { font: "serif", size: 10.8, lineHeight: 19.6, color: C.ink2, firstIndent: 0, spaceAfter: 6, justify: true });
  }
  if (data.overview && data.overview !== data.lead?.leadParagraph) {
    b.paragraph([{ text: data.overview }], { font: "serif", size: 10.3, lineHeight: 18.6, color: C.ink2, firstIndent: 0, spaceAfter: 8 });
  }
  b.y += 8;

  const sectionHead = (title: string, en: string, keepH = 0) => {
    if (b.y + 26 + keepH > b.bottom()) b.newPage();
    b.y += 4;
    d.save().rect(b.x, b.y, 3, 11).fill(C.accent).restore();
    const tw = b.measure(title, "serifB", 12.8);
    d.font("serifB").fontSize(12.8).fillColor(C.ink).text(title, b.x + 10, b.y - 2.2, { lineBreak: false, baseline: "top" });
    if (en) d.font("sans").fontSize(6.9).fillColor(C.ink4).text(en, b.x + 10 + tw + 10, b.y + 2.4, { lineBreak: false, characterSpacing: 1.2, baseline: "top" });
    b.y += 15;
    b.rule(C.line, 0.7); b.y += 11;
  };
  const keepForCitation = (c: ReportCitationExport, titleSize: number, titleLH: number, summarySize: number, summaryLH: number) => {
    const tl = b.wrap([{ text: c.title }], { font: "serifSB", size: titleSize, lineHeight: titleLH, firstIndent: 0 });
    const sl = c.summary ? b.wrap([{ text: c.summary }], { font: "serif", size: summarySize, lineHeight: summaryLH, firstIndent: 0 }) : [];
    return tl.length * titleLH + Math.min(2, sl.length) * summaryLH + 24;
  };

  // ---- highlights
  const highlights = data.highlights.slice(0, 4);
  if (highlights.length) {
    sectionHead(L.highlightsKicker(data.kind), data.lang === "zh" ? L.highlightsEn : "", keepForCitation(highlights[0]!, 11.3, 17.4, 0, 0));
    highlights.forEach((h, i) => {
      const num = String(i + 1).padStart(2, "0");
      const link = h.itemId ? itemUrl(h.itemId) : (h.sourceUrl ?? undefined);
      const titleRuns: RawRun[] = [{ text: h.title, font: "serifSB", size: 11.3, color: C.ink, link }];
      const tOpts = { size: 11.3, font: "serifSB" as ExportFontName, lineHeight: 17.4, firstIndent: 0, width: b.width - 32, justify: false };
      const tl = b.wrap(titleRuns, tOpts);
      const blockH = tl.length * 17.4 + 14 + 8;
      if (b.y + blockH > b.bottom()) b.newPage();
      d.font("serifB").fontSize(12.5).fillColor(C.accent).text(num, b.x, b.y - 0.5, { lineBreak: false, baseline: "top" });
      const oldX = b.x, oldW = b.width;
      b.x += 32; b.width = oldW - 32;
      const ly = b.y; b.drawLines(tl, { ...tOpts, justify: false }); b.y = ly + tl.length * 17.4 + 2;
      const srcRuns: RawRun[] = [{ text: h.sourceName ?? "", font: "sans", size: 7.9, color: C.ink4 }];
      if (h.sourceUrl) srcRuns.push({ text: "  ·  " + L.originalLink, font: "sansB", size: 7.6, color: C.accent, link: h.sourceUrl, underline: true });
      const sl = b.wrap(srcRuns, { size: 7.9, lineHeight: 12.4, width: oldW - 32 });
      const sy = b.y; b.drawLines(sl, { size: 7.9, lineHeight: 12.4, justify: false }); b.y = sy + sl.length * 12.4 + 11;
      b.x = oldX; b.width = oldW;
      if (i < highlights.length - 1) { d.save().moveTo(b.x + 32, b.y - 6).lineTo(b.x + oldW, b.y - 6).lineWidth(0.5).strokeColor(C.lineSoft).stroke().restore(); b.y += 2; }
    });
    b.y += 6;
  }

  // ---- sections
  for (const sec of data.sections) {
    const first = sec.items[0];
    let keep = sec.summary ? 26 : 0;
    if (first) keep += keepForCitation(first, 12.6, 19.4, 10.1, 17.6);
    sectionHead(sec.label || L.fallbackSection, data.lang === "zh" ? L.sectionEn : "", keep);
    if (sec.summary) b.paragraph([{ text: sec.summary }], { size: 10, lineHeight: 17.6, color: C.ink3, firstIndent: 0, spaceAfter: 8 });
    sec.items.forEach((s, i) => {
      const link = s.itemId ? itemUrl(s.itemId) : (s.sourceUrl ?? undefined);
      const tOpts = { size: 12.6, font: "serifSB" as ExportFontName, lineHeight: 19.4, firstIndent: 0, width: b.width, justify: false };
      const tl = b.wrap([{ text: s.title, link }], tOpts);
      const sOpts = { size: 10.1, font: "serif" as ExportFontName, lineHeight: 17.6, firstIndent: 0, width: b.width, justify: true };
      const sl = s.summary ? b.wrap([{ text: s.summary }], sOpts) : [];
      const metaH = 13;
      const blockH = tl.length * 19.4 + (sl.length ? 4 + sl.length * 17.6 : 0) + 5 + metaH;
      if (blockH <= b.bottom() - b.mt && b.y + blockH > b.bottom()) b.newPage();
      if (b.y + tl.length * 19.4 + Math.min(2, sl.length) * 17.6 + 24 > b.bottom()) b.newPage();
      let ty = b.y; b.drawLines(tl, { ...tOpts, justify: false }); b.y = ty + tl.length * 19.4;
      if (sl.length) {
        b.y += 4;
        if (sl.length > 2 && b.bottom() - b.y < 2 * 17.6) b.newPage();
        const sy = b.y; b.drawLines(sl, { ...sOpts, justify: true }); b.y = sy + sl.length * 17.6;
      }
      b.y += 5;
      const metaRuns: RawRun[] = [
        { text: L.sourceLabel + "  ", font: "sansB", size: 7.3, color: C.ink4 },
        { text: s.sourceName || "—", font: "sans", size: 7.9, color: C.ink3 },
      ];
      if (s.sourceUrl) metaRuns.push({ text: "  ·  " + L.originalLink, font: "sansB", size: 7.5, color: C.accent, link: s.sourceUrl, underline: true });
      if (s.itemId) metaRuns.push({ text: "  ·  " + L.siteReadLink, font: "sansB", size: 7.5, color: C.accent, link: itemUrl(s.itemId), underline: true });
      const ml = b.wrap(metaRuns, { size: 7.9, lineHeight: 12.4 });
      const my = b.y; b.drawLines(ml, { size: 7.9, lineHeight: 12.4, justify: false }); b.y = my + ml.length * 12.4 + 12;
      if (i < sec.items.length - 1) { d.save().moveTo(b.x, b.y - 8).lineTo(b.x + b.width, b.y - 8).lineWidth(0.5).strokeColor(C.lineSoft).stroke().restore(); b.y += 1; }
    });
    b.y += 8;
  }

  // ---- flashes
  if (data.flashes.length) {
    sectionHead(L.flashesKicker, data.lang === "zh" ? L.flashesEn : "", 30);
    for (const f of data.flashes) {
      const link = f.itemId ? itemUrl(f.itemId) : (f.sourceUrl ?? undefined);
      const runs: RawRun[] = [
        { text: "·  ", font: "sansB", color: C.accent, size: 9.6 },
        { text: f.title, font: "serif", size: 9.8, color: C.ink, link },
      ];
      if (f.sourceName) runs.push({ text: " — " + f.sourceName, font: "sans", size: 7.6, color: C.ink4 });
      b.paragraph(runs, { size: 9.8, lineHeight: 16.6, firstIndent: 12, indent: 12, spaceAfter: 5.5, justify: false });
    }
    b.y += 4;
  }

  // ---- colophon
  d.save().moveTo(b.x, b.y).lineTo(b.x + b.width, b.y).lineWidth(0.7).strokeColor(C.line).stroke().restore();
  b.y += 14;
  const events = data.metrics.totalEvents ?? data.sections.reduce((n, s) => n + s.items.length, 0);
  const sources = data.metrics.sourcesCount ?? new Set([...data.sections.flatMap((s) => s.items), ...data.flashes].map((c) => c.sourceName)).size;
  const note = L.reportColophonNote({ events, flashes: data.flashes.length, sources, generatedAt }) + (data.omittedUnavailable > 0 ? " " + L.omittedUnavailable(data.omittedUnavailable) : "");
  const qrSize = 62;
  const leftW = b.width - qrSize - 24;
  const nl = b.wrap([{ text: note }], { size: 7.8, lineHeight: 13.2, font: "sans", width: leftW });
  const linkRuns: RawRun[] = [{ text: L.onlineLabel + "  ", font: "sans", size: 8.4, color: C.ink3 }, ...splitLink(data.pageUrl, { link: data.pageUrl, color: C.accent, font: "sans", size: 8.4 })];
  const ll = b.wrap(linkRuns, { size: 8.4, lineHeight: 13.6, width: leftW });
  const blockH = Math.max(nl.length * 13.2 + ll.length * 13.6 + 22, qrSize + 16);
  if (b.y + blockH > b.bottom()) b.newPage();
  const y0 = b.y;
  d.font("sansB").fontSize(7.4).fillColor(C.ink4).text(L.colophonLabel, b.x, y0, { lineBreak: false, characterSpacing: 1.2, baseline: "top" });
  b.y = y0 + 14;
  const ny = b.y; b.drawLines(nl, { size: 7.8, lineHeight: 13.2, justify: false }); b.y = ny + nl.length * 13.2 + 4;
  const ly = b.y; b.drawLines(ll, { size: 8.4, lineHeight: 13.6, justify: false }); b.y = ly;
  b.qr(data.pageUrl, b.x + b.width - qrSize, y0, qrSize);
  d.font("sans").fontSize(6.6).fillColor(C.ink4);
  { const cap = L.qrIssueCaption; const cw = d.widthOfString(cap); d.text(cap, b.x + b.width - qrSize + (qrSize - cw) / 2, y0 + qrSize + 4, { lineBreak: false, baseline: "top" }); }

  return b.finish(chrome);
}

function metricsParts(data: ReportExportData, L: ExportLabels) {
  const sectionCount = data.sections.reduce((n, s) => n + s.items.length, 0);
  const events = data.metrics.totalEvents ?? sectionCount;
  const sources = data.metrics.sourcesCount ?? new Set([...data.sections.flatMap((s) => s.items), ...data.flashes].map((c) => c.sourceName)).size;
  const out = [L.metrics.events(events), L.metrics.sources(sources)];
  if (data.metrics.firstPartyEvents !== null) out.push(L.metrics.firstParty(data.metrics.firstPartyEvents));
  if (data.metrics.readingMinutes !== null) out.push(L.metrics.reading(data.metrics.readingMinutes));
  return out;
}
export { PAGE };
