// Safe image loading for exports: original (proxy-resolved) image URLs go through the same
// `produceImage` egress/cache path as the long poster, then are re-encoded to bounded JPEG/PNG bytes.
// Failures and timeouts never break the layout — the image block is simply skipped.
import sharp from "sharp";
import { renderSVG } from "uqr";
import { produceImage } from "../media/images.ts";
import { throwIfAborted } from "./errors.ts";
import type { ExportData } from "./types.ts";

export interface LoadedImage { data: Buffer; width: number; height: number }

export const MAX_EXPORT_IMAGES = 10;
const IMAGE_TIMEOUT_MS = 8_000;

function imageUrls(data: ExportData): string[] {
  if (data.type !== "item") return [];
  const seen = new Set<string>();
  for (const b of data.blocks) if (b.kind === "image" && !seen.has(b.url)) seen.add(b.url);
  return [...seen].slice(0, MAX_EXPORT_IMAGES);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, ms);
    p.then((v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } }, () => { if (!done) { done = true; clearTimeout(timer); resolve(null); } });
  });
}

async function decodeImage(body: Buffer): Promise<LoadedImage | null> {
  try {
    const { data, info } = await sharp(body, { failOn: "none", limitInputPixels: 60_000_000 })
      .rotate()
      .resize({ width: 1200, withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height) return null;
    return { data, width: info.width, height: info.height };
  } catch {
    return null;
  }
}

async function fetchOne(url: string): Promise<Buffer | null> {
  if (url.startsWith("data:")) {
    const m = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(url);
    return m ? Buffer.from(m[1]!, "base64") : null;
  }
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const res = await produceImage(url, "full");
    return res.body;
  } catch {
    return null;
  }
}

/** All body images that could be decoded, keyed by the original URL stored in the blocks. */
export async function loadExportImages(data: ExportData, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Map<string, LoadedImage>> {
  const out = new Map<string, LoadedImage>();
  const timeout = opts.timeoutMs ?? IMAGE_TIMEOUT_MS;
  for (const url of imageUrls(data)) {
    throwIfAborted(opts.signal);
    const body = await withTimeout(fetchOne(url), timeout);
    if (!body) continue;
    const img = await withTimeout(decodeImage(body), timeout);
    if (img) out.set(url, img);
  }
  return out;
}

/** A square PNG QR (for the DOCX renderer, which embeds raster images). */
export async function qrPng(text: string, size = 240, dark = "#202A30", light = "#FFFFFF"): Promise<Buffer> {
  const svg = renderSVG(text, { ecc: "M", border: 2, blackColor: dark, whiteColor: light });
  return sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
}
