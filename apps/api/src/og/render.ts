// 1200×630 share cards ("OG cards"). satori lays out text with Noto Sans SC (assets/og-fonts) and emits
// glyphs as paths, so rasterising with sharp needs no system fonts. Output is cached on disk by content.
//
// Design system (2026-12-27 redesign, research-backed):
//  · one editorial palette across every card: warm paper + deep ink + a single teal brand band
//    (terracotta/amber only for the hot/appendix variants), high contrast light-on-paper;
//  · one fixed layout per content type: wordmark + domain up top, an oversized headline (88→50 px,
//    tight leading, smart-clamped at word/sentence boundaries), at most a two-line deck, hairline meta;
//    a narrow 184 px right-hand brand band carries the ring-and-dot marker, the section label or the score;
//  · meaning stays inside the 72 px safe area and reads at a 300 px thumbnail; decoration never carries
//    meaning; no neon gradients or heavy chrome.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import satori from "satori";
import sharp from "sharp";
import { SITE, SHARE_CARD_VERSION } from "@aihot/industry/site";
import { config, REPO_ROOT } from "@aihot/backend/config";
import { ogRenderCapacity } from "./capacity.ts";

export const OG_TEMPLATE_VERSION = SHARE_CARD_VERSION;
const WIDTH = 1200;
const HEIGHT = 630;
/** Right-hand brand band, flush to the canvas edge; decorative/marker content only. */
export const OG_BAND_WIDTH = 184;
const LEFT_WIDTH = WIDTH - OG_BAND_WIDTH;
const CACHE_DIR = path.join(config.dataDir, "ogcache");

export interface OgCard {
  kicker: string;
  title: string;
  subtitle?: string | null;
  meta?: string | null;
  /** Small emphasised figure in the right band (e.g. an item score). */
  badge?: { value: string; label: string } | null;
  accent?: "teal" | "hot" | "amber";
}

/* Design tokens shared by the OG cards, the legacy poster and the long-poster cover. */
export const PAPER = "#f4f5f2";
export const INK = "#152224";
export const INK_SOFT = "#3d4c4f";
export const MUTED = "#667679";
export const LINE = "#d5dcd9";
export const ACCENT = "#176b75";
export const ACCENT_SOFT = "#e6efee";
export const BANDS = { teal: "#176b75", hot: "#b4482f", amber: "#8a6420" } as const;

export function bandColorFor(accent?: OgCard["accent"]): string {
  return BANDS[accent ?? "teal"];
}

let fontsPromise: Promise<Array<{ name: string; data: Buffer; weight: 400 | 700; style: "normal" }>> | null = null;

export function fonts() {
  fontsPromise ??= Promise.all([
    readFile(path.join(REPO_ROOT, "assets/og-fonts/noto-sans-sc-400.ttf")),
    readFile(path.join(REPO_ROOT, "assets/og-fonts/noto-sans-sc-700.ttf")),
  ]).then(([regular, bold]) => [
    { name: "Noto Sans SC", data: regular, weight: 400, style: "normal" },
    { name: "Noto Sans SC", data: bold, weight: 700, style: "normal" },
  ]);
  return fontsPromise;
}

/** The site's host as shown on cards. */
export const SITE_HOST = new URL(config.siteUrl).host;

export type Node = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };
export const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({ type, props: { style, children, ...extra } });

export function hasCjk(text: string): boolean {
  return /[\u2e80-\u9fff\uf900-\ufaff\u3040-\u30ff]/.test(text);
}

/** Approximate advance width in em for mixed CJK/Latin text (used only to budget lines before satori lays out). */
function charEm(ch: string): number {
  const cp = ch.codePointAt(0)!;
  if (cp === 0x20) return 0.32;
  if (cp >= 0x2e80) return 1.02;
  if (cp >= 0x41 && cp <= 0x5a) return 0.66;
  if (cp >= 0x61 && cp <= 0x7a) return 0.56;
  if (cp >= 0x30 && cp <= 0x39) return 0.6;
  if (".,:;'|!".includes(ch)) return 0.32;
  if (/[-_/()\[\]]/.test(ch)) return 0.42;
  return 0.55;
}

export function textWidthPx(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) em += charEm(ch);
  return em * fontSize;
}

/**
 * Trim text to a visual budget (maxWidth × maxLines) instead of a raw character count, preferring a
 * sentence/comma/space boundary near the cut and never splitting an ASCII word or number. This keeps a
 * lone "…" from spilling onto its own line (the failure mode of character-count clamps in mixed CJK/Latin).
 */
export function clampToBox(text: string, fontSize: number, maxWidth: number, maxLines: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  // 8% slack for ragged word wrapping on the last line plus room for the ellipsis itself.
  const capacity = maxWidth * maxLines * 0.92 - fontSize * 1.15;
  const chars = [...clean];
  let used = 0;
  let cut = chars.length;
  for (let i = 0; i < chars.length; i++) {
    const w = charEm(chars[i]!) * fontSize;
    if (used + w > capacity) { cut = i; break; }
    used += w;
  }
  if (cut >= chars.length) return clean;
  let at = cut;
  for (let i = cut - 1; i >= Math.max(1, Math.floor(cut * 0.78)); i--) {
    if ("。；，、：！？;,.!?: ".includes(chars[i]!)) { at = i; break; }
  }
  if (at === cut && at > 0 && /[A-Za-z0-9]/.test(chars[at - 1] ?? "") && /[A-Za-z0-9]/.test(chars[at] ?? "")) {
    for (let i = at - 1; i >= Math.max(1, Math.floor(cut * 0.6)); i--) {
      if (!/[A-Za-z0-9]/.test(chars[i]!)) { at = i; break; }
    }
  }
  const head = chars.slice(0, at).join("").trimEnd().replace(/[，、；：,;:\s]+$/u, "");
  return head + "…";
}

/**
 * Trim a string to an approximate character budget without cutting through an ASCII word or number, and
 * prefer a natural pause (sentence/comma/space) near the limit. A single ellipsis marks the cut.
 */
export function clampSmart(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = [...clean];
  if (chars.length <= max) return clean;
  const head = chars.slice(0, max);
  const next = chars[max] ?? "";
  const last = head[head.length - 1] ?? "";
  if (/[A-Za-z0-9]/.test(next) && /[A-Za-z0-9]/.test(last)) {
    for (let i = head.length - 1; i >= Math.max(1, Math.floor(max * 0.55)); i--) {
      if (!/[A-Za-z0-9]/.test(head[i]!)) { head.length = i; break; }
    }
  } else {
    for (let i = head.length - 1; i >= Math.floor(max * 0.72); i--) {
      if ("。；，、：！？;,.!?: ".includes(head[i]!)) { head.length = i; break; }
    }
    if (head.length > 0 && /[A-Za-z0-9]/.test(head[head.length - 1]!) && /[A-Za-z0-9]/.test(chars[head.length] ?? "")) {
      for (let i = head.length - 1; i >= Math.max(1, Math.floor(max * 0.4)); i--) {
        if (!/[A-Za-z0-9]/.test(head[i]!)) { head.length = i; break; }
      }
    }
  }
  return head.join("").trimEnd().replace(/[，、；：,;:\s]+$/u, "") + "…";
}

/** The site's wordmark (dot + name set tight and bold), matching the web header's Wordmark. */
export function wordmark(size: number, color: string = INK, dot: string = ACCENT): Node {
  return h("div", { display: "flex", alignItems: "center" }, [
    h("div", { width: Math.round(size * 0.34), height: Math.round(size * 0.34), borderRadius: 999, backgroundColor: dot, marginRight: Math.round(size * 0.26) }),
    h("div", { display: "flex", fontSize: size, fontWeight: 700, color, letterSpacing: -Math.round(size * 0.025 * 100) / 100, lineHeight: 1 }, SITE.name),
  ]);
}

/** Kept for older callers: the same dot + wordmark lockup. */
export function nameMark(size: number, color: string, dot: string): Node {
  return wordmark(size, color, dot);
}

/** Ring with a centre dot, echoing the site's RingMark loader — the card's geography/survey marker. */
export function geoMarker(size: number, color: string = "rgba(255,255,255,0.94)"): Node {
  const stroke = Math.max(2, Math.round(size * 0.036));
  return h("div", { width: size, height: size, borderRadius: 999, border: `${stroke}px solid ${color}`, display: "flex", alignItems: "center", justifyContent: "center" }, [
    h("div", { width: Math.round(size * 0.26), height: Math.round(size * 0.26), borderRadius: 999, backgroundColor: color }),
  ]);
}

/**
 * The 184 px right-hand brand band: ring marker at the top, a big score or the section label in the
 * middle, a short rule at the bottom. On a narrow width the label reads as a vertical spine (CJK) or a
 * compact block (Latin). Purely presentational plus the score/label; the meaning also lives in the text.
 */
export function geoBand(opts: { width: number; color: string; kicker: string; badge?: { value: string; label: string } | null; padding?: string; kickerSize?: number }): Node {
  const { width, color, kicker, badge } = opts;
  const chars = [...kicker.trim()];
  const marker = geoMarker(Math.round(width * 0.34));
  let middle: Node;
  if (badge) {
    middle = h("div", { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }, [
      h("div", { display: "flex", fontSize: Math.round(width * 0.48), fontWeight: 700, color: "#ffffff", lineHeight: 1.04, letterSpacing: -1 }, badge.value),
      h("div", { display: "flex", marginTop: 12, fontSize: Math.round(width * 0.125), fontWeight: 400, color: "rgba(255,255,255,0.86)", letterSpacing: 0.4 }, badge.label),
    ]);
  } else {
    // Mostly-CJK short labels read best as a vertical spine (the band is too narrow for a phrase);
    // Latin-heavy labels wrap as a compact block instead of stacking single letters.
    const compact = [...kicker.replace(/\s+/g, "")];
    const cjkCount = compact.filter((c) => /[\u2e80-\u9fff\uf900-\ufaff]/.test(c)).length;
    if (cjkCount >= compact.length * 0.6 && compact.length <= 9) {
      middle = h("div", { display: "flex", flexDirection: "column", alignItems: "center", gap: 7 }, compact.map((c) => h("div", { display: "flex", fontSize: opts.kickerSize ?? Math.round(width * 0.19), fontWeight: 700, color: "#ffffff", lineHeight: 1.1 }, c)));
    } else {
      const size = opts.kickerSize ?? Math.round(width * (chars.length > 10 ? 0.125 : 0.155));
      middle = h("div", { display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", fontSize: size, fontWeight: 700, color: "#ffffff", lineHeight: 1.32, padding: "0 14px" }, kicker);
    }
  }
  return h("div", { width, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between", backgroundColor: color, padding: opts.padding ?? `64px 0 52px` }, [
    marker,
    h("div", { display: "flex", flex: 1, width: "100%", alignItems: "center", justifyContent: "center", padding: "22px 0" }, middle),
    h("div", { display: "flex", width: Math.round(width * 0.16), height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.55)" }),
  ]);
}

const LEFT_TEXT_WIDTH = LEFT_WIDTH - 72 - 48; // 896px: 72px safe margin left, 48px gutter before the band

/**
 * Headline sizes in descending order, each with the line budget that keeps the block clear of the footer
 * inside 630px. The largest step whose budget holds the whole headline wins, so a title is ellipsised only
 * when even the smallest step runs out of room (the old length tiers cut a 23-character title at 76 px while
 * the lower half of the card stayed empty).
 */
const HEADLINE_STEPS: ReadonlyArray<{ size: number; maxLines: number }> = [
  { size: 88, maxLines: 2 },
  { size: 76, maxLines: 2 },
  { size: 64, maxLines: 3 },
  { size: 56, maxLines: 3 },
  { size: 50, maxLines: 4 },
];

export function headlinePlan(rawTitle: string): { title: string; len: number; size: number; maxLines: number } {
  const clean = rawTitle.replace(/\s+/g, " ").trim();
  const len = [...clean].length;
  const fit = HEADLINE_STEPS.find((step) => clampToBox(clean, step.size, LEFT_TEXT_WIDTH, step.maxLines) === clean);
  const step = fit ?? HEADLINE_STEPS[HEADLINE_STEPS.length - 1]!;
  const title = fit ? clean : clampToBox(clean, step.size, LEFT_TEXT_WIDTH, step.maxLines);
  return { title, len, size: step.size, maxLines: step.maxLines };
}

async function tree(card: OgCard): Promise<Node> {
  const bandColor = bandColorFor(card.accent);
  const kicker = clampSmart(card.kicker, 18) || SITE.name;
  const { title, size } = headlinePlan(card.title);
  const subtitle = card.subtitle ? clampToBox(card.subtitle, 27, LEFT_TEXT_WIDTH, 2) : null;
  const meta = card.meta ? clampToBox(card.meta, 23, LEFT_TEXT_WIDTH, 1) : null;
  // With a score badge the band carries the figure, so the section label sits above the headline.
  // Without a badge the band itself carries the section label and the headline gets the extra air.
  const showTopKicker = !!card.badge;
  const left = h(
    "div",
    { display: "flex", flexDirection: "column", width: LEFT_WIDTH, padding: "58px 48px 48px 72px" },
    [
      h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
        wordmark(34, INK, ACCENT),
        h("div", { display: "flex", fontSize: 24, color: MUTED, letterSpacing: 0.4 }, SITE_HOST),
      ]),
      showTopKicker
        ? h("div", { display: "flex", alignItems: "center", marginTop: 40 }, [
            h("div", { width: 10, height: 10, borderRadius: 999, backgroundColor: bandColor, marginRight: 12 }),
            h("div", { display: "flex", fontSize: 26, fontWeight: 700, color: bandColor, letterSpacing: 0.5 }, kicker),
          ])
        : null,
      h("div", { display: "flex", flexDirection: "column", marginTop: showTopKicker ? 16 : 62 }, [
        h("div", { display: "flex", fontSize: size, fontWeight: 700, lineHeight: 1.14, color: INK, letterSpacing: size >= 76 ? -1.2 : -0.5, whiteSpace: "pre-wrap" }, title),
        subtitle
          ? h("div", { display: "flex", marginTop: 20, fontSize: 27, lineHeight: 1.6, color: INK_SOFT, whiteSpace: "pre-wrap" }, subtitle)
          : null,
      ].filter(Boolean)),
      h("div", { display: "flex", flex: 1 }),
      meta
        ? h("div", { display: "flex", alignItems: "center", borderTop: `1px solid ${LINE}`, paddingTop: 18, fontSize: 23, color: MUTED, letterSpacing: 0.2 }, meta)
        : null,
    ].filter(Boolean),
  );
  const band = geoBand({ width: OG_BAND_WIDTH, color: bandColor, kicker, badge: card.badge ?? null });
  return h(
    "div",
    { width: WIDTH, height: HEIGHT, display: "flex", flexDirection: "row", fontFamily: "Noto Sans SC", color: INK, backgroundColor: PAPER },
    [left, band],
  );
}

/**
 * Palette PNG at full quality with dithering: the flat card looks the same as a truecolour PNG at
 * about half the bytes. Share crawlers keep getting PNG.
 */
export const OG_PNG = { compressionLevel: 9, palette: true, quality: 100, dither: 1, effort: 10 } as const;

export function ogEtag(card: OgCard): string {
  return createHash("sha256").update(OG_TEMPLATE_VERSION).update(SITE.name).update(SITE_HOST).update(JSON.stringify(card)).digest("hex").slice(0, 24);
}

/** PNG bytes for a card, from the disk cache when this exact card was rendered before. */
const inflight = new Map<string, Promise<{ png: Buffer; etag: string }>>();

export function renderOg(card: OgCard): Promise<{ png: Buffer; etag: string }> {
  const etag = ogEtag(card);
  let job = inflight.get(etag);
  if (!job) {
    job = render(card, etag).finally(() => inflight.delete(etag));
    inflight.set(etag, job);
  }
  return job;
}

async function render(card: OgCard, etag: string): Promise<{ png: Buffer; etag: string }> {
  const file = path.join(CACHE_DIR, `${etag}.png`);
  try {
    return { png: await readFile(file), etag };
  } catch {
    // not cached yet
  }
  return ogRenderCapacity.run(async () => {
    const svg = await satori(await tree(card) as never, { width: WIDTH, height: HEIGHT, fonts: await fonts() });
    const png = await sharp(Buffer.from(svg)).png(OG_PNG).toBuffer();
    await mkdir(CACHE_DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, png);
    await rename(tmp, file);
    return { png, etag };
  });
}
