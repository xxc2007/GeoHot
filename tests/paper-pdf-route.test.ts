// Store + API tests for the frontier paper OA PDF cache and its detail projection.
// Runs against the real test database; network is a local fake fetch, so no external calls are made.
import { tag, purgeTagged } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { publishArticle } from "@aihot/backend/publication/publish";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { buildApp } from "../apps/api/src/app.ts";
import type { PaperPdfResolution } from "@aihot/backend/publication/paper-pdf";
import {
  paperPdfCheckAfter,
  pendingPaperPdfRows,
  refreshPendingPaperPdfs,
  savePaperPdfResolution,
} from "@aihot/backend/publication/paper-pdf-store";

const T = tag();
const SOURCE = `paper-pdf-src-${T}`;
let availableId = "";
let noneId = "";
let humanId = "";
let pendingId = "";
let retryId = "";

const app = await buildApp();

function resolution(patch: Partial<PaperPdfResolution>): PaperPdfResolution {
  return {
    status: "none", reason: null, doi: null, arxivId: null, pmcid: null,
    pdfUrl: null, source: null, license: null, hostType: null, verifiedBy: null, error: null,
    ...patch,
  };
}

async function makeItem(suffix: string, category: string, url: string): Promise<string> {
  const title = `论文PDF测试 ${suffix} ${T}`;
  const material = await upsertMaterial({
    sourceId: SOURCE, url, title, bodyHtml: `<p>正文段落 ${T}。</p>`, bodyText: `正文段落 ${T}。`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date(),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, output)
            VALUES (${material.articleId}, 1, 'rule', 'pass', ${category}, ${title}, ${`摘要 ${suffix} ${T}，用于测试。`}, 70, false, ${sql.json({ fact: { title } }) as never})`;
  await publishArticle(material.articleId, { releasedAt: new Date(Date.now() - 60_000) });
  // strict 英文投影：?lang=en 只在有英文标题时打开；补一份英文稿，英文详情的断言才有页面可读。
  await sql`UPDATE publications SET title_en = ${`Paper PDF test ${suffix} ${T}`}, summary_en = ${`Summary ${suffix} ${T}`}, english_source_revision = revision WHERE article_id = ${material.articleId}`;
  return material.articleId;
}

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, next_fetch_at)
             VALUES (${SOURCE}, '论文PDF测试源', 'rss', 'T1', 'editorial', true, '2100-01-01')`;
  availableId = await makeItem("available", "frontier", "https://arxiv.org/abs/2507.12622");
  noneId = await makeItem("none", "frontier", "https://doi.org/10.1177/23998083261502967");
  humanId = await makeItem("human", "human", "https://arxiv.org/abs/2507.00001");
  pendingId = await makeItem("pending", "frontier", "https://www.frontiersin.org/articles/10.3389/feart.2026.2010136");
  retryId = await makeItem("retry", "frontier", "https://doi.org/10.5555/retry." + T);

  await savePaperPdfResolution(availableId, resolution({
    status: "available", doi: null, arxivId: "2507.12622", pdfUrl: "https://arxiv.org/pdf/2507.12622",
    source: "arxiv", verifiedBy: "http_pdf",
  }));
  await savePaperPdfResolution(noneId, resolution({ status: "none", reason: "closed_access", doi: "10.1177/23998083261502967" }));
  // A stale row on a non-frontier item must never surface through the API.
  await savePaperPdfResolution(humanId, resolution({
    status: "available", doi: "10.1038/s41598-026-80580-4", pdfUrl: "https://www.nature.com/articles/s41598-026-80580-4.pdf", source: "publisher",
  }));
});

after(async () => {
  await sql`DELETE FROM articles WHERE source_id = ${SOURCE}`.catch(() => undefined);
  await sql`DELETE FROM sources WHERE id = ${SOURCE}`.catch(() => undefined);
  await purgeTagged(T);
  await app.close();
  await stopBoss();
  await closeDb();
});

function fakePdfFetch(calls: string[] = [], finalUrl?: string): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    if (url.endsWith("/pdf")) {
      const res = new Response("%PDF-1.7 front", { status: 200, headers: { "content-type": "application/pdf" } });
      if (finalUrl) Object.defineProperty(res, "url", { value: finalUrl });
      return res;
    }
    if (url.startsWith("https://api.unpaywall.org/v2/")) return new Response("upstream unavailable", { status: 503 });
    throw new Error("unexpected fetch: " + url);
  }) as typeof fetch;
}

test("check_after: available/none recheck windows and error backoff", () => {
  const now = new Date("2026-12-28T00:00:00Z");
  const available = paperPdfCheckAfter(resolution({ status: "available", pdfUrl: "https://x.example/a.pdf", source: "arxiv" }), 0, now);
  assert.equal(available.getTime() - now.getTime(), 30 * 86_400_000);
  const closed = paperPdfCheckAfter(resolution({ status: "none", reason: "closed_access" }), 0, now);
  assert.equal(closed.getTime() - now.getTime(), 30 * 86_400_000);
  const notPaper = paperPdfCheckAfter(resolution({ status: "none", reason: "not_paper" }), 0, now);
  assert.equal(notPaper.getTime() - now.getTime(), 365 * 86_400_000);
  const hours = (failuresBefore: number) => (paperPdfCheckAfter(resolution({ status: "error", reason: "timeout" }), failuresBefore, now).getTime() - now.getTime()) / 3_600_000;
  assert.equal(hours(0), 1);
  assert.equal(hours(1), 6);
  assert.equal(hours(2), 24);
  assert.equal(hours(3), 72);
  assert.equal(hours(4), 168);
  assert.equal(hours(9), 168, "backoff is capped at a week");
});

test("refresh resolves a pending frontier item once and caches the verified PDF", async () => {
  const calls: string[] = [];
  const final = "https://www.frontiersin.org/articles/10.3389/feart.2026.2010136/pdf";
  const before = await pendingPaperPdfRows(10, new Date(), [pendingId]);
  assert.equal(before.length, 1);
  assert.equal(before[0]!.url, "https://www.frontiersin.org/articles/10.3389/feart.2026.2010136");

  const summary = await refreshPendingPaperPdfs({
    limit: 10, pacing: false, articleIds: [pendingId],
    deps: { fetch: fakePdfFetch(calls, final), email: "oa-test@example.org", timeoutMs: 500 },
  });
  assert.deepEqual(summary, { scanned: 1, processed: 1, available: 1, none: 0, errors: 0 });
  assert.equal(calls.length, 1);

  const [row] = await sql<{ status: string; pdf_url: string | null; pdf_source: string | null; doi: string | null; verified_by: string | null; attempts: number; pdf_url_check: string | null }[]>`
    SELECT status, pdf_url, pdf_source, doi, verified_by, attempts, (pdf_url IS NOT NULL)::text AS pdf_url_check
    FROM article_paper_pdfs WHERE article_id = ${pendingId}`;
  assert.equal(row?.status, "available");
  assert.equal(row?.pdf_url, final);
  assert.equal(row?.pdf_source, "frontiers");
  assert.equal(row?.doi, "10.3389/feart.2026.2010136");
  assert.equal(row?.verified_by, "http_pdf");
  assert.equal(row?.attempts, 0);

  assert.equal((await pendingPaperPdfRows(10, new Date(), [pendingId])).length, 0, "check_after is in the future");
  const again = await refreshPendingPaperPdfs({
    limit: 10, pacing: false, articleIds: [pendingId],
    deps: { fetch: fakePdfFetch(calls), email: "oa-test@example.org", timeoutMs: 500 },
  });
  assert.equal(again.scanned, 0);
  assert.equal(calls.length, 1, "a cached row is not requested again");
});

test("failed resolutions back off and are not retried before check_after", async () => {
  const calls: string[] = [];
  const deps = { fetch: fakePdfFetch(calls), email: "oa-test@example.org", timeoutMs: 500 };
  const t0 = new Date();
  const first = await refreshPendingPaperPdfs({ limit: 10, pacing: false, articleIds: [retryId], deps, now: t0 });
  assert.deepEqual(first, { scanned: 1, processed: 1, available: 0, none: 0, errors: 1 });
  let [row] = await sql<{ status: string; reason: string | null; attempts: number; check_after: Date }[]>`
    SELECT status, reason, attempts, check_after FROM article_paper_pdfs WHERE article_id = ${retryId}`;
  assert.equal(row?.status, "error");
  assert.equal(row?.reason, "server_error");
  assert.equal(row?.attempts, 1);
  assert.ok(row!.check_after.getTime() - t0.getTime() >= 3_500_000 && row!.check_after.getTime() - t0.getTime() <= 3_700_000, "first failure waits ~1h");

  const early = await refreshPendingPaperPdfs({ limit: 10, pacing: false, articleIds: [retryId], deps, now: new Date(t0.getTime() + 60_000) });
  assert.equal(early.scanned, 0);
  const later = await refreshPendingPaperPdfs({ limit: 10, pacing: false, articleIds: [retryId], deps, now: new Date(t0.getTime() + 2 * 3_600_000) });
  assert.equal(later.scanned, 1);
  [row] = await sql<{ status: string; reason: string | null; attempts: number; check_after: Date }[]>`
    SELECT status, reason, attempts, check_after FROM article_paper_pdfs WHERE article_id = ${retryId}`;
  assert.equal(row?.attempts, 2);
  assert.equal(row?.status, "error");
  assert.equal(calls.length, 2, "one Unpaywall call per attempt, no repeated burst");
});

test("detail API returns paperPdf in zh and en only for verified frontier rows", async () => {
  for (const suffix of ["", "?lang=en", "/original"]) {
    const res = await app.inject({ method: "GET", url: `/api/site/items/${availableId}${suffix}` });
    assert.equal(res.statusCode, 200, suffix + " " + res.body.slice(0, 200));
    const body = res.json() as { paperPdf?: { url: string; source: string; license: string | null } };
    assert.deepEqual(body.paperPdf, { url: "https://arxiv.org/pdf/2507.12622", source: "arxiv", license: null }, suffix || "zh");
  }

  const none = await app.inject({ method: "GET", url: `/api/site/items/${noneId}` });
  assert.equal(none.statusCode, 200);
  assert.equal("paperPdf" in (none.json() as Record<string, unknown>), false, "no placeholder field for entries without a PDF");

  const human = await app.inject({ method: "GET", url: `/api/site/items/${humanId}` });
  assert.equal(human.statusCode, 200);
  assert.equal("paperPdf" in (human.json() as Record<string, unknown>), false, "non-frontier items never expose paperPdf");

  // A malformed cached URL is rejected by the read layer (defence in depth against bad rows).
  await sql`UPDATE article_paper_pdfs SET pdf_url = 'javascript:alert(1)' WHERE article_id = ${availableId}`;
  try {
    const bad = await app.inject({ method: "GET", url: `/api/site/items/${availableId}` });
    assert.equal(bad.statusCode, 200);
    assert.equal("paperPdf" in (bad.json() as Record<string, unknown>), false);
  } finally {
    await sql`UPDATE article_paper_pdfs SET pdf_url = 'https://arxiv.org/pdf/2507.12622' WHERE article_id = ${availableId}`;
  }

  const missing = await app.inject({ method: "GET", url: "/api/site/items/not-a-valid-id" });
  assert.equal(missing.statusCode, 404);
});
