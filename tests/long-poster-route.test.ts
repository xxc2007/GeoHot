// Full-article poster route: real database via the test harness, real satori/sharp render, no external
// network (the body has no remote images). Checks the PNG, the height/completeness headers, cache policy
// and ETag/304, plus real 404s for unknown or malformed ids.
import { purgeTagged, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { publishArticle } from "@aihot/backend/publication/publish";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { EDITORIAL_IMAGE_CACHE } from "../apps/api/src/routes/og.ts";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const SOURCE = `long-poster-route-${T}`;
let itemId = "";
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, next_fetch_at)
             VALUES (${SOURCE}, 'Long poster route test', 'rss', 'T1', 'editorial', true, '2100-01-01')`;
  const bodyHtml = [
    "<h2>研究背景</h2>",
    ...Array.from({ length: 14 }, (_, i) => `<p>第 ${i + 1} 段：地理观测资料显示区域降水格局正在发生变化，模型与台站记录在多数区域一致，供长图路由测试使用的完整正文内容。</p>`),
    "<blockquote><p>引用段落。</p></blockquote>",
    "<p>结尾：END-OF-ROUTE-TEST。</p>",
  ].join("");
  const bodyText = bodyHtml.replace(/<[^>]+>/g, " ");
  const title = `长图路由测试 ${T}`;
  const summary = `长图路由测试摘要 ${T}：用于验证全文长图响应。`;
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url: `https://example.org/${T}-long-poster`, title, bodyHtml, bodyText, bodyStatus: "ok", via: "fetch",
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, output)
            VALUES (${articleId}, 1, 'rule', 'pass', 'physical', ${title}, ${summary}, 80, false, ${sql.json({ fact: { title } })})`;
  await publishArticle(articleId);
  itemId = articleId;
  // strict 英文投影下，没有英文稿标题的条目在 /en 上不存在，英文长图同样 404。
  // 这条用例要验的是「两种语言都能出长图」，所以给夹具补一份英文稿。
  await sql`UPDATE publications SET title_en = ${`Long poster test ${T}`}, summary_en = ${`Long poster summary ${T}`}, english_source_revision = revision WHERE article_id = ${itemId}`;
});

after(async () => {
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${itemId}`.catch(() => undefined);
  await purgeTagged(T);
  await app.close();
  await stopBoss();
  await closeDb();
});

function pngSize(buf: Buffer): { width: number; height: number } {
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG signature");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test("long poster route renders the full article as one tall PNG with cache headers and ETag/304", async () => {
  const url = `/og/long-posters/${itemId}.png`;
  const res = await app.inject({ method: "GET", url });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["content-type"], "image/png");
  const size = pngSize(res.rawPayload);
  assert.equal(size.width, 1080);
  assert.ok(size.height > 1200, `expected a multi-block poster, got height ${size.height}`);
  assert.equal(res.headers["x-poster-width"], "1080");
  assert.equal(res.headers["x-poster-height"], String(size.height));
  assert.equal(res.headers["x-poster-complete"], "1");
  assert.equal(res.headers["cache-control"], EDITORIAL_IMAGE_CACHE);
  const etag = String(res.headers.etag);
  assert.ok(etag.startsWith('"poster-'));

  const cached = await app.inject({ method: "GET", url, headers: { "if-none-match": etag } });
  assert.equal(cached.statusCode, 304);

  const en = await app.inject({ method: "GET", url: `/og/long-posters/${itemId}.png?lang=en` });
  assert.equal(en.statusCode, 200);
  assert.equal(en.headers["content-type"], "image/png");
});

test("long poster route answers real 404s for unknown ids and wrong extensions", async () => {
  const missing = await app.inject({ method: "GET", url: "/og/long-posters/00000000-0000-4000-8000-000000000000.png" });
  assert.equal(missing.statusCode, 404);
  const wrongExt = await app.inject({ method: "GET", url: `/og/long-posters/${itemId}.jpg` });
  assert.equal(wrongExt.statusCode, 404);
});
