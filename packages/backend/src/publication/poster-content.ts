// Long-poster content extraction and height estimation (pure, no rendering).
// The share poster used to be a fixed card with only title + summary. The full-length poster needs the
// article as the reader sees it: headings, paragraphs, lists, quotes, code, tables and images. This module
// turns the already-sanitised body HTML into ordered blocks and estimates how many pixels those blocks
// will take at a given typography, so the renderer can pack them into satori tiles without ever letting a
// single satori/sharp call hold the whole (potentially tens of thousands of pixels tall) image in memory.
import * as cheerio from "cheerio";

interface DomNode {
  type: string;
  data?: string;
  name?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
}

export type PosterBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "listItem"; ordered: boolean; marker: string; depth: number; text: string }
  | { kind: "quote"; text: string }
  | { kind: "code"; text: string }
  | { kind: "image"; url: string; alt: string | null }
  | { kind: "divider" };

const SKIP_TAGS = new Set([
  "script", "style", "noscript", "iframe", "svg", "canvas", "form", "button", "input", "select", "textarea",
  "audio", "object", "embed", "nav", "template",
]);
const BLOCK_TAGS = new Set([
  "p", "div", "section", "article", "main", "header", "footer", "aside", "center", "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li", "blockquote", "pre", "figure", "figcaption", "table", "thead", "tbody", "tfoot", "tr", "td", "th",
  "hr", "img", "video", "dl", "dt", "dd",
]);

/** Collapse HTML whitespace for prose; keeps intentional line breaks. */
export function normalizePosterText(raw: string): string {
  return raw
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .replace(/[\t\r\f\v ]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

/** Split an over-long prose block at sentence / line boundaries so a tile can hold it and a hard cap can cut cleanly. */
export function splitLongText(text: string, max = 900): string[] {
  if (text.length <= max) return text ? [text] : [];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    // Prefer a paragraph break, then sentence punctuation (CJK + Latin), then a space; else hard cut.
    let cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"));
    if (cut < max * 0.4) {
      cut = -1;
      for (const mark of ["。", "！", "？", "；", ". ", "! ", "? ", "; "]) {
        const at = window.lastIndexOf(mark);
        if (at >= 0) cut = Math.max(cut, at + mark.length - 1);
      }
    }
    if (cut < max * 0.4) cut = window.lastIndexOf(" ");
    if (cut < max * 0.3) cut = max - 1;
    const piece = rest.slice(0, cut + 1).trim();
    if (piece) out.push(piece);
    rest = rest.slice(cut + 1).trimStart();
  }
  if (rest.trim()) out.push(rest.trim());
  return out;
}

/** Pull the real image address out of a possibly signed proxy URL (or keep an http(s)/data URL). */
export function resolveImageSource(src: string | null | undefined): string | null {
  if (!src) return null;
  let s = src.trim();
  if (!s) return null;
  if (s.startsWith("data:")) return /^data:image\//i.test(s) ? s : null;
  if (s.startsWith("//")) s = "https:" + s;
  const absolute = /^https?:\/\//i.test(s);
  try {
    // Body HTML carries signed proxy URLs as root-relative paths (/geohot/api/img-proxy?...&u=<原始地址>).
    const u = new URL(s, "https://geohot.invalid");
    if (/\/api\/img-proxy\/?$/i.test(u.pathname)) {
      const original = u.searchParams.get("u");
      return original && /^https?:\/\//i.test(original) ? original : null;
    }
    return absolute ? u.toString() : null;
  } catch {
    return null;
  }
}

function attrOf(el: DomNode, names: string[]): string | null {
  for (const name of names) {
    const value = el.attribs?.[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

type ImageBlock = Extract<PosterBlock, { kind: "image" }>;

function imageBlock(el: DomNode, caption: string | null): ImageBlock | null {
  const src = attrOf(el, ["data-src", "data-original", "data-lazy-src", "data-actualsrc", "src", "data-url"]);
  // Tiny inline placeholders (1×1 gifs, blank svg) are not the article's picture; a data-src usually is.
  let resolved = resolveImageSource(src);
  if (src && /^data:image\//i.test(src) && src.length < 1200) {
    const lazy = attrOf(el, ["data-src", "data-original", "data-lazy-src", "data-actualsrc"]);
    resolved = resolveImageSource(lazy) ?? resolved;
  }
  if (!resolved) return null;
  const alt = (attrOf(el, ["alt", "title"]) ?? caption ?? "").trim() || null;
  return { kind: "image", url: resolved, alt };
}

function inlineText(node: DomNode, opts: { skipLists?: boolean; skipImages?: boolean } = {}): string {
  let out = "";
  const visit = (n: DomNode) => {
    if (n.type === "text") {
      out += n.data ?? "";
      return;
    }
    if (n.type !== "tag") return;
    const tag = (n.name ?? "").toLowerCase();
    if (tag === "br") {
      out += "\n";
      return;
    }
    if (tag === "img") return;
    if (SKIP_TAGS.has(tag)) return;
    if (opts.skipLists && (tag === "ul" || tag === "ol")) return;
    for (const child of n.children ?? []) visit(child);
  };
  for (const child of node.children ?? []) visit(child);
  return normalizePosterText(out);
}

function descendantImages(el: DomNode): ImageBlock[] {
  const out: ImageBlock[] = [];
  const visit = (n: DomNode) => {
    if (n.type !== "tag") return;
    const tag = (n.name ?? "").toLowerCase();
    if (tag === "img") {
      const b = imageBlock(n, null);
      if (b) out.push(b);
      return;
    }
    if (SKIP_TAGS.has(tag)) return;
    for (const child of n.children ?? []) visit(child);
  };
  for (const child of el.children ?? []) visit(child);
  return out;
}

function pushTextBlock(blocks: PosterBlock[], block: PosterBlock & { text?: string }): void {
  const text = (block.text ?? "").trim();
  if (!text) return;
  for (const piece of splitLongText(text)) {
    const last = blocks[blocks.length - 1];
    if (last && last.kind === block.kind && "text" in last && last.text === piece) continue;
    const next = { ...block, text: piece } as PosterBlock;
    blocks.push(next);
  }
}

/**
 * Convert sanitised body HTML into ordered poster blocks. Images come back with their original (unsigned)
 * source URL; the caller fetches and inlines them. No content is invented or summarised here.
 */
export function extractPosterBlocks(html: string | null | undefined): PosterBlock[] {
  if (!html || !html.trim()) return [];
  const $ = cheerio.load("<div id=\"__poster_root\">" + html + "</div>", null, false);
  const blocks: PosterBlock[] = [];
  const $el = (node: DomNode): cheerio.Cheerio<never> => $(node as never);
  const toNodes = (list: unknown): DomNode[] => list as unknown as DomNode[];

  const walk = (node: DomNode, depth: number): void => {
    if (node.type === "text") {
      const text = normalizePosterText(node.data ?? "");
      if (text) pushTextBlock(blocks, { kind: "paragraph", text });
      return;
    }
    if (node.type !== "tag") return;
    const tag = (node.name ?? "").toLowerCase();
    if (SKIP_TAGS.has(tag)) return;

    if (tag === "img") {
      const b = imageBlock(node, null);
      if (b) blocks.push(b);
      return;
    }
    if (tag === "figure") {
      const caption = normalizePosterText($el(node).find("figcaption").first().text()) || null;
      const imgs = toNodes($el(node).find("img").toArray());
      let added = false;
      for (const img of imgs) {
        const b = imageBlock(img, caption);
        if (b) {
          blocks.push(b);
          added = true;
        }
      }
      if (!added) {
        const text = inlineText(node, { skipImages: true });
        if (text) pushTextBlock(blocks, { kind: "paragraph", text });
      } else if (caption && !imgs.some((img) => (attrOf(img, ["alt", "title"]) ?? "").trim() === caption)) {
        // Keep a figure caption that differs from the image's alt text as its own paragraph.
        pushTextBlock(blocks, { kind: "paragraph", text: caption });
      }
      return;
    }
    if (/^h[1-6]$/.test(tag)) {
      const text = inlineText(node, { skipImages: true });
      const level = Number(tag[1]);
      if (text) pushTextBlock(blocks, { kind: "heading", level, text });
      for (const img of descendantImages(node)) blocks.push(img);
      return;
    }
    if (tag === "p") {
      const text = inlineText(node, { skipImages: true });
      if (text) pushTextBlock(blocks, { kind: "paragraph", text });
      for (const img of descendantImages(node)) blocks.push(img);
      return;
    }
    if (tag === "ul" || tag === "ol") {
      let index = 0;
      for (const child of node.children ?? []) {
        if (child.type !== "tag") continue;
        const liTag = (child.name ?? "").toLowerCase();
        if (liTag !== "li") {
          if (liTag === "ul" || liTag === "ol") walk(child, depth + 1);
          continue;
        }
        index += 1;
        const text = inlineText(child, { skipLists: true, skipImages: true });
        // The bundled Noto Sans SC subset has no U+2022 bullet glyph (it rendered as tofu); use the middle dot.
        const marker = tag === "ol" ? `${index}.` : "·";
        if (text) {
          for (const piece of splitLongText(text)) {
            blocks.push({ kind: "listItem", ordered: tag === "ol", marker, depth, text: piece });
          }
        }
        for (const nested of toNodes($el(child).children("ul, ol").toArray())) walk(nested, depth + 1);
        for (const img of descendantImages(child)) {
          const dup = blocks.some((b) => b.kind === "image" && b.url === img.url);
          if (!dup) blocks.push(img);
        }
      }
      return;
    }
    if (tag === "blockquote") {
      const text = inlineText(node, { skipImages: true });
      for (const line of text.split("\n")) if (line.trim()) pushTextBlock(blocks, { kind: "quote", text: line.trim() });
      for (const img of descendantImages(node)) blocks.push(img);
      return;
    }
    if (tag === "pre") {
      const raw = $el(node).text().replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").replace(/[ \t]+$/gm, "").trim();
      if (raw) {
        for (const piece of splitLongText(raw, 1200)) blocks.push({ kind: "code", text: piece });
      }
      return;
    }
    if (tag === "table") {
      const rows = toNodes($el(node).find("tr").toArray());
      for (const tr of rows) {
        const cellNodes = toNodes($el(tr).find("th, td").toArray());
        const cells = cellNodes.map((c) => normalizePosterText($el(c).text())).filter(Boolean);
        if (cells.length) pushTextBlock(blocks, { kind: "paragraph", text: cells.join(" ｜ ") });
      }
      return;
    }
    if (tag === "hr") {
      blocks.push({ kind: "divider" });
      return;
    }
    if (tag === "video") {
      const poster = resolveImageSource(attrOf(node, ["poster"]));
      if (poster) blocks.push({ kind: "image", url: poster, alt: null });
      return;
    }
    if (tag === "dl") {
      for (const child of node.children ?? []) {
        if (child.type !== "tag") continue;
        const text = inlineText(child, { skipImages: true });
        if (text) pushTextBlock(blocks, { kind: "paragraph", text });
      }
      return;
    }
    // Container or unknown tag: recurse if it holds block-level structure, otherwise treat as prose.
    const kids = node.children ?? [];
    const hasBlockChild = kids.some((c) => c.type === "tag" && BLOCK_TAGS.has((c.name ?? "").toLowerCase()));
    if (hasBlockChild) {
      for (const child of kids) walk(child, depth);
    } else {
      const text = inlineText(node, { skipImages: true });
      if (text) pushTextBlock(blocks, { kind: "paragraph", text });
      for (const img of descendantImages(node)) blocks.push(img);
    }
  };

  const root = $("#__poster_root");
  for (const child of toNodes(root.children().toArray())) walk(child, 0);
  // Drop consecutive duplicate images (a picture linked twice in one paragraph is one picture).
  const deduped: PosterBlock[] = [];
  for (const b of blocks) {
    const prev = deduped[deduped.length - 1];
    if (b.kind === "image" && prev && prev.kind === "image" && prev.url === b.url) continue;
    deduped.push(b);
  }
  return deduped;
}

/* -------------------------------------------------------------------------- */
/* Height estimation and tile packing                                          */
/* -------------------------------------------------------------------------- */

export interface PosterTypography {
  fontSize: number;
  lineHeight: number;
  /** Vertical gap after each block. */
  gap: number;
  headingScale: number;
  headingLineHeight: number;
  contentWidth: number;
}

/** Approximate rendered width of a string in em units (CJK/full-width = 1em, Latin ~0.56em). */
export function textWidthEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x20) em += 0.32;
    else if (cp === 0x09) em += 1.2;
    else if (cp >= 0x2e80 && cp <= 0xa4cf) em += 1;
    else if (cp >= 0xac00 && cp <= 0xd7a3) em += 1;
    else if (cp >= 0xf900 && cp <= 0xfaff) em += 1;
    else if (cp >= 0xfe30 && cp <= 0xfe4f) em += 1;
    else if (cp >= 0xff01 && cp <= 0xff60) em += 1;
    else if (cp >= 0xffe0 && cp <= 0xffe6) em += 1;
    else if (cp >= 0x1f000) em += 1;
    else if (cp >= 0x30 && cp <= 0x39) em += 0.6;
    else if (cp >= 0x41 && cp <= 0x5a) em += 0.66;
    else if (cp >= 0x61 && cp <= 0x7a) em += 0.56;
    else em += 0.5;
  }
  return em;
}

export function countTextLines(text: string, fontSize: number, width: number): number {
  let lines = 0;
  for (const part of text.split("\n")) {
    const w = textWidthEm(part) * fontSize * 1.04;
    lines += Math.max(1, Math.ceil(w / Math.max(1, width)));
  }
  return Math.max(1, lines);
}

export interface ImageBox {
  width: number;
  height: number;
}

/** Height of a block at the given typography; resolvedImages gives the display box for image blocks. */
export function estimateBlockHeight(block: PosterBlock, t: PosterTypography, resolvedImages?: Map<string, ImageBox | null>): number {
  const F = t.fontSize;
  switch (block.kind) {
    case "heading": {
      const size = F * t.headingScale * (block.level <= 2 ? 1.08 : block.level === 3 ? 1 : 0.92);
      return countTextLines(block.text, size, t.contentWidth) * size * t.headingLineHeight + t.gap * 1.35;
    }
    case "paragraph":
      return countTextLines(block.text, F, t.contentWidth) * F * t.lineHeight + t.gap;
    case "listItem": {
      const indent = 30 + Math.min(3, Math.max(0, block.depth)) * 26;
      return countTextLines(block.text, F, t.contentWidth - indent) * F * 1.68 + t.gap * 0.65;
    }
    case "quote": {
      const size = F * 0.94;
      return countTextLines(block.text, size, t.contentWidth - 40) * size * 1.68 + 24 + t.gap;
    }
    case "code": {
      const size = F * 0.8;
      return countTextLines(block.text, size, t.contentWidth - 44) * size * 1.6 + 40 + t.gap;
    }
    case "image": {
      const box = resolvedImages?.get(block.url);
      if (!box) return 132 + t.gap;
      const caption = block.alt ? countTextLines(block.alt, 24, t.contentWidth) * 36 + 12 : 0;
      return Math.min(1500, box.height) + caption + t.gap + 20;
    }
    case "divider":
      return 46;
  }
}

export interface LayoutItem<T> {
  block: PosterBlock;
  height: number;
  payload?: T;
}

export interface PackResult<T> {
  tiles: Array<Array<LayoutItem<T>>>;
  used: number;
  /** True when the item budget ran out before every item was placed. */
  truncated: boolean;
  remaining: Array<LayoutItem<T>>;
}

/**
 * Greedily pack ordered items into tiles no taller than tileMaxHeight, stopping at totalBudget so the final
 * image stays under the canvas cap. A tile is never split across items; an item taller than the tile target
 * still gets a tile of its own (satori auto-sizes the tile, nothing is clipped).
 */
export function packLayoutItems<T>(
  items: Array<LayoutItem<T>>,
  opts: { tileMaxHeight: number; totalBudget: number },
): PackResult<T> {
  const tiles: Array<Array<LayoutItem<T>>> = [];
  let current: Array<LayoutItem<T>> = [];
  let currentHeight = 0;
  let used = 0;
  let i = 0;
  for (; i < items.length; i++) {
    const item = items[i]!;
    if (used + item.height > opts.totalBudget && used > 0) break;
    if (current.length && currentHeight + item.height > opts.tileMaxHeight) {
      tiles.push(current);
      current = [];
      currentHeight = 0;
    }
    current.push(item);
    currentHeight += item.height;
    used += item.height;
  }
  if (current.length) tiles.push(current);
  return { tiles, used, truncated: i < items.length, remaining: items.slice(i) };
}
