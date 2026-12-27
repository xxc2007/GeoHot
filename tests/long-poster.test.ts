// Full-article long poster: block extraction, layout estimates, streaming PNG writer, rendering and cache.
// No database or external network: image loading is injected in the tests.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import type { SiteItemDetail } from "@aihot/contracts/site";
import {
  estimateBlockHeight,
  extractPosterBlocks,
  packLayoutItems,
  resolveImageSource,
  splitLongText,
  type LayoutItem,
} from "@aihot/backend/publication/poster-content";
import { encodePngFromRgb } from "../apps/api/src/og/png.ts";
import {
  buildLongPosterData,
  fitImageBox,
  LONG_POSTER_MAX_HEIGHT,
  LONG_POSTER_WIDTH,
  renderLongPoster,
  typographyFor,
  type LongPosterData,
  type ResolvedImage,
} from "../apps/api/src/og/long-poster.ts";

function makeItem(overrides: Partial<SiteItemDetail> = {}): SiteItemDetail {
  return {
    id: "poster-item-1",
    revision: 1,
    title: "利用观测资料评估区域降水格局变化的长文测试标题",
    originalTitle: "Assessing Regional Precipitation Change with Observations",
    summary: "这是一段用于测试的 AI 导读摘要，覆盖研究背景、数据与主要结论。",
    reason: "研究给出了可核验的定量结果，并把变化与环流调整联系起来。",
    source: { id: "s1", name: "测试期刊 · 当期目录", kind: "rss", firstParty: true, iconUrl: null },
    links: { aihot: "/items/poster-item-1", original: "https://example.org/article" },
    publishedAt: "2026-12-27T02:00:00.000Z",
    discoveredAt: "2026-12-27T03:00:00.000Z",
    timelineAt: "2026-12-27T04:00:00.000Z",
    category: "physical",
    tags: ["研究/发现", "气候异常"],
    score: 82,
    selected: true,
    channel: "news",
    story: null,
    textLocale: "zh",
    x: null,
    hasTranslation: false,
    bodyLanguage: "zh",
    readingMode: "full",
    author: "张三",
    language: "zh",
    body: { zh: "<p>正文。</p>", original: null, zhKind: "original", complete: true },
    outline: [],
    relatedStories: [],
    indexable: true,
    markdownAvailable: true,
    group: null,
    topics: [{ slug: "climate", name: "气候变化" }],
    media: [],
    lang: "zh",
    ...overrides,
  };
}

function longBodyHtml(paragraphs: number): string {
  const sentence = "地理学研究持续关注极端天气与气候系统之间的相互作用，观测资料显示区域降水格局正在发生变化，模型模拟与台站记录在多数区域一致。";
  const parts: string[] = ["<h2>研究背景</h2>"];
  for (let i = 0; i < paragraphs; i++) parts.push(`<p>第 ${i + 1} 段：${sentence}</p>`);
  parts.push("<h3>主要发现</h3>");
  parts.push("<ul><li>降水向陆地迁移。</li><li>极端事件频率增加。</li></ul>");
  parts.push("<blockquote><p>这是一段引用内容，用于验证引用块的渲染。</p></blockquote>");
  parts.push("<pre><code>line one\nline two</code></pre>");
  parts.push("<table><tr><th>年份</th><th>数值</th></tr><tr><td>2025</td><td>59.83</td></tr></table>");
  parts.push('<figure><img src="https://example.org/map.png" alt="区域观测站点分布"></figure>');
  parts.push("<p>结尾标记：END-OF-ARTICLE-MARKER。</p>");
  return parts.join("");
}

const TEST_IMAGE: ResolvedImage = await (async () => {
  const png = await sharp({ create: { width: 480, height: 270, channels: 3, background: { r: 190, g: 40, b: 30 } } }).png().toBuffer();
  return { dataUrl: `data:image/png;base64,${png.toString("base64")}`, width: 480, height: 270 };
})();

const loadTestImage = async () => TEST_IMAGE;

test("body HTML becomes ordered poster blocks: headings, paragraphs, lists, quotes, code, tables, images", () => {
  const proxy = `/geohot/api/img-proxy?u=${encodeURIComponent("https://example.org/a.png")}&mode=full&exp=1&sig=x`;
  const html = [
    "<h2>标题</h2>",
    "<p>第一段<br>第二行 <strong>加粗</strong>。</p>",
    "<ul><li>甲<ul><li>乙</li></ul></li><li>丙</li></ul>",
    "<ol><li>一</li><li>二</li></ol>",
    "<blockquote><p>引用一</p></blockquote>",
    "<pre><code>line1\nline2</code></pre>",
    "<table><tr><th>A</th><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>",
    '<figure><img data-src="https://cdn.example.org/pic.jpg" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="说明"><figcaption>图注</figcaption></figure>',
    `<p><img src="${proxy}"></p>`,
  ].join("");
  const blocks = extractPosterBlocks(html);
  assert.deepEqual(blocks[0], { kind: "heading", level: 2, text: "标题" });
  assert.deepEqual(blocks[1], { kind: "paragraph", text: "第一段\n第二行 加粗。" });
  assert.deepEqual(blocks.filter((b) => b.kind === "listItem").map((b) => [b.marker, b.depth, b.text]), [
    ["·", 0, "甲"], ["·", 1, "乙"], ["·", 0, "丙"], ["1.", 0, "一"], ["2.", 0, "二"],
  ]);
  assert.ok(blocks.some((b) => b.kind === "quote" && b.text === "引用一"));
  assert.ok(blocks.some((b) => b.kind === "code" && b.text === "line1\nline2"));
  assert.ok(blocks.some((b) => b.kind === "paragraph" && b.text === "A ｜ B"));
  assert.ok(blocks.some((b) => b.kind === "paragraph" && b.text === "C ｜ D"));
  assert.deepEqual(blocks.filter((b) => b.kind === "image"), [
    { kind: "image", url: "https://cdn.example.org/pic.jpg", alt: "说明" },
    { kind: "image", url: "https://example.org/a.png", alt: null },
  ]);
  // Scripts and hidden styles never become article content.
  const clean = extractPosterBlocks('<div><p>正文</p><script>alert("x")</script><style>.a{}</style></div>');
  assert.deepEqual(clean, [{ kind: "paragraph", text: "正文" }]);
});

test("image sources resolve signed proxy URLs and reject non-http schemes", () => {
  const proxy = `/geohot/api/img-proxy?u=${encodeURIComponent("https://example.org/a.png")}&mode=full&exp=1&sig=x`;
  assert.equal(resolveImageSource(proxy), "https://example.org/a.png");
  assert.equal(resolveImageSource("https://example.org/b.jpg"), "https://example.org/b.jpg");
  assert.equal(resolveImageSource("//cdn.example.org/c.jpg"), "https://cdn.example.org/c.jpg");
  assert.equal(resolveImageSource("javascript:alert(1)"), null);
  assert.equal(resolveImageSource("/relative/path.png"), null);
  assert.equal(resolveImageSource("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
});

test("long text is split at sentence boundaries without losing a character", () => {
  const text = "地理学研究持续关注极端天气。".repeat(180);
  const pieces = splitLongText(text, 300);
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every((p) => p.length <= 300));
  assert.equal(pieces.join(""), text);
  assert.deepEqual(splitLongText("短句", 300), ["短句"]);
});

test("layout estimates grow with text and tile packing respects both limits", () => {
  const typo = typographyFor(4000);
  const short = estimateBlockHeight({ kind: "paragraph", text: "短段落" }, typo);
  const long = estimateBlockHeight({ kind: "paragraph", text: "很长的段落。".repeat(200) }, typo);
  assert.ok(long > short * 10);
  const heights = [100, 200, 150, 50, 300];
  const items: Array<LayoutItem<number>> = heights.map((h, i) => ({ block: { kind: "paragraph", text: String(i) }, height: h, payload: i }));
  const packed = packLayoutItems(items, { tileMaxHeight: 300, totalBudget: 500 });
  assert.equal(packed.truncated, true);
  assert.ok(packed.used <= 500);
  for (const tile of packed.tiles) assert.ok(tile.reduce((n, it) => n + it.height, 0) <= 300);
  assert.deepEqual(packed.tiles.flat().map((it) => it.payload), [0, 1, 2, 3]);
});

test("image boxes stay inside the content width and cap very tall pictures", () => {
  assert.deepEqual(fitImageBox(2000, 1000), { width: 936, height: 468 });
  assert.deepEqual(fitImageBox(300, 200), { width: 300, height: 200 });
  const tall = fitImageBox(500, 4000);
  assert.equal(tall.height, 1400);
  assert.equal(tall.width, 175);
});

test("streaming PNG writer emits a valid RGB PNG across multiple row blocks", async () => {
  const red = Buffer.from([255, 0, 0]);
  const green = Buffer.from([0, 255, 0]);
  const blue = Buffer.from([0, 0, 255]);
  const tile1 = Buffer.concat([red, red, red, red, green, green, green, green]); // 2 rows × 4 px
  const tile2 = Buffer.concat([blue, blue, blue, blue]); // 1 row × 4 px
  const png = await encodePngFromRgb(4, 3, (async function* () {
    yield tile1;
    yield tile2;
  })());
  const meta = await sharp(png).metadata();
  assert.equal(meta.format, "png");
  assert.equal(meta.width, 4);
  assert.equal(meta.height, 3);
  assert.equal(meta.channels, 3);
  const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 3)], [255, 0, 0]);
  assert.deepEqual([...data.subarray(12, 15)], [0, 255, 0]);
  assert.deepEqual([...data.subarray(24, 27)], [0, 0, 255]);
});

test("summary-only item keeps its summary and notice, without inventing a body", async () => {
  const item = makeItem({ readingMode: "summary-licence", body: null, bodyLabel: undefined } as Partial<SiteItemDetail>);
  const data = buildLongPosterData(item, "zh", "https://xxc2007.me/geohot");
  assert.equal(data.bodyHtml, null);
  assert.equal(data.bodyLabel, null);
  assert.ok(data.summaryOnlyNotice?.includes("来源仅准摘要"));
  const out = await renderLongPoster(data, { cacheDir: null, loadImage: loadTestImage });
  assert.equal(out.width, LONG_POSTER_WIDTH);
  assert.equal(out.complete, true);
  assert.ok(out.height > 800 && out.height < 3000, `summary-only poster height ${out.height}`);
  const meta = await sharp(out.png).metadata();
  assert.equal(meta.width, 1080);
  assert.equal(meta.height, out.height);
});

test("long article with images renders one complete poster below the canvas cap", async () => {
  const item = makeItem({ body: { zh: longBodyHtml(42), original: null, zhKind: "original", complete: true } });
  const data = buildLongPosterData(item, "zh", "https://xxc2007.me/geohot");
  const out = await renderLongPoster(data, { cacheDir: null, loadImage: loadTestImage });
  assert.equal(out.width, 1080);
  assert.equal(out.complete, true);
  assert.ok(out.height > 5000, `long poster should be tall, got ${out.height}`);
  assert.ok(out.height <= LONG_POSTER_MAX_HEIGHT, `height ${out.height} exceeds cap ${LONG_POSTER_MAX_HEIGHT}`);
  const meta = await sharp(out.png).metadata();
  assert.equal(meta.format, "png");
  assert.equal(meta.width, 1080);
  assert.equal(meta.height, out.height);
  // The inlined test image (red) really reached the raster output.
  const { data: raw, info } = await sharp(out.png).raw().toBuffer({ resolveWithObject: true });
  let red = 0;
  for (let i = 0; i + 2 < raw.length; i += info.channels) {
    if (raw[i]! > 150 && raw[i + 1]! < 110 && raw[i + 2]! < 110) red += 1;
  }
  assert.ok(red > 50_000, `expected the red test image to be drawn, got ${red} red pixels`);
});

test("an article beyond the height cap is cut at an item boundary with complete=false and stays bounded", async () => {
  const item = makeItem({ body: { zh: longBodyHtml(80), original: null, zhKind: "original", complete: true } });
  const data = buildLongPosterData(item, "zh", "https://xxc2007.me/geohot");
  const out = await renderLongPoster(data, { cacheDir: null, loadImage: loadTestImage, maxHeight: 4200 });
  assert.equal(out.complete, false);
  assert.ok(out.height <= 4200, `capped poster height ${out.height} should stay within 4200`);
  assert.ok(out.height > 2500, `capped poster should still use most of the cap, got ${out.height}`);
  const meta = await sharp(out.png).metadata();
  assert.equal(meta.height, out.height);
});

test("posters are cached on disk by content hash; changed content gets a new etag", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "geohot-long-poster-"));
  try {
    const item = makeItem({ body: { zh: longBodyHtml(8), original: null, zhKind: "original", complete: true } });
    const data = buildLongPosterData(item, "zh", "https://xxc2007.me/geohot");
    const first = await renderLongPoster(data, { cacheDir: dir, loadImage: loadTestImage });
    const cached = await readFile(path.join(dir, `long-poster-${first.etag}.png`));
    assert.equal(cached.length, first.png.length);
    const second = await renderLongPoster(data, { cacheDir: dir, loadImage: loadTestImage });
    assert.equal(second.etag, first.etag);
    assert.equal(second.height, first.height);
    assert.equal(second.png.length, first.png.length);
    const changed = buildLongPosterData({ ...item, title: "另一个标题" }, "zh", "https://xxc2007.me/geohot");
    const third = await renderLongPoster(changed, { cacheDir: dir, loadImage: loadTestImage });
    assert.notEqual(third.etag, first.etag);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("English poster carries English labels and the /en article URL", () => {
  const item = makeItem({
    textLocale: "en", language: "en", title: "Regional precipitation shifts with observations", originalTitle: null,
    summary: "A test summary in English.", bodyLanguage: "original",
    body: { zh: null, original: "<p>English body paragraph.</p>", zhKind: null, complete: true },
  });
  const data: LongPosterData = buildLongPosterData(item, "en", "https://xxc2007.me/geohot");
  assert.equal(data.summaryTag, "AI digest");
  assert.equal(data.url, "https://xxc2007.me/geohot/en/items/poster-item-1");
  assert.equal(data.bodyLabel, "Body · original");
  assert.equal(data.bodyHtml, "<p>English body paragraph.</p>");
  assert.ok(data.title.startsWith("Regional"));
});
