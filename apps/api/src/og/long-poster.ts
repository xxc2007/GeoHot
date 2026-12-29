// Full-article share poster: a long PNG (1080px wide, as tall as the article needs) carrying everything the
// detail page shows for the current language — title, meta, AI digest/score, the full body with headings,
// lists, quotes, code, tables and images, the source line, QR code and brand.
//
// Why server-side, tiled:
//  · The page already renders this exact content from the publication read layer; the poster reuses the same
//    projection (title/summary/body language + readingMode) so a summary-only item never pretends to have a
//    body, and Chinese/English pages share one pipeline.
//  · Production API has MemoryMax=320 MB on a 891 MB reader node. A 1080×25 000 RGB image is ~80 MB raw plus
//    sharp's canvas, so the poster is laid out as independent satori tiles (each ≤ ~2 600 px), rasterised one
//    at a time, then streamed into one PNG by ./png.ts — peak memory stays at one tile.
//  · Output is cached on disk by a hash of the whole data object (so a withdrawn/corrected article never
//    serves its old poster) and rendered behind the existing single-slot ogRenderCapacity gate.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import satori from "satori";
import sharp from "sharp";
import { renderSVG } from "uqr";
import { SITE, SITE_EN, withSubject } from "@aihot/industry/site";
import { CATEGORY_LABELS, CATEGORY_LABELS_EN } from "@aihot/contracts/taxonomy";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { hasChineseCopy } from "@aihot/contracts/copy";
import type { SiteItemDetail, SiteLang } from "@aihot/contracts/site";
import { config } from "@aihot/backend/config";
import { strictEnglish } from "@aihot/backend/publication/english-policy";
import { produceImage } from "@aihot/backend/media/images";
import {
  countTextLines,
  estimateBlockHeight,
  extractPosterBlocks,
  packLayoutItems,
  resolveImageSource,
  type ImageBox,
  type LayoutItem,
  type PosterBlock,
  type PosterTypography,
} from "@aihot/backend/publication/poster-content";
import { clampToBox, fonts, geoBand, geoMarker, h, textWidthPx, wordmark, SITE_HOST, type Node } from "./render.ts";
import { ogRenderCapacity } from "./capacity.ts";
import { encodePngFromRgb } from "./png.ts";

export const LONG_POSTER_TEMPLATE_VERSION = "long-poster-2026-12-28.4";
export const LONG_POSTER_WIDTH = 1080;
/** Height cap for one PNG. Keeps every phone browser able to decode the saved image; above this the poster
 *  stops at an item boundary and states how much was shown + how to read the rest. */
export const LONG_POSTER_MAX_HEIGHT = 30000;
const PAD_X = 72;
const CONTENT_W = LONG_POSTER_WIDTH - PAD_X * 2;
const TILE_MAX_HEIGHT = 2500;
const FOOTER_ESTIMATE = 470;
const HEIGHT_SAFETY = 260;
const MAX_IMAGES = 12;
const IMAGE_TIMEOUT_MS = 10000;
const BODY_INK = "#2c3a3d";

// Same editorial tokens as the 1200×630 OG cards (apps/api/src/og/render.ts).
const BG = "#f4f5f2";
const INK = "#152224";
const MUTED = "#667679";
const FAINT = "#8b999c";
const ACCENT = "#176b75";
const ACCENT_SOFT = "#e6efee";
const LINE = "#d5dcd9";
const CARD = "#ffffff";
const WARN_BG = "#fbf4e6";
const WARN_BORDER = "#ead8b4";
const WARN_INK = "#6b5122";
const CACHE_DIR = path.join(config.dataDir, "ogcache");

export interface LongPosterExtraImage {
  url: string;
  alt: string | null;
}

export interface LongPosterData {
  id: string;
  lang: SiteLang;
  /** QR target: the article page in the same language. */
  url: string;
  title: string;
  originalTitle: string | null;
  kicker: string;
  date: string;
  published: string;
  source: string;
  author: string | null;
  summary: string | null;
  summaryTag: string;
  reason: string | null;
  score: number | null;
  selected: boolean;
  readingMode: "full" | "summary-licence";
  bodyLabel: string | null;
  /** Whitelisted body HTML for the page's reading language; null for summary-licence items. */
  bodyHtml: string | null;
  summaryOnlyNotice: string | null;
  tags: string[];
  topics: string[];
  extraImages: LongPosterExtraImage[];
  quotedText: string | null;
}

interface PosterLabels {
  summaryOnlyTag: string;
  digestTag: string;
  summaryOnlyChinese: string;
  digestChinese: string;
  summaryOnlyNotice: string;
  reason: string;
  bodyPlain: string;
  bodyOriginal: string;
  bodyAiTranslation: string;
  source: string;
  published: string;
  selected: string;
  scoreLabel: string;
  scanTitle: string;
  scanSub: string;
  brandLine: string;
  imageFailed: string;
  moreImages: (n: number) => string;
  longNotice: (total: number, shown: number) => string;
  quotedTitle: string;
  mediaLabel: string;
  topicsLabel: string;
  fallbackTitle: string;
  fallbackNotice: string;
  fallbackSummaryNotice: string;
}

function labelsFor(lang: SiteLang): PosterLabels {
  if (lang === "en") {
    return {
      summaryOnlyTag: "Summary",
      digestTag: "AI digest",
      summaryOnlyChinese: "Summary, in Chinese",
      digestChinese: "AI digest, in Chinese",
      summaryOnlyNotice: "This item has no full text on this site: the source allows a summary only. The title, digest and source details stay visible — read the original for the full content.",
      reason: "Why we picked this",
      bodyPlain: "Body",
      bodyOriginal: "Body · original",
      bodyAiTranslation: "Body · AI translation",
      source: "Source",
      published: "Published",
      selected: "Selected",
      scoreLabel: "AI score",
      scanTitle: "Scan the QR code",
      scanSub: "Read the full article and original link",
      brandLine: `${SITE.name} · ${SITE_EN.tagline}`,
      imageFailed: "Image unavailable",
      moreImages: (n) => `${n} more ${n === 1 ? "image is" : "images are"} not included in this poster — scan the QR code at the end to see everything.`,
      longNotice: (total, shown) => `Long read: about ${total.toLocaleString("en-US")} characters in total; this poster shows the first ${shown.toLocaleString("en-US")} characters. Scan the QR code at the end to read the rest.`,
      quotedTitle: "Quoted post",
      mediaLabel: "Media",
      topicsLabel: "Topics",
      fallbackTitle: "Chinese-language item",
      fallbackNotice: "This item has no English edition yet. Its source text is in Chinese — open the original to read it; this page does not present Chinese copy as English.",
      fallbackSummaryNotice: "This item has no English summary yet. The summary is in Chinese — open the original to read it; this page does not present Chinese copy as English.",
    };
  }
  return {
    summaryOnlyTag: "摘要",
    digestTag: "AI 导读",
    summaryOnlyChinese: "摘要",
    digestChinese: "AI 导读",
    summaryOnlyNotice: "这一条不提供站内全文：来源仅准摘要。标题、导读与来源信息保持可见，完整内容请阅读原文。",
    reason: "推荐理由",
    bodyPlain: "正文",
    bodyOriginal: "正文 · 原文",
    bodyAiTranslation: "正文 · AI 翻译",
    source: "来源",
    published: "发布时间",
    selected: "精选",
    scoreLabel: "AI 评分",
    scanTitle: "长按识别二维码",
    scanSub: "阅读全文、中文译文与原文链接",
    brandLine: `${SITE.name} · ${SITE.tagline}`,
    imageFailed: "图片无法加载",
    moreImages: (n) => `本文另有 ${n} 张图片未收入长图，请长按识别文末二维码查看完整内容。`,
    longNotice: (total, shown) => `内容较长：全文约 ${total} 字，本图已展示前 ${shown} 字；其余内容请长按识别文末二维码阅读全文。`,
    quotedTitle: "引用帖子",
    mediaLabel: "配图",
    topicsLabel: "主题",
    fallbackTitle: "中文条目",
    fallbackNotice: "",
    fallbackSummaryNotice: "",
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Build the poster input from the same SiteItemDetail the page renders. Mirrors item.tsx's language choices. */
export function buildLongPosterData(item: SiteItemDetail, lang: SiteLang, baseUrl: string = config.siteUrl): LongPosterData {
  const L = labelsFor(lang);
  const strictEn = lang === "en" && strictEnglish();
  const summaryInChinese = !!item.summary && hasChineseCopy(item.summary);
  const englishFallback = strictEn && (item.textLocale !== "en" || hasChineseCopy(item.title) || summaryInChinese);
  const originalTitle = item.originalTitle && item.originalTitle !== item.title ? item.originalTitle : null;
  const displayTitle = strictEn && hasChineseCopy(item.title)
    ? (originalTitle && !hasChineseCopy(originalTitle) ? originalTitle : L.fallbackTitle)
    : item.title;
  const displaySummary = englishFallback && summaryInChinese ? null : item.summary;
  const summaryOnly = item.readingMode !== "full";
  const bodyHtml = summaryOnly
    ? null
    : item.bodyLanguage === "zh"
      ? item.body?.zh ?? null
      : item.bodyLanguage === "en"
        ? item.body?.en ?? null
        : item.body?.original ?? null;
  // Same label rules as routes/item.tsx.
  const bodyLabel = !item.body || summaryOnly
    ? null
    : item.body.zhKind === null
      ? L.bodyOriginal
      : item.bodyLanguage === "zh" && item.body.zhKind === "translation"
        ? L.bodyAiTranslation
        : item.bodyLanguage === "original" && item.hasTranslation
          ? L.bodyOriginal
          : L.bodyPlain;
  const summaryTag = summaryOnly
    ? (lang === "en" && summaryInChinese ? L.summaryOnlyChinese : L.summaryOnlyTag)
    : (lang === "en" && summaryInChinese ? L.digestChinese : L.digestTag);
  const isX = item.channel === "x" && !!item.x;
  const sourceName = item.source.name.replace(/（[^）]*）\s*$/, "");
  const displaySource = englishFallback ? hostOf(item.links.original) : isX ? item.x!.authorName : sourceName;
  const author = englishFallback ? null : isX ? `@${item.x!.handle} · X` : item.author;
  const publishedIso = item.publishedAt ?? item.discoveredAt ?? item.timelineAt;
  const extraImages: LongPosterExtraImage[] = [];
  const pushMedia = (media: Array<{ kind: string; url: string; fullUrl?: string; poster: string | null; alt: string | null }> | undefined) => {
    for (const m of media ?? []) {
      // MediaView URLs are already signed /api/img-proxy paths; the poster loader needs the original URL.
      const raw = m.kind === "image" ? (m.fullUrl ?? m.url) : m.poster;
      const url = resolveImageSource(raw);
      if (url) extraImages.push({ url, alt: m.alt });
    }
  };
  pushMedia(item.media);
  if (isX) pushMedia(item.x!.media);
  const quoted = isX ? item.x!.quoted : null;
  const quotedText = quoted
    ? (lang === "en"
      ? (quoted.translation && quoted.translationLocale === "en" && !hasChineseCopy(quoted.translation) ? quoted.translation : (quoted.text && !hasChineseCopy(quoted.text) ? quoted.text : null))
      : quoted.translation ?? quoted.text)
    : null;
  const category = item.category
    ? (lang === "en" ? CATEGORY_LABELS_EN[item.category] ?? "Update" : CATEGORY_LABELS[item.category] ?? item.category)
    : (lang === "en" ? "Update" : withSubject("动态"));
  return {
    id: item.id,
    lang,
    url: `${baseUrl.replace(/\/+$/, "")}${lang === "en" ? "/en" : ""}/items/${item.id}`,
    title: displayTitle,
    originalTitle: englishFallback ? null : originalTitle,
    kicker: category,
    date: beijingDate(item.timelineAt ?? publishedIso),
    published: `${beijingDate(publishedIso)} ${beijingTime(publishedIso)}`,
    source: displaySource,
    author,
    summary: displaySummary,
    summaryTag,
    reason: !summaryOnly && !englishFallback ? item.reason : null,
    score: item.score === null ? null : Math.round(Number(item.score)),
    selected: item.selected,
    readingMode: summaryOnly ? "summary-licence" : "full",
    bodyLabel,
    bodyHtml,
    summaryOnlyNotice: summaryOnly
      ? (englishFallback ? (summaryInChinese ? L.fallbackSummaryNotice : L.fallbackNotice) : L.summaryOnlyNotice)
      : null,
    tags: englishFallback ? [] : item.tags.slice(0, 12),
    topics: englishFallback ? [] : (item.topics ?? []).filter((t) => lang !== "en" || !hasChineseCopy(t.name)).slice(0, 6).map((t) => t.name),
    extraImages,
    quotedText,
  };
}

export function typographyFor(bodyChars: number): PosterTypography {
  const fontSize = bodyChars > 16000 ? 26 : bodyChars > 8000 ? 28 : bodyChars > 3000 ? 31 : 34;
  const lineHeight = bodyChars > 16000 ? 1.64 : bodyChars > 8000 ? 1.68 : bodyChars > 3000 ? 1.72 : 1.78;
  const gap = bodyChars > 16000 ? 12 : bodyChars > 8000 ? 15 : bodyChars > 3000 ? 18 : 22;
  return { fontSize, lineHeight, gap, headingScale: 1.2, headingLineHeight: 1.4, contentWidth: CONTENT_W };
}

export interface ResolvedImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface LongPosterRenderOptions {
  loadImage?: (url: string) => Promise<ResolvedImage | null>;
  /** Override the disk cache directory; null disables the cache (tests). */
  cacheDir?: string | null;
  /** Override the canvas height cap in pixels (tests); defaults to LONG_POSTER_MAX_HEIGHT. */
  maxHeight?: number;
}

export interface LongPosterResult {
  png: Buffer;
  etag: string;
  width: number;
  height: number;
  /** False when the article was too tall for the canvas cap and the poster states how much it shows. */
  complete: boolean;
}

async function defaultLoadImage(url: string): Promise<ResolvedImage | null> {
  try {
    let body: Buffer;
    if (url.startsWith("data:")) {
      const m = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(url);
      if (!m) return null;
      body = Buffer.from(m[1]!, "base64");
    } else {
      const res = await produceImage(url, "full");
      body = res.body;
    }
    const { data, info } = await sharp(body, { failOn: "none", limitInputPixels: 60_000_000 })
      .rotate()
      .resize({ width: CONTENT_W, withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height) return null;
    return { dataUrl: `data:image/jpeg;base64,${data.toString("base64")}`, width: info.width, height: info.height };
  } catch {
    return null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    const done = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(done, () => done(fallback));
  });
}

export function fitImageBox(width: number, height: number): ImageBox {
  if (!(width > 0) || !(height > 0)) return { width: CONTENT_W, height: 132 };
  let w = Math.min(width, CONTENT_W);
  let hh = (height * w) / width;
  if (hh > 1400) {
    hh = 1400;
    w = (width * 1400) / height;
  }
  return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(hh)) };
}

function textStyle(fontSize: number, lineHeight: number, color: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { display: "flex", fontSize, lineHeight, color, whiteSpace: "pre-wrap", wordBreak: "break-all", ...extra };
}

/** Render each explicit line as its own row: satori's text renderer collapses "\n" into a space even with
 *  white-space: pre-wrap, which would silently join <br>/code lines. Wrapping still happens inside a row. */
function textLines(text: string, lineStyle: Record<string, unknown>, wrapper: Record<string, unknown> = {}): Node {
  const lines = text.split("\n");
  return h(
    "div",
    { display: "flex", flexDirection: "column", ...wrapper },
    lines.map((line) => h("div", { display: "flex", ...lineStyle }, line.length ? line : " ")),
  );
}

function bodyCharsOf(block: PosterBlock): number {
  return "text" in block ? block.text.length : 0;
}

interface FlowPayload {
  node: Node;
  bodyChars: number;
}
type FlowItem = LayoutItem<FlowPayload> & { payload: FlowPayload };

function flowItem(node: Node, height: number, bodyChars = 0, text = ""): FlowItem {
  return { block: { kind: "paragraph", text }, height, payload: { node, bodyChars } };
}

function noticeNode(text: string, tone: "neutral" | "warn", gap: number): Node {
  const warn = tone === "warn";
  return textLines(text, { fontSize: 28, lineHeight: 1.7, fontWeight: 400, color: warn ? WARN_INK : "#445256", whiteSpace: "pre-wrap", wordBreak: "break-all" }, {
    padding: "24px 28px",
    borderRadius: 22,
    backgroundColor: warn ? WARN_BG : "#eef1f1",
    border: `1px solid ${warn ? WARN_BORDER : LINE}`,
    marginBottom: gap * 1.2,
  });
}

function noticeHeight(text: string, gap: number): number {
  return 48 + countTextLines(text, 28, CONTENT_W - 56) * 28 * 1.7 + gap * 1.2;
}

/**
 * Pick a header title size that fills whole lines instead of leaving a one-character widow. The left
 * column is 802 px wide; prefer the largest size that fits in two estimated lines, then three, then
 * fall back to 38 px so very long headlines stay inside the header rather than pushing the body down.
 */
export function headerTitlePlan(rawTitle: string): { size: number; title: string } {
  const title = rawTitle.replace(/\s+/g, " ").trim();
  const em = textWidthPx(title, 1);
  const maxWidth = LONG_POSTER_WIDTH - 156 - PAD_X - 50;
  for (let size = 70; size >= 44; size -= 4) {
    if (em * size <= maxWidth * 0.96 * 2) return { size, title };
  }
  for (let size = 52; size >= 38; size -= 4) {
    if (em * size <= maxWidth * 0.96 * 3) return { size, title };
  }
  return { size: 38, title };
}

function headerNode(data: LongPosterData, L: PosterLabels): Node {
  const { size: titleSize } = headerTitlePlan(data.title);
  const metaParts = [`${L.source}：${data.source}`, `${L.published} ${data.published}`];
  // Do not repeat an author/outlet that the source label already names (e.g. source "CGTN · 世界" + author "CGTN").
  // A paper's author list can run to many names; keep it on one clamped line so it never crowds the header.
  const author = data.author?.trim();
  const authorLine = author && !data.source.includes(author)
    ? `${data.lang === "en" ? "By" : "作者"}：${clampToBox(author, 24, LONG_POSTER_WIDTH - 156 - PAD_X - 50, 1)}`
    : null;
  // Same rule as the OG cards: a score lives in the right-hand brand band and the section label sits
  // above the headline; without a score the band carries the section label itself.
  const bandBadge = data.score !== null
    ? {
        value: String(data.score),
        label: data.selected ? (data.lang === "en" ? "Selected" : "精选评分") : (data.lang === "en" ? "AI score" : "AI 评分"),
      }
    : null;
  const metaLine = metaParts.join(" · ");
  return h(
    "div",
    { width: LONG_POSTER_WIDTH, display: "flex", flexDirection: "row", alignItems: "stretch", backgroundColor: BG, fontFamily: "Noto Sans SC", color: INK },
    [
      h("div", { display: "flex", flexDirection: "column", flex: 1, padding: `68px 50px 34px ${PAD_X}px` }, [
        h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
          wordmark(44, INK, ACCENT),
          h("div", { display: "flex", fontSize: 26, color: MUTED }, data.date),
        ]),
        bandBadge
          ? h("div", { display: "flex", alignItems: "center", marginTop: 50 }, [
              h("div", { width: 12, height: 12, borderRadius: 999, backgroundColor: ACCENT, marginRight: 16 }),
              h("div", { display: "flex", fontSize: 30, fontWeight: 700, color: ACCENT, letterSpacing: 1 }, data.kicker),
            ])
          : null,
        h("div", { display: "flex", marginTop: bandBadge ? 26 : 56, fontSize: titleSize, fontWeight: 700, lineHeight: 1.28, color: INK, letterSpacing: titleSize >= 60 ? -0.6 : -0.3, whiteSpace: "pre-wrap" }, data.title),
        data.originalTitle
          ? h("div", { display: "flex", marginTop: 22, fontSize: 28, lineHeight: 1.5, color: "#778588", whiteSpace: "pre-wrap" }, data.originalTitle)
          : null,
        h("div", { display: "flex", marginTop: 30, fontSize: 26, lineHeight: 1.6, color: MUTED, whiteSpace: "pre-wrap" }, metaLine),
        authorLine
          ? h("div", { display: "flex", marginTop: 8, fontSize: 24, lineHeight: 1.5, color: MUTED, whiteSpace: "pre-wrap" }, authorLine)
          : null,
      ].filter(Boolean)),
      geoBand({ width: 156, color: ACCENT, kicker: data.kicker, badge: bandBadge, padding: "64px 0 46px" }),
    ],
  );
}

function blockNode(
  block: PosterBlock,
  typo: PosterTypography,
  resolved: Map<string, ResolvedImage | null>,
  boxes: Map<string, ImageBox | null>,
  L: PosterLabels,
): Node {
  const F = typo.fontSize;
  const gap = typo.gap;
  switch (block.kind) {
    case "heading": {
      const size = Math.round(F * typo.headingScale * (block.level <= 2 ? 1.08 : block.level === 3 ? 1 : 0.92));
      return textLines(block.text, { fontSize: size, fontWeight: 700, lineHeight: typo.headingLineHeight, color: INK, whiteSpace: "pre-wrap", wordBreak: "break-all" }, { marginTop: gap * 0.45, marginBottom: gap * 0.9 });
    }
    case "paragraph":
      return textLines(block.text, textStyle(F, typo.lineHeight, BODY_INK), { marginBottom: gap });
    case "listItem": {
      const padLeft = Math.min(3, Math.max(0, block.depth)) * 26;
      return h("div", { display: "flex", alignItems: "flex-start", paddingLeft: padLeft, marginBottom: gap * 0.65 }, [
        h("div", { display: "flex", width: 34, flexShrink: 0, fontSize: F, lineHeight: 1.68, fontWeight: 700, color: ACCENT }, block.marker),
        textLines(block.text, textStyle(F, 1.68, BODY_INK), { flex: 1 }),
      ]);
    }
    case "quote":
      return textLines(block.text, textStyle(F * 0.94, 1.68, "#3b4a4e"), {
        borderLeft: `6px solid ${ACCENT}`,
        padding: "14px 22px",
        borderRadius: 12,
        backgroundColor: "#eaf1f0",
        marginBottom: gap,
      });
    case "code":
      return textLines(block.text, textStyle(F * 0.8, 1.6, "#243238"), {
        padding: "18px 22px",
        borderRadius: 16,
        backgroundColor: "#e7edec",
        marginBottom: gap,
      });
    case "image": {
      const img = resolved.get(block.url) ?? null;
      const box = boxes.get(block.url) ?? null;
      if (!img || !box) {
        return h("div", { display: "flex", flexDirection: "column", alignItems: "center", marginBottom: gap + 16 }, [
          h("div", { display: "flex", alignItems: "center", justifyContent: "center", width: CONTENT_W, height: 120, borderRadius: 18, border: `2px solid ${LINE}`, backgroundColor: "#f0f3f3", padding: "0 24px", fontSize: 24, color: FAINT, textAlign: "center", whiteSpace: "pre-wrap", wordBreak: "break-all" }, `[${L.imageFailed}]${block.alt ? ` ${block.alt}` : ""}`),
        ]);
      }
      return h("div", { display: "flex", flexDirection: "column", alignItems: "center", marginBottom: gap + 16 }, [
        h("img", { width: box.width, height: box.height, borderRadius: 16, objectFit: "contain", backgroundColor: "#ffffff" }, undefined, { src: img.dataUrl, width: box.width, height: box.height }),
        block.alt ? h("div", { display: "flex", marginTop: 10, fontSize: 24, lineHeight: 1.5, color: MUTED, textAlign: "center", whiteSpace: "pre-wrap", wordBreak: "break-all" }, block.alt) : null,
      ].filter(Boolean));
    }
    case "divider":
      return h("div", { display: "flex", flexDirection: "column", justifyContent: "center", height: 46, marginBottom: 0 }, [
        h("div", { display: "flex", height: 2, backgroundColor: LINE }),
      ]);
  }
}

function footerTile(data: LongPosterData, L: PosterLabels): Node {
  const qr = `data:image/svg+xml;base64,${Buffer.from(renderSVG(data.url, { border: 0, ecc: "M", blackColor: INK, whiteColor: "#ffffff" })).toString("base64")}`;
  return h(
    "div",
    { width: LONG_POSTER_WIDTH, display: "flex", flexDirection: "column", padding: `26px ${PAD_X}px 72px`, backgroundColor: BG, fontFamily: "Noto Sans SC", color: INK },
    [
      h("div", { display: "flex", alignItems: "center", padding: "36px 40px", borderRadius: 32, backgroundColor: CARD, border: `1px solid ${LINE}` }, [
        h("img", { width: 220, height: 220 }, undefined, { src: qr, width: 220, height: 220 }),
        h("div", { display: "flex", flexDirection: "column", marginLeft: 44, flex: 1 }, [
          h("div", { display: "flex", alignItems: "center" }, [
            geoMarker(28, ACCENT),
            h("div", { display: "flex", marginLeft: 14, fontSize: 38, fontWeight: 700, color: INK, lineHeight: 1.3 }, L.scanTitle),
          ]),
          h("div", { display: "flex", marginTop: 14, fontSize: 28, lineHeight: 1.5, color: MUTED, whiteSpace: "pre-wrap", wordBreak: "break-all" }, L.scanSub),
          h("div", { display: "flex", marginTop: 22, fontSize: 28, fontWeight: 700, color: ACCENT }, SITE_HOST),
        ]),
      ]),
      h("div", { display: "flex", justifyContent: "center", marginTop: 30, fontSize: 24, color: "#98a4a7" }, L.brandLine),
    ],
  );
}

function tileNode(items: FlowItem[]): Node {
  return h(
    "div",
    { width: LONG_POSTER_WIDTH, display: "flex", flexDirection: "column", padding: `0 ${PAD_X}px`, backgroundColor: BG, fontFamily: "Noto Sans SC", color: INK },
    items.map((it) => it.payload.node),
  );
}

async function rasterizeTile(node: Node): Promise<{ png: Buffer; height: number }> {
  const svg = await satori(node as never, { width: LONG_POSTER_WIDTH, fonts: await fonts() });
  const { data, info } = await sharp(Buffer.from(svg), { limitInputPixels: 120_000_000 })
    .flatten({ background: BG })
    .removeAlpha()
    .png({ compressionLevel: 6, adaptiveFiltering: false })
    .toBuffer({ resolveWithObject: true });
  if (info.width !== LONG_POSTER_WIDTH || !info.height) throw new Error(`poster tile rendered ${info.width}×${info.height}`);
  return { png: data, height: info.height };
}

interface BuiltPoster {
  png: Buffer;
  height: number;
  complete: boolean;
}

async function buildPoster(data: LongPosterData, options: LongPosterRenderOptions): Promise<BuiltPoster> {
  const L = labelsFor(data.lang);
  const loadImage = options.loadImage ?? defaultLoadImage;

  // 1. Extract blocks and collect every image (body images in order, then the page's media gallery).
  const blocks: PosterBlock[] = data.bodyHtml && data.readingMode === "full" ? extractPosterBlocks(data.bodyHtml) : [];
  const orderedImages: string[] = [];
  for (const b of blocks) if (b.kind === "image" && !orderedImages.includes(b.url)) orderedImages.push(b.url);
  for (const e of data.extraImages) if (!orderedImages.includes(e.url)) orderedImages.push(e.url);
  const allowed = orderedImages.slice(0, MAX_IMAGES);
  const dropped = new Set(orderedImages.slice(MAX_IMAGES));

  const resolved = new Map<string, ResolvedImage | null>();
  const results = await Promise.all(allowed.map(async (url) => [url, await withTimeout(loadImage(url), IMAGE_TIMEOUT_MS, null)] as const));
  for (const [url, img] of results) resolved.set(url, img);
  const boxes = new Map<string, ImageBox | null>();
  for (const url of orderedImages) {
    const img = resolved.get(url) ?? null;
    boxes.set(url, img ? fitImageBox(img.width, img.height) : null);
  }

  const bodyChars = blocks.reduce((n, b) => n + bodyCharsOf(b), 0);
  const typo = typographyFor(bodyChars);
  const gap = typo.gap;

  // 2. Flow items (everything between the header tile and the footer tile).
  const items: FlowItem[] = [];
  if (data.summary) {
    const size = typo.fontSize >= 31 ? 34 : 30;
    const lines = countTextLines(data.summary, size, CONTENT_W - 72);
    const height = 64 + 34 + 14 + lines * size * 1.74 + gap * 1.5;
    const node = h("div", { display: "flex", flexDirection: "column", padding: "32px 36px", borderRadius: 28, backgroundColor: CARD, border: `1px solid ${LINE}`, marginBottom: gap * 1.5 }, [
      h("div", { display: "flex", fontSize: 26, fontWeight: 700, color: ACCENT, marginBottom: 14, whiteSpace: "pre-wrap", wordBreak: "break-all" }, data.summaryTag),
      textLines(data.summary, textStyle(size, 1.74, INK)),
    ]);
    items.push(flowItem(node, height, 0, data.summary));
  }
  if (data.reason) {
    const lines = countTextLines(data.reason, 30, CONTENT_W - 72);
    const height = 60 + 32 + 12 + lines * 30 * 1.72 + gap * 1.5;
    const node = h("div", { display: "flex", flexDirection: "column", padding: "30px 36px", borderRadius: 26, backgroundColor: ACCENT_SOFT, border: `1px solid ${LINE}`, marginBottom: gap * 1.5 }, [
      h("div", { display: "flex", fontSize: 26, fontWeight: 700, color: "#3c5e61", marginBottom: 12 }, L.reason),
      textLines(data.reason, textStyle(30, 1.72, "#2f4044")),
    ]);
    items.push(flowItem(node, height, 0, data.reason));
  }
  if (data.summaryOnlyNotice) {
    items.push(flowItem(noticeNode(data.summaryOnlyNotice, "neutral", gap), noticeHeight(data.summaryOnlyNotice, gap)));
  }

  let bodyTextAll = 0;
  const bodyBlocksForCount = blocks.filter((b) => !(b.kind === "image" && dropped.has(b.url)));
  if (bodyBlocksForCount.length) {
    bodyTextAll = bodyBlocksForCount.reduce((n, b) => n + bodyCharsOf(b), 0);
    if (data.bodyLabel) {
      const node = h("div", { display: "flex", alignItems: "center", marginTop: 4, marginBottom: 18 }, [
        h("div", { width: 10, height: 28, borderRadius: 4, backgroundColor: ACCENT, marginRight: 14 }),
        h("div", { display: "flex", fontSize: 30, fontWeight: 700, color: INK }, data.bodyLabel),
      ]);
      items.push(flowItem(node, 78));
    }
    for (const block of bodyBlocksForCount) {
      if (block.kind === "image" && dropped.has(block.url)) continue;
      const hgt = estimateBlockHeight(block, typo, boxes);
      // A failed image placeholder is a little shorter than the 132px estimate; keep the estimate (safe).
      items.push(flowItem(blockNode(block, typo, resolved, boxes, L), hgt, bodyCharsOf(block)));
    }
  }
  // Extra media not already in the body (X posts, video stills).
  const bodyImageUrls = new Set(blocks.filter((b) => b.kind === "image").map((b) => (b.kind === "image" ? b.url : "")));
  const extraBlocks: PosterBlock[] = data.extraImages
    .filter((e) => !bodyImageUrls.has(e.url) && !dropped.has(e.url))
    .map((e) => ({ kind: "image" as const, url: e.url, alt: e.alt }));
  if (extraBlocks.length) {
    if (data.bodyLabel) {
      const node = h("div", { display: "flex", alignItems: "center", marginTop: 4, marginBottom: 18 }, [
        h("div", { width: 10, height: 28, borderRadius: 4, backgroundColor: ACCENT, marginRight: 14 }),
        h("div", { display: "flex", fontSize: 30, fontWeight: 700, color: INK }, L.mediaLabel),
      ]);
      items.push(flowItem(node, 78));
    }
    for (const block of extraBlocks) {
      items.push(flowItem(blockNode(block, typo, resolved, boxes, L), estimateBlockHeight(block, typo, boxes), 0));
    }
  }
  if (data.quotedText) {
    const qlines = countTextLines(data.quotedText, 30, CONTENT_W - 120);
    const qh = 60 + 36 + 12 + qlines * 30 * 1.68 + gap * 1.4;
    const qnode = h("div", { display: "flex", flexDirection: "column", padding: "28px 32px", borderRadius: 22, border: `1px solid ${LINE}`, backgroundColor: "#f0f4f4", marginBottom: gap * 1.4 }, [
      h("div", { display: "flex", fontSize: 24, fontWeight: 700, color: MUTED, marginBottom: 12 }, L.quotedTitle),
      textLines(data.quotedText, textStyle(30, 1.68, "#334246")),
    ]);
    items.push(flowItem(qnode, qh));
  }
  if (data.topics.length || data.tags.length) {
    const lines: string[] = [];
    if (data.topics.length) lines.push(`${L.topicsLabel} ${data.topics.join(" · ")}`);
    if (data.tags.length) lines.push(data.tags.map((t) => `#${t}`).join(" "));
    const text = lines.join("\n");
    const th = countTextLines(text, 24, CONTENT_W) * 24 * 1.6 + 16 + gap;
    const tnode = textLines(text, textStyle(24, 1.6, MUTED), { marginBottom: gap, marginTop: 6 });
    items.push(flowItem(tnode, th, 0, text));
  }
  if (dropped.size > 0) {
    const text = L.moreImages(dropped.size);
    items.push(flowItem(noticeNode(text, "neutral", gap), noticeHeight(text, gap)));
  }

  // 3. Header tile first: its real pixel height decides the remaining body budget.
  const header = await rasterizeTile(headerNode(data, L));
  const footerEstimate = FOOTER_ESTIMATE;
  const cap = options.maxHeight ?? LONG_POSTER_MAX_HEIGHT;
  const totalBudget = Math.max(800, cap - header.height - footerEstimate - HEIGHT_SAFETY);
  const packed = packLayoutItems(items, { tileMaxHeight: TILE_MAX_HEIGHT, totalBudget });

  const tileItems: FlowItem[][] = (packed.tiles as FlowItem[][]).filter((t) => t.length > 0);
  let complete = !packed.truncated;
  if (packed.truncated) {
    const shownChars = tileItems.flat().reduce((n, it) => n + it.payload.bodyChars, 0);
    const totalChars = items.reduce((n, it) => n + it.payload.bodyChars, 0);
    const text = L.longNotice(Math.max(totalChars, bodyTextAll), shownChars);
    const nh = noticeHeight(text, gap);
    const notice = flowItem(noticeNode(text, "warn", gap), nh);
    const last = tileItems[tileItems.length - 1];
    const lastHeight = last ? last.reduce((n, it) => n + it.height, 0) : 0;
    if (last && lastHeight + nh <= TILE_MAX_HEIGHT) last.push(notice);
    else tileItems.push([notice]);
  }

  // 4. Rasterise tiles one at a time, then stream them into one PNG.
  const tiles: Array<{ png: Buffer; height: number }> = [header];
  for (const list of tileItems) tiles.push(await rasterizeTile(tileNode(list)));
  tiles.push(await rasterizeTile(footerTile(data, L)));
  const totalHeight = tiles.reduce((n, t) => n + t.height, 0);
  const png = await encodePngFromRgb(
    LONG_POSTER_WIDTH,
    totalHeight,
    (async function* () {
      for (const tile of tiles) {
        const { data: raw, info } = await sharp(tile.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        if (info.width !== LONG_POSTER_WIDTH || info.channels !== 3) throw new Error("tile decode mismatch");
        yield raw;
      }
    })(),
  );
  return { png, height: totalHeight, complete };
}

export function longPosterEtag(data: LongPosterData): string {
  return createHash("sha256").update(LONG_POSTER_TEMPLATE_VERSION).update(SITE.name).update(SITE_HOST).update(JSON.stringify(data)).digest("hex").slice(0, 24);
}

const inflight = new Map<string, Promise<LongPosterResult>>();

/** Full-length poster PNG for an article, from the disk cache when this exact input was rendered before. */
export function renderLongPoster(data: LongPosterData, options: LongPosterRenderOptions = {}): Promise<LongPosterResult> {
  const etag = longPosterEtag(data);
  let job = inflight.get(etag);
  if (!job) {
    job = renderWithCache(data, etag, options).finally(() => inflight.delete(etag));
    inflight.set(etag, job);
  }
  return job;
}

function readPngSize(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  if (png.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

async function renderWithCache(data: LongPosterData, etag: string, options: LongPosterRenderOptions): Promise<LongPosterResult> {
  const dir = options.cacheDir === undefined ? CACHE_DIR : options.cacheDir;
  const file = dir ? path.join(dir, `long-poster-${etag}.png`) : null;
  if (file) {
    try {
      const png = await readFile(file);
      const size = readPngSize(png);
      if (size) {
        const meta = await readFile(`${file}.json`, "utf8").then((t) => JSON.parse(t) as { complete?: boolean }).catch(() => null);
        return { png, etag, width: size.width, height: size.height, complete: meta?.complete !== false };
      }
    } catch {
      // not cached yet
    }
  }
  return ogRenderCapacity.run(async () => {
    const built = await buildPoster(data, options);
    if (file && dir) {
      await mkdir(dir, { recursive: true });
      const stamp = `${process.pid}.${randomUUID()}`;
      const tmpPng = `${file}.${stamp}.tmp`;
      const tmpJson = `${file}.json.${stamp}.tmp`;
      await writeFile(tmpPng, built.png);
      await writeFile(tmpJson, JSON.stringify({ complete: built.complete, height: built.height }));
      await rename(tmpPng, file);
      await rename(tmpJson, `${file}.json`);
    }
    return { png: built.png, etag, width: LONG_POSTER_WIDTH, height: built.height, complete: built.complete };
  });
}
