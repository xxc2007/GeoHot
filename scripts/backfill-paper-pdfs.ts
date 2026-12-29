// Backfill / recheck open-access PDF links for 前沿地理 paper items (article_paper_pdfs).
//
//   node --env-file=.env scripts/backfill-paper-pdfs.ts --dry-run
//   node --env-file=.env scripts/backfill-paper-pdfs.ts --limit 2000 --concurrency 3
//   node --env-file=.env scripts/backfill-paper-pdfs.ts              # everything still pending
//
// Resumable: each resolved row is written immediately with a future check_after, so re-running
// picks up whatever remains. Polite: one Unpaywall call per ~280 ms (<= 3.5/s), one Semantic
// Scholar call per ~1.1 s, one Crossref title lookup per 150 ms (via paper-pdf-store pacers).
// Unpaywall gets its required contact email from PAPER_PDF_EMAIL or SITE.contactEmail.
import { parseArgs } from "node:util";
import { closeDb } from "@aihot/backend/db";
import { defaultPaperPdfEmail } from "@aihot/backend/publication/paper-pdf";
import { paperPdfCounts, refreshPendingPaperPdfs } from "@aihot/backend/publication/paper-pdf-store";

const { values } = parseArgs({
  options: {
    limit: { type: "string", default: "0" },
    concurrency: { type: "string", default: "3" },
    "batch-size": { type: "string", default: "120" },
    "dry-run": { type: "boolean", default: false },
  },
});

const limit = Number(values.limit);
if (!Number.isInteger(limit) || limit < 0) {
  console.error(`--limit 必须是非负整数（0 = 全部待处理；收到 ${values.limit}）`);
  process.exit(2);
}
const concurrency = Number(values.concurrency);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
  console.error(`--concurrency 必须是 1-8 的整数（API 礼貌节流由内置 pacer 保证；收到 ${values.concurrency}）`);
  process.exit(2);
}
const batchSize = Number(values["batch-size"]);
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
  console.error(`--batch-size 必须是 1-500 的整数（收到 ${values["batch-size"]}）`);
  process.exit(2);
}

const email = defaultPaperPdfEmail();
if (!email) {
  console.error("缺少 Unpaywall 联系邮箱：请设置 PAPER_PDF_EMAIL（Unpaywall API 要求带真实邮箱）");
  process.exit(2);
}

const startedAt = Date.now();
try {
  if (values["dry-run"]) {
    const counts = await paperPdfCounts();
    console.log(`[paper-pdf] dry-run ${JSON.stringify(counts)} email=${email.replace(/^(.).*(@.*)$/, "$1***$2")}`);
  } else {
    const totals = { scanned: 0, processed: 0, available: 0, none: 0, errors: 0 };
    let remaining = limit === 0 ? Number.POSITIVE_INFINITY : limit;
    for (;;) {
      if (remaining <= 0) break;
      const take = Math.min(batchSize, remaining);
      const summary = await refreshPendingPaperPdfs({ limit: take, concurrency });
      totals.scanned += summary.scanned;
      totals.processed += summary.processed;
      totals.available += summary.available;
      totals.none += summary.none;
      totals.errors += summary.errors;
      if (Number.isFinite(remaining)) remaining -= summary.scanned;
      if (summary.scanned === 0) break;
      const counts = await paperPdfCounts();
      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      console.log(`[paper-pdf] ${elapsed}s processed=${totals.processed} available=${totals.available} none=${totals.none} errors=${totals.errors} | pending=${counts.pending} rows=${counts.total}`);
      if (summary.scanned < take) break;
      // Small breather between batches so the connection pool and upstreams settle.
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const counts = await paperPdfCounts();
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    console.log(`[paper-pdf] done in ${elapsed}s: processed=${totals.processed} available=${totals.available} none=${totals.none} errors=${totals.errors} pending=${counts.pending} ${JSON.stringify(counts)}`);
  }
} finally {
  await closeDb();
}
