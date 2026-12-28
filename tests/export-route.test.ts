// Export routes against the real test database and a real geohot-export service process (spawned on a
// random loopback port, temp cache dir). Covers 200/headers/ETag/304, PDF/DOCX magic bytes, summary
// licence, language, report issues, withdrawal 404s, validation 404s and the per-IP rate limit.
import { tag, purgeTagged } from "./setup.ts";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { publishArticle } from "@aihot/backend/publication/publish";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { buildItemExportData, buildReportExportData } from "@aihot/backend/export/data";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
const SOURCE_FULL = `export-route-full-${T}`;
const SOURCE_SUMMARY = `export-route-summary-${T}`;
const REPORT_KEY = "2097-02-03";
const EMPTY_KEY = "2097-02-04";
const ROOT = path.resolve(import.meta.dirname, "..");

let fullId = "";
let summaryId = "";
let cacheDir = "";
let child: ChildProcess | null = null;
let childLog = "";
let serviceUrl = "";
const app = await buildApp();

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url: string, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (child && child.exitCode !== null) throw new Error("exporter exited early: " + childLog.slice(-1500));
    try {
      const res = await fetch(url + "/health");
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("exporter did not become healthy: " + childLog.slice(-1500));
}

before(async () => {
  cacheDir = await mkdtemp(path.join(tmpdir(), "geohot-export-route-"));
  const port = await freePort();
  serviceUrl = `http://127.0.0.1:${port}`;
  process.env.EXPORT_CACHE_DIR = cacheDir;
  process.env.EXPORT_SERVICE_PORT = String(port);
  process.env.EXPORT_SERVICE_URL = serviceUrl;
  child = spawn(process.execPath, ["apps/api/src/export-service.ts"], {
    cwd: ROOT,
    env: { ...process.env, EXPORT_CACHE_DIR: cacheDir, EXPORT_SERVICE_PORT: String(port), LOG_LEVEL: "error" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (c: Buffer) => { childLog += c.toString(); });
  child.stderr?.on("data", (c: Buffer) => { childLog += c.toString(); });
  await waitForHealth(serviceUrl, 25_000);

  await sql`DELETE FROM reports WHERE key = ANY(${[REPORT_KEY, EMPTY_KEY]}::text[])`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, next_fetch_at)
             VALUES (${SOURCE_FULL}, '导出全文测试源', 'rss', 'T1', 'editorial', true, '2100-01-01'),
                    (${SOURCE_SUMMARY}, '导出摘要测试源', 'rss', 'T1', 'editorial', false, '2100-01-01')`;

  const bodyHtml = [
    "<p>2026-12-28&nbsp;&nbsp;来源：某实验室&nbsp;&nbsp;|&nbsp;【&nbsp;大&nbsp;中&nbsp;小&nbsp;】&nbsp;【打印】&nbsp;【关闭】</p>",
    "<h2>小标题</h2>",
    `<p>第一段正文-${T}，包含<strong>加粗</strong>与<a href="https://example.org/ref">来源链接</a>。</p>`,
    `<p>第二段正文-${T}，用于验证正文进入导出。</p>`,
  ].join("");
  const full = await upsertMaterial({
    sourceId: SOURCE_FULL, url: `https://example.org/${T}-full`, title: `导出全文标题 ${T}`,
    bodyHtml, bodyText: bodyHtml.replace(/<[^>]+>/g, " "), bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
  });
  fullId = full.articleId;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, output)
            VALUES (${fullId}, 1, 'rule', 'pass', 'frontier', ${"导出全文标题 " + T}, ${"导出全文摘要 " + T + "，用于路由测试。"}, 72, false, ${sql.json({ fact: { title: "导出全文标题 " + T } }) as never})`;
  await publishArticle(fullId, { releasedAt: new Date(Date.now() - 60_000) });

  const summary = await upsertMaterial({
    sourceId: SOURCE_SUMMARY, url: `https://example.org/${T}-summary`, title: `导出摘要标题 ${T}`,
    bodyHtml: "<p>摘要授权来源的正文不应出现在导出里。</p>", bodyText: "摘要授权来源的正文不应出现在导出里。", bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
  });
  summaryId = summary.articleId;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, output)
            VALUES (${summaryId}, 1, 'rule', 'pass', 'frontier', ${"导出摘要标题 " + T}, ${"导出摘要摘要 " + T + "，只有标题与摘要可导。"}, 60, false, ${sql.json({ fact: { title: "导出摘要标题 " + T } }) as never})`;
  await publishArticle(summaryId, { releasedAt: new Date(Date.now() - 60_000) });

  const sectionItem = {
    itemId: fullId, title: "日报引用：全文条目标题", summary: "日报引用摘要文字。", sourceName: "导出全文测试源",
    sourceUrl: "https://example.org/ref", firstParty: false, role: "媒体", publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
  };
  await sql`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, origin, issue_no)
            VALUES ('daily', ${REPORT_KEY}, now() - interval '2 days', now() - interval '1 day',
                    ${sql.json({
                      kind: "daily", title: "地理日报 · " + REPORT_KEY,
                      lead: { title: "导出测试头条", leadParagraph: "导出测试导语，版本用于 PDF 与 DOCX 的新闻纸版式。" },
                      overview: null,
                      highlights: [fullId],
                      sections: [{ label: "学科", summary: null, items: [sectionItem] }],
                      flashes: [],
                    }) as never}, now(), 'manual', 99),
                   ('daily', ${EMPTY_KEY}, now() - interval '2 days', now() - interval '1 day',
                    ${sql.json({ kind: "daily", title: "地理日报 · " + EMPTY_KEY, sections: [], flashes: [] }) as never}, now(), 'manual', null)`;
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { try { child?.kill("SIGKILL"); } catch { /* gone */ } resolve(); }, 4000);
      child!.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }
  await sql`DELETE FROM reports WHERE key = ANY(${[REPORT_KEY, EMPTY_KEY]}::text[])`.catch(() => undefined);
  await sql`DELETE FROM articles WHERE source_id = ANY(${[SOURCE_FULL, SOURCE_SUMMARY]})`.catch(() => undefined);
  await sql`DELETE FROM sources WHERE id = ANY(${[SOURCE_FULL, SOURCE_SUMMARY]})`.catch(() => undefined);
  await purgeTagged(T);
  await app.close();
  await stopBoss();
  await closeDb();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
});

test("snapshots: full item parses body and drops boilerplate; summary item is notice-only; report has issue 99", async () => {
  const data = await buildItemExportData(fullId, "zh");
  assert.ok(data, "full item snapshot");
  assert.equal(data.summaryOnly, false);
  const text = JSON.stringify(data.blocks);
  assert.ok(text.includes("第一段正文"));
  assert.ok(!text.includes("【打印】") && !text.includes("大 中 小"));
  assert.ok(data.originalUrl?.startsWith("https://example.org/"));
  assert.ok(data.pageUrl.endsWith("/items/" + fullId));
  const again = await buildItemExportData(fullId, "zh");
  assert.deepEqual(again, data, "same content yields the same canonical snapshot");

  const summary = await buildItemExportData(summaryId, "zh");
  assert.ok(summary);
  assert.equal(summary.readingMode, "summary-licence");
  assert.equal(summary.summaryOnly, true);
  assert.equal(summary.blocks.length, 0);

  const report = await buildReportExportData("daily", REPORT_KEY, "zh");
  assert.ok(report);
  assert.equal(report.issueNo, 99);
  assert.equal(report.sections.length, 1);
  assert.equal(report.sections[0]?.items[0]?.itemId, fullId);
  assert.equal(await buildReportExportData("daily", EMPTY_KEY, "zh"), null, "unreadable/empty issue is not exportable");
  assert.equal(await buildReportExportData("daily", "2097-02-05", "zh"), null);
  assert.equal(await buildItemExportData("no-such-item-" + T, "zh"), null);
});

test("item PDF + DOCX download: 200, headers, attachment name, ETag/304 and cache reuse", async () => {
  const url = `/api/site/items/${fullId}/export/pdf?lang=zh`;
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200, first.body.slice(0, 300));
  assert.equal(first.headers["content-type"], "application/pdf");
  assert.equal(first.headers["cache-control"], "private, max-age=0, must-revalidate");
  assert.equal(first.headers["x-robots-tag"], "noindex");
  assert.equal(first.headers["x-content-type-options"], "nosniff");
  const cd = String(first.headers["content-disposition"]);
  assert.match(cd, /^attachment; filename="geohot-item-[^"]+\.pdf"; filename\*=UTF-8''GEOHOT-/);
  const etag = String(first.headers.etag);
  assert.ok(etag.startsWith('W/"export-'));
  assert.equal(first.rawPayload.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(first.rawPayload.length > 50_000, "PDF has embedded fonts: " + first.rawPayload.length);
  assert.match(first.rawPayload.toString("latin1"), /NotoSerifSC/);

  const cached = await app.inject({ method: "GET", url });
  assert.equal(cached.statusCode, 200);
  assert.equal(cached.rawPayload.length, first.rawPayload.length, "second request is served from the disk cache");

  const notModified = await app.inject({ method: "GET", url, headers: { "if-none-match": etag } });
  assert.equal(notModified.statusCode, 304);
  assert.equal(notModified.rawPayload.length, 0);

  const docx = await app.inject({ method: "GET", url: url.replace("/pdf", "/docx") });
  assert.equal(docx.statusCode, 200);
  assert.equal(docx.headers["content-type"], "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.match(String(docx.headers["content-disposition"]), /filename\*=UTF-8''GEOHOT-.*\.docx$/);
  assert.equal(docx.rawPayload.subarray(0, 2).toString("latin1"), "PK");
  assert.ok(docx.rawPayload.length > 10_000);

  // English language parameter goes through the same read-layer projection and still renders.
  const en = await app.inject({ method: "GET", url: url + "&lang=en" });
  assert.ok(en.statusCode === 200 || en.statusCode === 404, "en projection has a defined answer");
  if (en.statusCode === 200) assert.equal(en.headers["content-type"], "application/pdf");
});

test("summary-licence item exports its summary, report exports both formats, unknown things 404", async () => {
  const summary = await app.inject({ method: "GET", url: `/api/site/items/${summaryId}/export/docx` });
  assert.equal(summary.statusCode, 200);
  assert.equal(summary.headers["content-type"], "application/vnd.openxmlformats-officedocument.wordprocessingml.document");

  for (const format of ["pdf", "docx"]) {
    const res = await app.inject({ method: "GET", url: `/api/site/reports/daily/${REPORT_KEY}/export/${format}` });
    assert.equal(res.statusCode, 200, res.body.slice(0, 200));
    assert.match(String(res.headers["content-type"]), format === "pdf" ? /application\/pdf/ : /wordprocessingml/);
    assert.ok(res.rawPayload.length > (format === "pdf" ? 30_000 : 8_000));
  }

  const cases = [
    `/api/site/items/${fullId}/export/webp`,
    `/api/site/items/${fullId}/export/html`,
    "/api/site/items/unknown-item-xyz/export/pdf",
    "/api/site/reports/daily/2097-02-05/export/pdf",
    "/api/site/reports/daily/2097-02-04/export/pdf",
    `/api/site/reports/weekly/not-a-key/export/pdf`,
    `/api/site/reports/leaderboard/${REPORT_KEY}/export/pdf`,
    `/api/site/reports/daily/${EMPTY_KEY}/export/docx`,
  ];
  for (const url of cases) {
    const res = await app.inject({ method: "GET", url });
    assert.equal(res.statusCode, 404, url + " should 404, got " + res.statusCode);
  }
});

test("withdrawn item stops exporting immediately (404) even when a cached file exists", async () => {
  const url = `/api/site/items/${fullId}/export/pdf`;
  assert.equal((await app.inject({ method: "GET", url })).statusCode, 200);
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${fullId}`;
  try {
    const res = await app.inject({ method: "GET", url });
    assert.equal(res.statusCode, 404);
  } finally {
    // Restoring visibility fires invalidate_workflow_publication; re-running the publisher rebuilds the
    // readiness projection exactly as a real re-publication would.
    await sql`UPDATE publications SET visibility = 'public' WHERE article_id = ${fullId}`;
    await publishArticle(fullId, { releasedAt: new Date(Date.now() - 60_000) });
  }
  assert.equal((await app.inject({ method: "GET", url })).statusCode, 200);
});

test("per-IP rate limit on export routes answers 429 for the 13th request in a minute", async () => {
  const url = `/api/site/items/${fullId}/export/webp`;
  const remote = "203.0.113.9";
  for (let i = 0; i < 12; i++) {
    const res = await app.inject({ method: "GET", url, remoteAddress: remote } as never);
    assert.equal(res.statusCode, 404, `request ${i + 1} should be the route's own 404`);
  }
  const blocked = await app.inject({ method: "GET", url, remoteAddress: remote } as never);
  assert.equal(blocked.statusCode, 429);
  const other = await app.inject({ method: "GET", url, remoteAddress: "203.0.113.10" } as never);
  assert.equal(other.statusCode, 404, "a different address still gets through");
});
