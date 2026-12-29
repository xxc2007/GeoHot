// English projection must never fall back to Chinese, while Chinese pages keep their Chinese copy.
import { tag, purgeTagged } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { publishArticle } from "@aihot/backend/publication/publish";
import { changelogForLang, loadChangelog, withVersionNumbers } from "@aihot/backend/site/meta";
import { buildApp } from "../apps/api/src/app.ts";
import { stopBoss } from "@aihot/backend/jobs/queue";

const T = tag();
const SOURCE = `test-en-${T}`;
const REPORT_KEY = "2099-12-27";
const TOPIC_SLUG = "earthquakes";
let originalDormant: Date | null = null;
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const app = await buildApp();

after(async () => {
  await sql`UPDATE topics SET dormant_at = ${originalDormant} WHERE slug = ${TOPIC_SLUG}`;
  await sql`DELETE FROM reports WHERE kind = 'daily' AND key = ${REPORT_KEY}`;
  await purgeTagged(T);
  await app.close();
  await stopBoss();
  await closeDb();
});

async function get(url: string) {
  const res = await app.inject({ method: "GET", url });
  return { status: res.statusCode, body: res.body };
}

async function createArticle(n: number, opts: { englishBody?: boolean } = {}) {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at)
            VALUES (${SOURCE}, '中文来源名', 'rss', 'T1', 'editorial', true, true, '2100-01-01')
            ON CONFLICT (id) DO NOTHING`;
  const url = `https://example.com/${T}-${n}`;
  const englishBody = opts.englishBody ? `English original body for ${T} with enough words to pass the body quality floor. `.repeat(4) : "";
  const zhBody = `中文完整正文：现场团队按规范到达事发地点，使用仪器测量关键参数，并查阅官方通报与历史资料进行交叉核对，正文交代事件成因、影响范围与后续应对，数据来源可追溯，段落连贯、信息充分，足以支撑成刊选稿。`;
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url, title: opts.englishBody ? `Source title ${n}` : `中文原标题 ${n} ${T}`,
    bodyText: opts.englishBody ? englishBody : zhBody,
    bodyHtml: `<p>${opts.englishBody ? englishBody : zhBody}</p>`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected)
            VALUES (${articleId}, 1, 'rule', 'pass', 'geotech', ${"中文标题 " + n + " " + T}, ${"中文摘要 " + n + " " + T}, ${"中文理由 " + T}, 90, true)`;
  if (opts.englishBody) {
    await sql`UPDATE articles SET language = 'en' WHERE id = ${articleId}`;
    await sql`INSERT INTO translations (article_id, revision, body_html, body_text, origin)
              VALUES (${articleId}, 1, ${"<p>中文译稿：" + zhBody + "</p>"}, ${"中文译稿：" + zhBody}, 'source')`;
  } else {
    await sql`INSERT INTO translations (article_id, revision, body_html, body_text, origin)
              VALUES (${articleId}, 1, ${"<p>" + zhBody + "</p>"}, ${zhBody}, 'source')`;
  }
  await publishArticle(articleId, { releasedAt: new Date(Date.now() - 60_000) });
  return articleId;
}

test("中文条目在英文接口与列表里被过滤，中文接口照旧可见", async () => {
  const id = await createArticle(1);
  const zh = await get(`/api/site/items/${id}`);
  assert.equal(zh.status, 200);
  assert.ok(zh.body.includes("中文标题 1"));
  const en = await get(`/api/site/items/${id}?lang=en`);
  assert.equal(en.status, 404);
  assert.equal(JSON.parse(en.body).code, "english_not_available");
  assert.equal(CJK.test(en.body), false, "英文 404 里不能有中文");
  const poolEn = await get("/api/site/pool?lang=en");
  assert.equal(CJK.test(poolEn.body), false, "英文收录池不能出现中文回退");
  assert.equal(poolEn.body.includes(id), false, "缺英文的条目不能进英文列表");
  const timelineEn = await get("/api/site/timeline?lang=en");
  assert.equal(CJK.test(timelineEn.body), false, "英文时间线不能出现中文回退");
  assert.equal(timelineEn.body.includes(id), false);
});

test("英文详情投影去掉中文来源名、中文事件名、中文主题与中文原题；中文页保持原样", async () => {
  const id = await createArticle(2, { englishBody: true });
  await sql`UPDATE publications SET title_en = ${"English headline " + T}, summary_en = ${"English summary " + T},
    reason_en = ${"English reason " + T}, original_title = ${"中文原标题 " + T}, english_source_revision = revision
    WHERE article_id = ${id}`;
  const publicId = randomUUID();
  const [story] = await sql<{ id: number }[]>`
    INSERT INTO stories (public_id, title, first_report_at, latest_at) VALUES (${publicId}, ${"中文事件标题 " + T}, now(), now()) RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`
    INSERT INTO facts (public_id, story_id, title) VALUES (${"fact-" + T}, ${story!.id}, ${"中文事实 " + T}) RETURNING id`;
  await sql`INSERT INTO fact_articles (fact_id, article_id, role) VALUES (${fact!.id}, ${id}, 'report')`;
  await sql`UPDATE publications SET story_id = ${story!.id}, fact_id = ${fact!.id} WHERE article_id = ${id}`;

  const en = await get(`/api/site/items/${id}?lang=en`);
  assert.equal(en.status, 200);
  assert.equal(CJK.test(en.body), false, `英文详情载荷不能有中文：${en.body.slice(0, 400)}`);
  const data = JSON.parse(en.body);
  assert.equal(data.title, `English headline ${T}`);
  assert.equal(data.summary, `English summary ${T}`);
  assert.equal(data.source.name, "example.com", "缺 nameEn 的中文信源名落到域名");
  assert.equal(data.story, null, "没有英文标题的事件不能把中文标题带进英文详情");
  assert.equal(data.originalTitle, null, "中文原题不在英文响应里出现");

  const zh = await get(`/api/site/items/${id}`);
  assert.equal(zh.status, 200);
  assert.ok(zh.body.includes("中文标题 2"));
  assert.ok(zh.body.includes("中文事件标题"));
  assert.ok(zh.body.includes("中文原标题"));
  assert.ok(zh.body.includes("中文来源名"));
});

test("有英文原题与英文原文的条目直接用英文原内容，不拿中文摘要兜底", async () => {
  const id = await createArticle(5, { englishBody: true });
  const en = await get(`/api/site/items/${id}?lang=en`);
  assert.equal(en.status, 200);
  assert.equal(CJK.test(en.body), false, "英文原题/原文条目也不能夹中文");
  const data = JSON.parse(en.body);
  assert.equal(data.title, "Source title 5");
  assert.equal(data.summary, null, "没有英文摘要时不回退中文摘要");
});

test("主题列表与详情在 lang=en 下只发英文；中文接口仍发中文", async () => {
  const [before] = await sql<{ dormant_at: Date | null }[]>`SELECT dormant_at FROM topics WHERE slug = ${TOPIC_SLUG}`;
  originalDormant = before?.dormant_at ?? null;
  await sql`UPDATE topics SET dormant_at = NULL WHERE slug = ${TOPIC_SLUG}`;
  const en = await get("/api/site/topics?lang=en");
  assert.equal(en.status, 200);
  assert.equal(CJK.test(en.body), false, "英文主题接口不能有中文名/说明/分组");
  const enData = JSON.parse(en.body) as { topics: Array<{ name: string; definition: string; nameEn?: string }>; groups: Array<{ name: string; blurb: string }> };
  assert.ok(enData.topics.length > 0);
  assert.ok(enData.topics.every((t) => !CJK.test(t.name) && !CJK.test(t.definition)));
  assert.ok(enData.groups.every((g) => !CJK.test(g.name) && !CJK.test(g.blurb)));

  const zh = await get("/api/site/topics?lang=zh");
  assert.equal(zh.status, 200);
  const zhData = JSON.parse(zh.body) as { topics: Array<{ name: string; definition: string }>; groups: Array<{ name: string }> };
  assert.ok(zhData.topics.some((t) => CJK.test(t.name) && CJK.test(t.definition)), "中文主题接口保留中文");
  assert.ok(zhData.groups.some((g) => CJK.test(g.name)));

  const detailEn = await get("/api/site/topics/earthquakes?lang=en");
  if (detailEn.status === 200) assert.equal(CJK.test(detailEn.body), false, "英文主题详情不能有中文");
  const detailZh = await get("/api/site/topics/earthquakes?lang=zh");
  if (detailZh.status === 200) assert.ok(CJK.test(detailZh.body), "中文主题详情保持中文");
});

test("changelog 英文投影只返回英文条目与英文类型，中文数据不变", async () => {
  const zh = withVersionNumbers(loadChangelog());
  const en = changelogForLang(zh, "en");
  assert.ok(en.releases.length > 0);
  assert.equal(en.releases.length, zh.releases.length, "现有每条都有英文版");
  assert.equal(CJK.test(JSON.stringify(en)), false, "英文 changelog 不能含中文");
  assert.ok(en.releases.every((r) => !("en" in r)), "英文投影不再夹带中文正文字段");
  assert.ok(zh.releases.some((r) => CJK.test(r.title)), "中文 changelog 仍保留中文");
  // 投影不改变与中文对齐的版本号
  for (const r of en.releases.slice(0, 20)) {
    const same = zh.releases.find((z) => z.date === r.date && z.time === r.time && z.version === r.version);
    assert.ok(same, "版本号必须与中文列表一致");
  }
  const apiEn = await get("/api/site/changelog?lang=en");
  assert.equal(apiEn.status, 200);
  assert.equal(CJK.test(apiEn.body), false);
  const apiZh = await get("/api/site/changelog?lang=zh");
  assert.ok(CJK.test(apiZh.body));
});

test("英文日报引用角色与版块标签均为英文；中文日报保留中文", async () => {
  const id = await createArticle(3, { englishBody: true });
  await sql`UPDATE publications SET title_en = ${"English report item " + T}, summary_en = ${"English report summary " + T}, english_source_revision = revision WHERE article_id = ${id}`;
  const content = {
    lead: { title: "中文日报头条", leadParagraph: "中文导语" },
    sections: [{ label: "自然地理", items: [{ itemId: id, title: "中文引用标题", summary: "中文引用摘要", sourceName: "中文来源名", role: "媒体", sourceUrl: "https://example.com/x" }] }],
    flashes: [],
  };
  const contentEn = {
    lead: { title: "English daily lead", leadParagraph: "English lead paragraph." },
    sections: [{ label: "Physical geography", summary: null }],
    citations: [{ itemId: id, title: `English report item ${T}`, summary: "English report summary", sourceName: "example.com", role: "媒体" }],
  };
  await sql`INSERT INTO reports (kind, key, window_start, window_end, content, content_en, generated_at, origin, revision, revision_en)
            VALUES ('daily', ${REPORT_KEY}, now() - interval '1 day', now(), ${sql.json(content)}, ${sql.json(contentEn)}, now(), 'manual', 1, 1)`;

  const en = await get(`/api/site/reports/daily/${REPORT_KEY}?lang=en`);
  assert.equal(en.status, 200, en.body.slice(0, 300));
  assert.equal(CJK.test(en.body), false, "英文日报载荷不能有中文");
  const enData = JSON.parse(en.body);
  assert.equal(enData.sections[0].label, "Physical geography");
  assert.equal(enData.sections[0].items[0].role, "Media", "中文角色快照投影成英文");

  const zh = await get(`/api/site/reports/daily/${REPORT_KEY}?lang=zh`);
  assert.equal(zh.status, 200);
  assert.ok(zh.body.includes("中文日报头条"));
  assert.ok(zh.body.includes("自然地理"));
  assert.ok(zh.body.includes("媒体"));
});

test("英文 feed 分类名用英文标签且不混入中文", async () => {
  const id = await createArticle(4, { englishBody: true });
  await sql`UPDATE publications SET title_en = ${"English feed item " + T}, summary_en = ${"English feed summary " + T}, english_source_revision = revision WHERE article_id = ${id}`;
  const feed = await get("/en/feed.xml");
  assert.equal(feed.status, 200);
  assert.equal(CJK.test(feed.body), false, "英文 RSS 不能含中文");
  assert.ok(feed.body.includes("Physical geography") || feed.body.includes("GIS") || feed.body.includes("Frontier research"));
});
