// Item page renders "下载原论文 PDF" / "Download original paper (PDF)" at the end of the source line
// only when the API sent a verified paperPdf link — and renders no placeholder when it did not.
// Real SSR output from build/server/index.js (run npm run build -w @aihot/web first), no browser, no DB.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createRequestHandler } from "react-router";

const SERVER_BUILD = path.resolve(import.meta.dirname, "../build/server/index.js");
const built = existsSync(SERVER_BUILD);
const base = built ? String((await import(pathToFileURL(SERVER_BUILD).href)).basename ?? "/").replace(/\/+$/, "") : "";

function itemWith(paperPdf?: { url: string; source: string; license: string | null }) {
  return {
    id: "it-pdf-1",
    revision: 1,
    title: "黄土高原土壤有机碳空间格局研究",
    originalTitle: "Spatial patterns of soil organic carbon along the Loess Plateau",
    summary: "一项基于 2000 个样点的研究发现土壤有机碳沿降水梯度变化。",
    reason: "提供了区域尺度新证据。",
    source: { id: "src-paper", name: "Geoderma", kind: "rss", firstParty: false, iconUrl: null },
    links: { aihot: "/items/it-pdf-1", original: "https://doi.org/10.1016/j.geoderma.2026.117800" },
    publishedAt: "2026-12-20T03:04:05.000Z",
    discoveredAt: "2026-12-20T03:10:00.000Z",
    timelineAt: "2026-12-20T03:04:05.000Z",
    category: "frontier",
    tags: ["研究/发现"],
    score: 82,
    selected: true,
    channel: "news",
    story: null,
    x: null,
    hasTranslation: false,
    bodyLanguage: "zh",
    readingMode: "full",
    author: null,
    language: "zh",
    body: {
      zh: '<h2 id="sec-1">研究背景</h2><p>正文内容。</p>',
      original: null,
      zhKind: "original",
      complete: true,
    },
    outline: [{ id: "sec-1", text: "研究背景", level: 2 }],
    relatedStories: [],
    indexable: true,
    markdownAvailable: true,
    ...(paperPdf ? { paperPdf } : {}),
    group: null,
  };
}

async function render(page: string, paperPdf?: { url: string; source: string; license: string | null }): Promise<string> {
  const item = itemWith(paperPdf);
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.includes("/api/site/items/")) return Response.json(item);
    if (url.includes("/api/site/meta")) return Response.json({ changelogVersion: null });
    throw new Error(`测试不放行任何真实请求：${url}`);
  }) as typeof fetch;
  try {
    const build = await import(pathToFileURL(SERVER_BUILD).href);
    const handler = createRequestHandler(build, "production");
    const res = await handler(new Request(`https://xxc2007.me${base}${page}`));
    assert.equal(res.status, 200, `SSR 没能渲染 ${page}`);
    return await res.text();
  } finally {
    globalThis.fetch = real;
  }
}

const skip = built ? false : "需要先 npm run build -w @aihot/web";
const PDF = { url: "https://arxiv.org/pdf/2507.12622", source: "arxiv", license: null };

function anchorTag(html: string): string {
  const m = html.match(/<a\b[^>]*data-paper-pdf[^>]*>/);
  assert.ok(m, "页面里应有 data-paper-pdf 的链接");
  return m[0];
}

test("中文条目页：来源行后有「下载原论文 PDF」外链，target/rel 齐全", { skip }, async () => {
  const html = await render("/items/it-pdf-1", PDF);
  const tag = anchorTag(html);
  assert.match(tag, /href="https:\/\/arxiv\.org\/pdf\/2507\.12622"/);
  assert.match(tag, /target="_blank"/);
  assert.match(tag, /rel="noopener noreferrer"/);
  assert.ok(html.includes("下载原论文 PDF"), "中文按钮文案");
  const sourceAt = html.lastIndexOf("来源：");
  const buttonAt = html.indexOf("data-paper-pdf");
  assert.ok(sourceAt > 0 && buttonAt > sourceAt, "下载入口应排在文末来源行之后");
});

test("英文条目页：显示 Download original paper (PDF)，链接与中文页一致", { skip }, async () => {
  const html = await render("/en/items/it-pdf-1", PDF);
  const tag = anchorTag(html);
  assert.match(tag, /href="https:\/\/arxiv\.org\/pdf\/2507\.12622"/);
  assert.match(tag, /target="_blank"/);
  assert.match(tag, /rel="noopener noreferrer"/);
  assert.ok(html.includes("Download original paper (PDF)"), "英文按钮文案");
  assert.ok(!html.includes("下载原论文 PDF"), "英文页不混入中文按钮文案");
  assert.ok(html.indexOf("data-paper-pdf") > html.lastIndexOf("Source: "), "下载入口在来源行之后");
});

test("没有合法 OA PDF：不显示按钮，也不显示任何占位提示", { skip }, async () => {
  for (const page of ["/items/it-pdf-1", "/en/items/it-pdf-1"]) {
    const html = await render(page);
    assert.ok(!html.includes("data-paper-pdf"), page + " 不应有下载链接");
    assert.ok(!html.includes("下载原论文 PDF"), page + " 不应有中文按钮");
    assert.ok(!html.includes("Download original paper (PDF)"), page + " 不应有英文按钮");
    assert.ok(!/暂无\s*PDF|没有可下载|PDF\s*不可用|No PDF|PDF unavailable/i.test(html), page + " 不应出现占位文案");
  }
});

test("paperPdf.url 不是 http(s) 时降级为不显示按钮", { skip }, async () => {
  const html = await render("/items/it-pdf-1", { url: "javascript:alert(1)", source: "arxiv", license: null });
  assert.ok(!html.includes("data-paper-pdf"));
  assert.ok(!/href="javascript:/i.test(html));
});
