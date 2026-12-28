// Article HTML → ordered blocks for the export templates, and the source-boilerplate filter.
// Mirrors the long-poster extraction (packages/backend/src/publication/poster-content.ts) but keeps
// inline emphasis/links and attaches figure captions, because a PDF/Word page can set them.
import * as cheerio from "cheerio";
import { resolveImageSource } from "../publication/poster-content.ts";
import type { ExportBlock, ExportRun } from "./types.ts";

type DomNode = {
  type: string;
  data?: string;
  name?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
};

export function normalizeExportText(raw: string): string {
  return String(raw ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Source stamps that are navigation UI on the publisher's page, not article text:
 * a date + "来源：… | 【大 中 小】 | 【打印】 【关闭】" bar, or any line carrying those controls.
 */
export function isBoilerplateText(raw: string): boolean {
  const t = normalizeExportText(raw);
  if (!t) return true;
  if (/【\s*打印\s*】|【\s*关闭\s*】|【\s*大\s*中\s*小\s*】/.test(t)) return true;
  if (/^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?\s*来源[：:]/.test(t)) return true;
  if (/^(打印|关闭|大\s*中\s*小)$/.test(t)) return true;
  return false;
}

function attrOf(node: DomNode, names: string[]): string | null {
  for (const n of names) {
    const v = node.attribs?.[n];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function inlineRuns($: cheerio.CheerioAPI, el: DomNode, style: Omit<ExportRun, "text"> = {}): ExportRun[] {
  const runs: ExportRun[] = [];
  const walk = (node: DomNode, st: Omit<ExportRun, "text">) => {
    if (node.type === "text") {
      const text = (node.data ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ");
      if (text) runs.push({ text, ...st });
      return;
    }
    if (node.type !== "tag") return;
    const tag = (node.name ?? "").toLowerCase();
    if (tag === "br") { runs.push({ text: " ", ...st }); return; }
    if (tag === "img") return;
    if (["script", "style", "noscript", "iframe", "svg", "canvas", "form", "button", "input", "select", "textarea", "audio", "object", "embed", "nav", "template"].includes(tag)) return;
    const next: Omit<ExportRun, "text"> = { ...st };
    if (tag === "strong" || tag === "b") next.bold = true;
    if (tag === "em" || tag === "i") next.italic = true;
    if (tag === "a") {
      const href = $(node as never).attr("href");
      if (href && /^https?:\/\//i.test(href)) next.link = href;
    }
    for (const child of (node.children ?? []) as DomNode[]) walk(child, next);
  };
  for (const child of (el.children ?? []) as DomNode[]) walk(child, { ...style });
  const merged: ExportRun[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && !!last.bold === !!r.bold && !!last.italic === !!r.italic && last.link === r.link) last.text += r.text;
    else merged.push({ ...r });
  }
  if (merged.length) {
    merged[0]!.text = merged[0]!.text.replace(/^\s+/, "");
    const tail = merged[merged.length - 1]!;
    tail.text = tail.text.replace(/\s+$/, "");
  }
  return merged.filter((r) => r.text.length > 0);
}

const SKIP_TAGS = new Set(["script", "style", "noscript", "iframe", "svg", "canvas", "form", "button", "input", "select", "textarea", "audio", "object", "embed", "nav", "template"]);

function imageBlock(el: DomNode, caption: string | null): Extract<ExportBlock, { kind: "image" }> | null {
  const src = attrOf(el, ["data-src", "data-original", "data-lazy-src", "data-actualsrc", "src", "data-url"]);
  let resolved = resolveImageSource(src);
  if (src && /^data:image\//i.test(src) && src.length < 1200) {
    const lazy = attrOf(el, ["data-src", "data-original", "data-lazy-src", "data-actualsrc"]);
    resolved = resolveImageSource(lazy) ?? resolved;
  }
  if (!resolved) return null;
  const alt = (attrOf(el, ["alt", "title"]) ?? caption ?? "").trim() || null;
  return { kind: "image", url: resolved, alt, caption };
}

function descendantImages(el: DomNode, caption: string | null): Array<Extract<ExportBlock, { kind: "image" }>> {
  const out: Array<Extract<ExportBlock, { kind: "image" }>> = [];
  const visit = (n: DomNode) => {
    if (n.type !== "tag") return;
    const tag = (n.name ?? "").toLowerCase();
    if (tag === "img") { const b = imageBlock(n, null); if (b) out.push({ ...b, caption }); return; }
    if (SKIP_TAGS.has(tag)) return;
    for (const c of (n.children ?? []) as DomNode[]) visit(c);
  };
  visit(el);
  return out;
}

/** Convert sanitised article HTML into ordered export blocks. Captions stay attached to the image above them. */
export function parseArticleHtml(html: string | null | undefined): ExportBlock[] {
  if (!html || !html.trim()) return [];
  const $ = cheerio.load('<div id="__export_root">' + html + "</div>", null, false);
  const blocks: ExportBlock[] = [];
  const walk = (container: DomNode) => {
    for (const el of (container.children ?? []) as DomNode[]) {
      if (el.type === "text") {
        const t = normalizeExportText(el.data ?? "");
        if (t) blocks.push({ kind: "paragraph", runs: [{ text: t }] });
        continue;
      }
      if (el.type !== "tag") continue;
      const tag = (el.name ?? "").toLowerCase();
      if (SKIP_TAGS.has(tag)) continue;
      const $el = $(el as never);
      if (tag === "p" || (tag === "div" && !el.children?.length)) {
        const imgs = descendantImages(el, null);
        const text = normalizeExportText($el.text());
        if (imgs.length && text.replace(/\s/g, "").length === 0) { blocks.push(...imgs); continue; }
        if (!text || isBoilerplateText(text)) continue;
        const prev = blocks[blocks.length - 1];
        if (prev && prev.kind === "image" && !prev.caption && text.length <= 130 && /^(图|表|Figure|Fig\.|Photo|Chart|Source)/i.test(text)) {
          prev.caption = text;
          continue;
        }
        blocks.push({ kind: "paragraph", runs: inlineRuns($, el) });
        if (imgs.length) blocks.push(...imgs);
      } else if (/^h[1-6]$/.test(tag)) {
        const t = normalizeExportText($el.text());
        if (t) blocks.push({ kind: "heading", text: t, level: Number(tag[1]) });
      } else if (tag === "ul" || tag === "ol") {
        $(el as never).children("li").each((j, li) => {
          const runs = inlineRuns($, li as unknown as DomNode);
          if (runs.length) blocks.push({ kind: "listItem", ordered: tag === "ol", index: j + 1, runs });
        });
      } else if (tag === "blockquote") {
        const t = normalizeExportText($el.text());
        if (t) blocks.push({ kind: "quote", text: t });
      } else if (tag === "figure") {
        const img = $el.find("img").first();
        const caption = normalizeExportText($el.find("figcaption").text()) || null;
        if (img.length) {
          const b = imageBlock(img[0] as unknown as DomNode, caption);
          if (b) blocks.push(b);
        } else if (caption) blocks.push({ kind: "paragraph", runs: [{ text: caption }] });
      } else if (tag === "hr") {
        blocks.push({ kind: "divider" });
      } else if (tag === "pre") {
        const t = $el.text().trim();
        if (t) blocks.push({ kind: "code", text: t });
      } else if (tag === "table") {
        $el.find("tr").each((_, tr) => {
          const cells = $(tr).children().toArray().map((c) => normalizeExportText($(c).text())).filter(Boolean);
          if (cells.length) blocks.push({ kind: "paragraph", runs: [{ text: cells.join("　｜　") }] });
        });
      } else if (el.children?.length) {
        walk(el);
      } else {
        const t = normalizeExportText($el.text());
        if (t && !isBoilerplateText(t)) blocks.push({ kind: "paragraph", runs: [{ text: t }] });
      }
    }
  };
  walk($("#__export_root")[0] as unknown as DomNode);
  return blocks;
}
