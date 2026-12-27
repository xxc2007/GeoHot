// Share posters (1080×1440 PNG) for articles, made for phones: saved from the page or long-pressed in
// chat apps. Same editorial paper/ink/teal system as the 1200×630 OG cards and the full-article long
// poster (see render.ts): flat paper, one teal accent, the dot wordmark, a ring marker and one QR card.
// The full-article long poster (/og/long-posters/:id.png) is the poster the site now opens; this fixed
// card stays at /og/posters/:id.png for older shared links.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import satori from "satori";
import sharp from "sharp";
import { renderSVG } from "uqr";
import { SITE } from "@aihot/industry/site";
import { ogRenderCapacity } from "./capacity.ts";
import { config } from "@aihot/backend/config";
import {
  clampToBox,
  fonts,
  geoMarker,
  h,
  INK,
  INK_SOFT,
  LINE,
  MUTED,
  OG_PNG,
  PAPER,
  SITE_HOST,
  ACCENT,
  ACCENT_SOFT,
  wordmark,
  type Node,
} from "./render.ts";

export const POSTER_TEMPLATE_VERSION = "poster-2026-12-27.2";
const WIDTH = 1080;
const HEIGHT = 1440;
const PAD_X = 84;
const CONTENT_W = WIDTH - PAD_X * 2; // 912
const CACHE_DIR = path.join(config.dataDir, "ogcache");

export interface Poster {
  url: string;
  kicker: string;
  title: string;
  summary: string | null;
  source: string;
  date: string;
  score: number | null;
}

function tree(p: Poster): Node {
  const rawTitle = p.title.replace(/\s+/g, " ").trim();
  const titleLen = [...rawTitle].length;
  const titleSize = titleLen <= 18 ? 86 : titleLen <= 34 ? 72 : titleLen <= 50 ? 60 : 52;
  const title = clampToBox(rawTitle, titleSize, CONTENT_W, 3);
  const summary = p.summary ? clampToBox(p.summary, 32, CONTENT_W, 5) : null;
  const sourceLine = clampToBox(`来源：${p.source.replace(/（[^）]*）\s*$/, "")}`, 26, CONTENT_W, 1);
  const kicker = clampToBox(p.kicker, 30, CONTENT_W - 260, 1);
  const qr = `data:image/svg+xml;base64,${Buffer.from(renderSVG(p.url, { border: 0, ecc: "M", blackColor: INK, whiteColor: "#ffffff" })).toString("base64")}`;
  return h(
    "div",
    {
      width: WIDTH,
      height: HEIGHT,
      display: "flex",
      flexDirection: "column",
      padding: `76px ${PAD_X}px 60px`,
      fontFamily: "Noto Sans SC",
      color: INK,
      backgroundColor: PAPER,
    },
    [
      h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
        wordmark(42, INK, ACCENT),
        h("div", { display: "flex", fontSize: 26, color: MUTED }, p.date),
      ]),
      h("div", { display: "flex", alignItems: "center", marginTop: 72 }, [
        h("div", { width: 12, height: 12, borderRadius: 999, backgroundColor: ACCENT, marginRight: 16 }),
        h("div", { display: "flex", fontSize: 30, fontWeight: 700, color: ACCENT, letterSpacing: 1, marginRight: 20 }, kicker),
        p.score !== null
          ? h("div", { display: "flex", padding: "6px 18px", borderRadius: 999, backgroundColor: ACCENT_SOFT, fontSize: 26, fontWeight: 700, color: "#0f5a63" }, `精选 · ${Math.round(p.score)} 分`)
          : null,
      ].filter(Boolean)),
      h("div", { display: "flex", marginTop: 28, fontSize: titleSize, fontWeight: 700, lineHeight: 1.24, letterSpacing: titleSize >= 70 ? -1 : -0.4, color: INK, whiteSpace: "pre-wrap" }, title),
      summary
        ? h("div", { display: "flex", marginTop: 34, fontSize: 32, lineHeight: 1.75, color: INK_SOFT, whiteSpace: "pre-wrap" }, summary)
        : null,
      h("div", { display: "flex", marginTop: 30, fontSize: 26, color: MUTED }, sourceLine),
      h("div", { display: "flex", flex: 1 }),
      h(
        "div",
        { display: "flex", alignItems: "center", padding: "38px 42px", borderRadius: 30, backgroundColor: "#ffffff", border: `1px solid ${LINE}`, boxShadow: "0 1px 2px rgba(21,34,36,0.05), 0 12px 32px rgba(21,34,36,0.06)" },
        [
          h("img", { width: 204, height: 204, borderRadius: 12 }, undefined, { src: qr, width: 204, height: 204 }),
          h("div", { display: "flex", flexDirection: "column", marginLeft: 44, flex: 1 }, [
            h("div", { display: "flex", alignItems: "center" }, [
              geoMarker(30, ACCENT),
              h("div", { display: "flex", marginLeft: 14, fontSize: 36, fontWeight: 700, color: INK, lineHeight: 1.3 }, "长按识别二维码"),
            ]),
            h("div", { display: "flex", marginTop: 16, fontSize: 27, lineHeight: 1.5, color: MUTED }, "阅读全文、中文译文与原文链接"),
            h("div", { display: "flex", marginTop: 24, fontSize: 27, fontWeight: 700, color: ACCENT }, SITE_HOST),
          ]),
        ],
      ),
      h("div", { display: "flex", justifyContent: "center", marginTop: 38, fontSize: 24, color: "#8b999c" }, `${SITE.name} · ${SITE.tagline}`),
    ].filter(Boolean),
  );
}

export function posterEtag(p: Poster): string {
  return createHash("sha256").update(POSTER_TEMPLATE_VERSION).update(SITE.name).update(SITE_HOST).update(JSON.stringify(p)).digest("hex").slice(0, 24);
}

/** PNG bytes for a poster, from the disk cache when this exact poster was rendered before. */
const inflight = new Map<string, Promise<{ png: Buffer; etag: string }>>();

export function renderPoster(p: Poster): Promise<{ png: Buffer; etag: string }> {
  const etag = posterEtag(p);
  let job = inflight.get(etag);
  if (!job) {
    job = render(p, etag).finally(() => inflight.delete(etag));
    inflight.set(etag, job);
  }
  return job;
}

async function render(p: Poster, etag: string): Promise<{ png: Buffer; etag: string }> {
  const file = path.join(CACHE_DIR, `poster-${etag}.png`);
  try {
    return { png: await readFile(file), etag };
  } catch {
    // not cached yet
  }
  return ogRenderCapacity.run(async () => {
    const svg = await satori(tree(p) as never, { width: WIDTH, height: HEIGHT, fonts: await fonts() });
    const png = await sharp(Buffer.from(svg)).png(OG_PNG).toBuffer();
    await mkdir(CACHE_DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, png);
    await rename(tmp, file);
    return { png, etag };
  });
}
