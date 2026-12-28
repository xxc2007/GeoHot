// Low-level PDF typesetting for the export templates: CJK line breaking (kinsoku), justification,
// orphan/widow control, inline runs with links, image blocks with captions, callout panels, QR codes
// and per-page running header/footer. Built on pdfkit + the OFL subsets in assets/export-fonts so the
// servers need no browser, no Chromium and no system CJK fonts.
import PDFDocument from "pdfkit";
import path from "node:path";
import { encode as qrEncode } from "uqr";
import { REPO_ROOT } from "../config.ts";
import type { ExportRun } from "./types.ts";

type Doc = InstanceType<typeof PDFDocument>;

export const PAGE = { W: 595.28, H: 841.89 };
export const C = {
  ink: "#202A30", ink2: "#303C42", ink3: "#59656B", ink4: "#616D72",
  line: "#DFE4E1", lineSoft: "#E9EDE9", accent: "#176B75", accentInk: "#145F68",
  accentSoft: "#EDF3F2", panel: "#F5F6F3", hot: "#B3402A", white: "#FFFFFF", warnFill: "#FAF5EA", warnBar: "#B8873A",
};

export const FONT_FILES = {
  serif: path.join(REPO_ROOT, "assets", "export-fonts", "noto-serif-sc-400.otf"),
  serifB: path.join(REPO_ROOT, "assets", "export-fonts", "noto-serif-sc-700.otf"),
  serifSB: path.join(REPO_ROOT, "assets", "export-fonts", "noto-serif-sc-600.otf"),
  sans: path.join(REPO_ROOT, "assets", "og-fonts", "noto-sans-sc-400.ttf"),
  sansB: path.join(REPO_ROOT, "assets", "og-fonts", "noto-sans-sc-700.ttf"),
} as const;
export type ExportFontName = keyof typeof FONT_FILES;

const NO_START = new Set("，。、；：？！）〕］｝〉》」』】…—～·”’％‰℃,.;:?!)]}%".split(""));
const NO_END = new Set("（〔［｛〈《「『【“‘([{".split(""));
const WORD_CH = /[A-Za-z0-9\u00C0-\u024F@#$%&*+\-/=_.:?~^<>']/;

/** Font fallback chain for a character missing from a subset (e.g. a rare Hanzi in SemiBold/Sans). */
const FALLBACK: Record<ExportFontName, ExportFontName[]> = {
  serif: ["serif"],
  serifB: ["serifB", "serifSB", "serif"],
  serifSB: ["serifSB", "serifB", "serif"],
  sans: ["sans", "serif"],
  sansB: ["sansB", "sans", "serif"],
};

interface Token {
  text: string; space?: boolean; font: ExportFontName; size: number; color: string; link?: string; underline?: boolean; cs?: number; width: number;
}
interface Line {
  tokens: Token[]; width: number; x0: number; avail: number; hang: boolean; isLast: boolean;
}
export interface WrapOptions {
  size: number; font?: ExportFontName; color?: string; width?: number; firstIndent?: number; indent?: number;
  /** Accepted so callers can spread a FlowOptions object into wrap(); line height is only read by drawLines. */
  lineHeight?: number;
}
export interface FlowOptions extends WrapOptions {
  lineHeight: number; justify?: boolean; spaceBefore?: number; spaceAfter?: number;
}

export interface RawRun { text: string; font?: ExportFontName; size?: number; color?: string; link?: string; underline?: boolean; cs?: number }

function tokenizeText(text: string): Array<{ text: string; space?: boolean }> {
  const out: Array<{ text: string; space?: boolean }> = [];
  const s = String(text ?? "").replace(/\u00a0/g, " ").replace(/[\u200b\u200c\u200d\ufeff]/g, "");
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) {
      if (out.length && out[out.length - 1]!.text !== " ") out.push({ text: " ", space: true });
      while (i < s.length && /\s/.test(s[i]!)) i++;
      continue;
    }
    if (ch === "—" && s[i + 1] === "—") { out.push({ text: "——" }); i += 2; continue; }
    if (ch === "…" && s[i + 1] === "…") { out.push({ text: "……" }); i += 2; continue; }
    if (WORD_CH.test(ch)) {
      let j = i;
      while (j < s.length && WORD_CH.test(s[j]!)) j++;
      out.push({ text: s.slice(i, j) });
      i = j;
    } else {
      out.push({ text: ch });
      i++;
    }
  }
  return out;
}

export interface PdfBookMeta {
  title: string; author?: string; subject?: string; keywords?: string;
  marginLeft?: number; marginRight?: number; marginTop?: number; marginBottom?: number;
  skipHeaderOnPage1?: boolean;
}

export interface ChromeOptions {
  runningLeft: string; runningRight: string; footerLeft: string; siteUrl: string;
  header?: boolean;
}

export class PdfBook {
  readonly doc: Doc;
  ml: number; mr: number; mt: number; mb: number;
  x: number; width: number; y: number;
  private readonly meta: PdfBookMeta;
  private readonly wcache = new Map<string, number>();
  private readonly cover = new Map<string, boolean>();

  constructor(meta: PdfBookMeta) {
    this.meta = meta;
    this.doc = new PDFDocument({
      size: "A4",
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      bufferPages: true,
      autoFirstPage: false,
      compress: true,
      pdfVersion: "1.7",
      info: {
        Title: meta.title,
        Author: meta.author ?? "GEOHOT 地理热点",
        Subject: meta.subject ?? "",
        Keywords: meta.keywords ?? "",
        Creator: "GEOHOT 地理热点 export",
      },
    });
    for (const [name, file] of Object.entries(FONT_FILES)) this.doc.registerFont(name, file);
    this.doc.addPage();
    this.ml = meta.marginLeft ?? 54;
    this.mr = meta.marginRight ?? 54;
    this.mt = meta.marginTop ?? 68;
    this.mb = meta.marginBottom ?? 66;
    this.x = this.ml;
    this.width = PAGE.W - this.ml - this.mr;
    this.y = this.mt;
  }
  bottom(): number { return PAGE.H - this.mb; }
  newPage(): void { this.doc.addPage(); this.y = this.mt; }
  ensure(h: number, keepNext = 0): void { if (this.y + h + keepNext > this.bottom()) this.newPage(); }
  private hasGlyph(font: ExportFontName, cp: number): boolean {
    const key = font + "|" + cp;
    const hit = this.cover.get(key);
    if (hit !== undefined) return hit;
    const d = this.doc as unknown as { _font?: { font?: { hasGlyphForCodePoint?: (c: number) => boolean } } };
    this.doc.font(font);
    const fn = d._font?.font?.hasGlyphForCodePoint;
    const ok = typeof fn === "function" ? !!fn.call(d._font!.font, cp) : true;
    this.cover.set(key, ok);
    return ok;
  }
  private fontForChar(font: ExportFontName, cp: number): ExportFontName {
    for (const f of FALLBACK[font]) if (this.hasGlyph(f, cp)) return f;
    return font;
  }
  /** Split a run at characters the chosen subset lacks; the missing ones drop to the fallback chain. */
  private fixRunFont(run: RawRun, baseFont: ExportFontName): RawRun[] {
    const font = run.font ?? baseFont;
    let out: RawRun[] = [];
    let cur = "";
    let curFont: ExportFontName = font;
    const flush = () => { if (cur) { out.push({ ...run, font: curFont, text: cur }); cur = ""; } };
    for (const ch of run.text) {
      const cp = ch.codePointAt(0)!;
      const chosen = cp < 0x20 || cp === 0x20 ? font : this.fontForChar(font, cp);
      if (chosen !== curFont) { flush(); curFont = chosen; }
      cur += ch;
    }
    flush();
    return out;
  }
  measure(text: string, font: ExportFontName, size: number, cs = 0): number {
    const key = font + "|" + size + "|" + cs + "|" + text;
    let w = this.wcache.get(key);
    if (w === undefined) {
      w = this.doc.font(font).fontSize(size).widthOfString(text) + cs * Math.max(0, [...text].length - 1);
      if (this.wcache.size > 30000) this.wcache.clear();
      this.wcache.set(key, w);
    }
    return w;
  }
  wrap(inputRuns: RawRun[], opts: WrapOptions): Line[] {
    const size = opts.size, baseFont: ExportFontName = opts.font ?? "serif", baseColor = opts.color ?? C.ink;
    const width = opts.width ?? this.width;
    const firstIndent = opts.firstIndent ?? 0, indent = opts.indent ?? 0;
    const tokens: Token[] = [];
    for (const raw of inputRuns) {
      for (const run of this.fixRunFont(raw, baseFont)) {
        const font = run.font ?? baseFont, rsize = run.size ?? size, color = run.color ?? baseColor, cs = run.cs ?? 0;
        for (const tk of tokenizeText(run.text)) {
          tokens.push({
            text: tk.text, space: !!tk.space, font, size: rsize, color, link: run.link, underline: run.underline, cs,
            width: tk.space ? this.measure(" ", font, rsize) : this.measure(tk.text, font, rsize, cs),
          });
        }
      }
    }
    while (tokens.length && tokens[0]!.space) tokens.shift();
    while (tokens.length && tokens[tokens.length - 1]!.space) tokens.pop();
    const lines: Line[] = [];
    let line: Line | null = null;
    let lineIndex = 0;
    const startLine = () => {
      const x0 = indent + (lineIndex === 0 ? firstIndent : 0);
      line = { tokens: [], width: 0, x0, avail: width - x0, hang: false, isLast: false };
    };
    startLine();
    const flush = (isLast: boolean) => {
      const l = line!;
      while (l.tokens.length && l.tokens[l.tokens.length - 1]!.space) l.tokens.pop();
      let nat = 0; for (const t of l.tokens) nat += t.width;
      l.width = nat; l.isLast = isLast;
      lines.push(l);
      lineIndex++;
    };
    for (const t of tokens) {
      const l = line!;
      if (t.space) { if (l.tokens.length) l.tokens.push(t); continue; }
      if (l.tokens.length && l.width + t.width > l.avail + 0.05) {
        if (t.text.length === 1 && NO_START.has(t.text)) {
          l.tokens.push(t); l.width += t.width; l.hang = true;
          flush(false); startLine(); continue;
        }
        const carry: Token[] = [];
        while (l.tokens.length > 1) {
          const last = l.tokens[l.tokens.length - 1]!;
          if (!last.space && last.text.length === 1 && NO_END.has(last.text)) { l.tokens.pop(); l.width -= last.width; carry.unshift(last); }
          else break;
        }
        flush(false); startLine();
        const nl = line!;
        for (const c of carry) { nl.tokens.push(c); nl.width += c.width; }
      }
      const nl = line!;
      nl.tokens.push(t); nl.width += t.width;
      if (nl.width > nl.avail + 40) { flush(false); startLine(); }
    }
    if (line && (line as Line).tokens.length) flush(true);
    return lines;
  }
  drawLines(lines: Line[], opts: FlowOptions): number {
    const size = opts.size, lh = opts.lineHeight;
    const justify = opts.justify !== false;
    const drawOne = (ln: Line, top: number) => {
      const tokens = ln.tokens;
      const isLast = ln.isLast || ln.hang;
      let gap = 0;
      if (justify && !isLast && !ln.hang && tokens.length > 1) {
        const slack = ln.avail - ln.width;
        const gapCount = tokens.filter((t) => !t.space).length - 1;
        if (gapCount > 0 && slack > 0.2 && slack / gapCount < 7) gap = slack / gapCount;
      }
      let x = ln.x0;
      const placed: Array<Token & { x: number }> = [];
      for (const t of tokens) {
        if (!t.space) placed.push({ ...t, x });
        x += t.width + (t.space ? 0 : gap);
      }
      const baseline = top + lh / 2 + 0.38 * size;
      let i = 0;
      while (i < placed.length) {
        const first = placed[i]!;
        let j = i + 1, text = first.text, w = first.width;
        if (gap === 0) {
          while (j < placed.length && j - i < 40) {
            const nx = placed[j]!;
            if (nx.font !== first.font || nx.size !== first.size || nx.color !== first.color || nx.link !== first.link || nx.underline !== first.underline || Math.abs(nx.x - (first.x + w)) >= 0.02) break;
            text += nx.text; w += nx.width; j++;
          }
        }
        const d = this.doc;
        d.font(first.font).fontSize(first.size).fillColor(first.color);
        const o: PDFKit.Mixins.TextOptions = { lineBreak: false, baseline: "alphabetic" };
        if (first.link) o.link = first.link;
        if (first.cs) o.characterSpacing = first.cs;
        d.text(text, this.x + first.x, baseline, o);
        if (first.link && first.underline) {
          d.save().moveTo(this.x + first.x, baseline + 1.8).lineTo(this.x + first.x + w, baseline + 1.8).lineWidth(0.45).strokeColor(C.accent).stroke().restore();
        }
        i = j;
      }
    };
    let used = 0, idx = 0, guard = 0;
    while (idx < lines.length && guard++ < 4000) {
      const remaining = lines.length - idx;
      const fits = Math.floor((this.bottom() - this.y + 0.01) / lh);
      if (fits <= 0) { this.newPage(); continue; }
      if (remaining <= fits) {
        for (let k = 0; k < remaining; k++) { drawOne(lines[idx + k]!, this.y); this.y += lh; used += lh; }
        idx = lines.length; break;
      }
      let take = fits;
      if (take < 2) { this.newPage(); continue; }
      if (remaining - take < 2) take = remaining - 2;
      if (take <= 0) { this.newPage(); continue; }
      for (let k = 0; k < take; k++) { drawOne(lines[idx + k]!, this.y); this.y += lh; used += lh; }
      idx += take; this.newPage();
    }
    return used;
  }
  paragraph(runs: RawRun[] | string, opts: Partial<FlowOptions> = {}): number {
    const size = opts.size ?? 10.8;
    const o: FlowOptions = {
      font: "serif", color: C.ink, indent: 0, spaceBefore: 0, spaceAfter: 8, justify: true, ...opts,
      size, lineHeight: opts.lineHeight ?? 19.4, firstIndent: opts.firstIndent ?? size * 2,
    };
    const list: RawRun[] = typeof runs === "string" ? [{ text: runs }] : runs;
    if (o.spaceBefore && this.y > this.mt) this.y += o.spaceBefore;
    const lines = this.wrap(list, { size: o.size, font: o.font, color: o.color, width: this.width, firstIndent: o.firstIndent, indent: o.indent });
    if (lines.length >= 2 && this.bottom() - this.y < o.lineHeight * 2) this.newPage();
    const used = this.drawLines(lines, o);
    this.y += o.spaceAfter ?? 0;
    return used;
  }
  rule(color = C.line, lw = 0.7): void {
    const d = this.doc;
    d.save().moveTo(this.x, this.y).lineTo(this.x + this.width, this.y).lineWidth(lw).strokeColor(color).stroke().restore();
  }
  label(text: string, { color = C.accent, size = 7.6, cs = 1.1, font = "sansB" as ExportFontName, spaceAfter = 6, x = this.x }: { color?: string; size?: number; cs?: number; font?: ExportFontName; spaceAfter?: number; x?: number } = {}): void {
    this.doc.font(font).fontSize(size).fillColor(color).text(text, x, this.y, { lineBreak: false, characterSpacing: cs, baseline: "top" });
    this.y += size + spaceAfter;
  }
  /** Callout panel whose text children flow inside; returns its height. */
  panel({ fill = C.panel, bar = C.accent, radius = 5, padX = 14, padY = 12, width = this.width }: { fill?: string; bar?: string | null; radius?: number; padX?: number; padY?: number; width?: number }, children: Array<{ runs: RawRun[]; opts?: Partial<FlowOptions> }>): number {
    const innerW = width - padX * 2;
    const y0 = this.y;
    const oldX = this.x, oldW = this.width;
    this.x = oldX + padX; this.width = innerW;
    let h = padY;
    for (const ch of children) {
      const o: FlowOptions = { size: 10.4, lineHeight: 18.2, ...ch.opts };
      const lines = this.wrap(ch.runs, { size: o.size, font: o.font, color: o.color, width: innerW, firstIndent: 0 });
      h += (o.spaceBefore ?? 0) + lines.length * o.lineHeight + (o.spaceAfter ?? 0);
    }
    h += padY - 2;
    this.x = oldX; this.width = oldW;
    if (this.y + h > this.bottom()) this.newPage();
    const d = this.doc;
    d.save();
    d.roundedRect(this.x, this.y, width, h, radius).fill(fill);
    if (bar) { d.roundedRect(this.x, this.y, width, h, radius).clip(); d.rect(this.x, this.y, 2.6, h).fill(bar); }
    d.restore();
    this.y += padY;
    this.x = this.x + padX; this.width = innerW;
    for (const ch of children) {
      const o: FlowOptions = { size: 10.4, lineHeight: 18.2, firstIndent: 0, spaceAfter: 0, ...ch.opts };
      this.y += o.spaceBefore ?? 0;
      const lines = this.wrap(ch.runs, { ...o, width: innerW });
      this.drawLines(lines, o);
      this.y += o.spaceAfter ?? 0;
    }
    this.x = oldX; this.width = oldW;
    this.y = y0 + h;
    return h;
  }
  qr(text: string, x: number, y: number, size: number): void {
    const qr = qrEncode(text);
    const n = qr.size; const quiet = 2; const cell = size / (n + quiet * 2);
    const d = this.doc;
    d.save(); d.rect(x, y, size, size).fill(C.white);
    d.fillColor(C.ink);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.data[r]![c]) d.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.05, cell + 0.05).fill();
    d.restore();
  }
  imageBlock(img: { data: Buffer; width: number; height: number }, { maxW = this.width * 0.86, maxH = 300, caption = null, spaceBefore = 8, spaceAfter = 10 }: { maxW?: number; maxH?: number; caption?: string | null; spaceBefore?: number; spaceAfter?: number } = {}): void {
    const ratio = img.width / img.height;
    let w = Math.min(maxW, img.width * 0.75), h = w / ratio;
    if (h > maxH) { h = maxH; w = h * ratio; }
    const capOpts: FlowOptions = { size: 8.4, font: "sans", lineHeight: 13.6, color: C.ink3, firstIndent: 0, spaceAfter: 0 };
    const capLines = caption ? this.wrap([{ text: caption }], capOpts) : [];
    const total = spaceBefore + h + (capLines.length ? 6 + capLines.length * capOpts.lineHeight : 0) + spaceAfter;
    if (this.y + Math.min(total, h + spaceBefore) > this.bottom()) { this.newPage(); }
    this.y += spaceBefore;
    const x = this.x + (this.width - w) / 2;
    const d = this.doc;
    d.save();
    d.rect(x, this.y, w, h).lineWidth(0.6).strokeColor(C.line).clip();
    d.image(img.data, x, this.y, { fit: [w, h], align: "center", valign: "center" });
    d.restore();
    d.save().rect(x, this.y, w, h).lineWidth(0.6).strokeColor(C.line).stroke().restore();
    this.y += h + (capLines.length ? 6 : 0);
    if (capLines.length) {
      const oldX = this.x, oldW = this.width;
      this.x = x; this.width = w;
      this.drawLines(capLines, { ...capOpts, justify: false });
      this.y += capLines.length * capOpts.lineHeight;
      this.x = oldX; this.width = oldW;
    }
    this.y += spaceAfter;
  }
  /** Draw running headers/footers on every buffered page and end the document. */
  finish(chrome: (d: Doc, pageNo: number, total: number, geo: { left: number; right: number; width: number }) => void): Promise<Buffer> {
    const d = this.doc;
    const range = d.bufferedPageRange();
    const total = range.count;
    for (let i = 0; i < total; i++) {
      d.switchToPage(range.start + i);
      const pageNo = i + 1;
      const margins = d.page.margins;
      const oldTop = margins.top, oldBottom = margins.bottom;
      margins.top = 0; margins.bottom = 0;
      chrome(d, pageNo, total, { left: this.ml, right: PAGE.W - this.mr, width: this.width });
      margins.top = oldTop; margins.bottom = oldBottom;
    }
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      d.on("data", (c: Buffer) => chunks.push(c));
      d.on("end", () => resolve(Buffer.concat(chunks)));
      d.on("error", reject);
      d.end();
    });
  }
  headerFooter({ runningLeft, runningRight, footerLeft, siteUrl, header = true }: ChromeOptions): (d: Doc, pageNo: number, total: number, geo: { left: number; right: number; width: number }) => void {
    return (d, pageNo, total, geo) => {
      d.save();
      if (header && !(pageNo === 1 && this.meta.skipHeaderOnPage1)) {
        d.font("sansB").fontSize(7.4).fillColor(C.ink4).text(runningLeft, geo.left, 34, { lineBreak: false, characterSpacing: 0.5, baseline: "top" });
        d.font("sans").fontSize(7.4).fillColor(C.ink4);
        const rw = d.widthOfString(runningRight);
        d.text(runningRight, geo.right - rw, 34, { lineBreak: false, baseline: "top" });
        d.moveTo(geo.left, 48).lineTo(geo.right, 48).lineWidth(0.6).strokeColor(C.line).stroke();
      }
      const fy = PAGE.H - 42;
      d.moveTo(geo.left, fy).lineTo(geo.right, fy).lineWidth(0.6).strokeColor(C.line).stroke();
      d.font("sans").fontSize(7.2).fillColor(C.ink4).text(footerLeft, geo.left, fy + 8, { lineBreak: false, baseline: "top" });
      const fw = d.widthOfString(footerLeft);
      d.fillColor(C.accent).text(siteUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""), geo.left + fw, fy + 8, { lineBreak: false, baseline: "top", link: siteUrl });
      const pr = `${pageNo} / ${total}`;
      d.font("sansB").fontSize(7.2).fillColor(C.ink3);
      const pw = d.widthOfString(pr);
      d.text(pr, geo.right - pw, fy + 8, { lineBreak: false, baseline: "top" });
      d.restore();
    };
  }
}

export type { ExportRun };
