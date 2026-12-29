// Persistence and periodic refresh for article_paper_pdfs (see paper-pdf.ts for the resolver).
// Only rows with status='available' are ever shown on the site; every other state is cached so a
// missing or failed lookup is not repeated on the next sweep or page view.
import { sql } from "../db.ts";
import { createPacer, resolvePaperPdf, type PaperPdfDeps, type PaperPdfReason, type PaperPdfResolution } from "./paper-pdf.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Hours to wait before retrying a transient failure: 1h, 6h, 24h, 72h, then weekly. */
export const PAPER_PDF_BACKOFF_HOURS = [1, 6, 24, 72, 168] as const;
export const PAPER_PDF_AVAILABLE_RECHECK_DAYS = 30;
export const PAPER_PDF_NONE_RECHECK_DAYS = 30;
export const PAPER_PDF_NOT_PAPER_RECHECK_DAYS = 365;

/** When the next attempt/check is due, derived from the new result and consecutive failures so far. */
export function paperPdfCheckAfter(result: PaperPdfResolution, failuresBefore = 0, now: Date = new Date()): Date {
  if (result.status === "available") return new Date(now.getTime() + PAPER_PDF_AVAILABLE_RECHECK_DAYS * DAY_MS);
  if (result.status === "none") {
    const days = result.reason === "not_paper" ? PAPER_PDF_NOT_PAPER_RECHECK_DAYS : PAPER_PDF_NONE_RECHECK_DAYS;
    return new Date(now.getTime() + days * DAY_MS);
  }
  const index = Math.min(Math.max(failuresBefore, 0), PAPER_PDF_BACKOFF_HOURS.length - 1);
  return new Date(now.getTime() + PAPER_PDF_BACKOFF_HOURS[index]! * HOUR_MS);
}

export interface SavePaperPdfOptions {
  /** Consecutive failures already stored for this article (0 for a new row). */
  failuresBefore?: number;
  now?: Date;
}

export async function savePaperPdfResolution(articleId: string, result: PaperPdfResolution, opts: SavePaperPdfOptions = {}): Promise<void> {
  const now = opts.now ?? new Date();
  const failuresBefore = opts.failuresBefore ?? 0;
  const failures = result.status === "error" ? failuresBefore + 1 : 0;
  const checkAfter = paperPdfCheckAfter(result, failuresBefore, now);
  const available = result.status === "available" && !!result.pdfUrl && !!result.source;
  const status = result.status === "available" && !available ? "none" : result.status;
  await sql`
    INSERT INTO article_paper_pdfs (
      article_id, status, reason, doi, arxiv_id, pmcid, pdf_url, pdf_source, pdf_license, pdf_host_type,
      verified_by, attempts, last_error, check_after, checked_at, updated_at
    ) VALUES (
      ${articleId}, ${status}, ${status === "none" && result.status === "available" ? "no_direct_pdf" : result.reason},
      ${result.doi}, ${result.arxivId}, ${result.pmcid},
      ${available ? result.pdfUrl : null}, ${available ? result.source : null}, ${available ? result.license : null}, ${available ? result.hostType : null},
      ${available ? "http_pdf" : null}, ${failures}, ${status === "error" ? result.error : null},
      ${checkAfter}, ${now}, ${now}
    )
    ON CONFLICT (article_id) DO UPDATE SET
      status = EXCLUDED.status,
      reason = EXCLUDED.reason,
      doi = EXCLUDED.doi,
      arxiv_id = EXCLUDED.arxiv_id,
      pmcid = EXCLUDED.pmcid,
      pdf_url = EXCLUDED.pdf_url,
      pdf_source = EXCLUDED.pdf_source,
      pdf_license = EXCLUDED.pdf_license,
      pdf_host_type = EXCLUDED.pdf_host_type,
      verified_by = EXCLUDED.verified_by,
      attempts = EXCLUDED.attempts,
      last_error = EXCLUDED.last_error,
      check_after = EXCLUDED.check_after,
      checked_at = EXCLUDED.checked_at,
      updated_at = EXCLUDED.updated_at
  `;
}

export interface PendingPaperPdfRow {
  articleId: string;
  url: string;
  title: string | null;
  originalTitle: string | null;
  failures: number;
}

/** Frontier publications that have no cached row yet, or whose check_after has come due. */
export async function pendingPaperPdfRows(limit: number, now: Date = new Date(), articleIds?: string[]): Promise<PendingPaperPdfRow[]> {
  const bounded = Math.max(1, Math.min(Math.trunc(limit), 1000));
  const only = articleIds && articleIds.length > 0 ? sql`AND p.article_id = ANY(${articleIds}::text[])` : sql``;
  return sql<PendingPaperPdfRow[]>`
    SELECT p.article_id AS "articleId", p.url, p.title, p.original_title AS "originalTitle", coalesce(pp.attempts, 0)::int AS failures
    FROM publications p
    LEFT JOIN article_paper_pdfs pp ON pp.article_id = p.article_id
    WHERE p.category = 'frontier'
      AND p.visibility = 'public'
      AND (pp.article_id IS NULL OR pp.check_after <= ${now})
      ${only}
    ORDER BY (pp.article_id IS NULL) DESC, p.timeline_at DESC
    LIMIT ${bounded}`;
}

export interface PaperPdfCounts {
  total: number;
  available: number;
  none: number;
  error: number;
  notPaper: number;
  pending: number;
}

export async function paperPdfCounts(now: Date = new Date()): Promise<PaperPdfCounts> {
  const [row] = await sql<{ total: number; available: number; none: number; error: number; not_paper: number; pending: number }[]>`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE status = 'available')::int AS available,
      count(*) FILTER (WHERE status = 'none')::int AS none,
      count(*) FILTER (WHERE status = 'error')::int AS error,
      count(*) FILTER (WHERE reason = 'not_paper')::int AS not_paper,
      (SELECT count(*)::int FROM publications p
        LEFT JOIN article_paper_pdfs pp ON pp.article_id = p.article_id
        WHERE p.category = 'frontier' AND p.visibility = 'public'
          AND (pp.article_id IS NULL OR pp.check_after <= ${now})) AS pending
    FROM article_paper_pdfs`;
  return {
    total: row?.total ?? 0,
    available: row?.available ?? 0,
    none: row?.none ?? 0,
    error: row?.error ?? 0,
    notPaper: row?.not_paper ?? 0,
    pending: row?.pending ?? 0,
  };
}

export interface RefreshPaperPdfOptions {
  limit?: number;
  concurrency?: number;
  now?: Date;
  deps?: PaperPdfDeps;
  /** Tests turn the polite pacer off; production and the backfill keep it on. */
  pacing?: boolean;
  /** Optional scope (used by tests and one-off manual repairs); omitted in production sweeps. */
  articleIds?: string[];
}

export interface RefreshPaperPdfSummary {
  scanned: number;
  processed: number;
  available: number;
  none: number;
  errors: number;
}

function errorResult(error: unknown): PaperPdfResolution {
  return {
    status: "error",
    reason: "internal",
    doi: null,
    arxivId: null,
    pmcid: null,
    pdfUrl: null,
    source: null,
    license: null,
    hostType: null,
    verifiedBy: null,
    error: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Resolve a bounded batch of pending frontier items (new rows + due rechecks). Polite by default:
 * one Unpaywall call per ~280 ms, one Semantic Scholar call per 1.1 s, one Crossref call per 150 ms.
 */
export async function refreshPendingPaperPdfs(opts: RefreshPaperPdfOptions = {}): Promise<RefreshPaperPdfSummary> {
  const now = opts.now ?? new Date();
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 500));
  const rows = await pendingPaperPdfRows(limit, now, opts.articleIds);
  const summary: RefreshPaperPdfSummary = { scanned: rows.length, processed: 0, available: 0, none: 0, errors: 0 };
  if (rows.length === 0) return summary;

  const deps: PaperPdfDeps = opts.pacing === false
    ? { ...opts.deps }
    : { paceUnpaywall: createPacer(280), paceS2: createPacer(1100), paceCrossref: createPacer(150), ...opts.deps };

  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 1, 8));
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= rows.length) return;
      const row = rows[index]!;
      let result: PaperPdfResolution;
      try {
        result = await resolvePaperPdf(
          { articleId: row.articleId, url: row.url, title: row.title, originalTitle: row.originalTitle },
          deps,
        );
      } catch (error) {
        result = errorResult(error);
      }
      try {
        await savePaperPdfResolution(row.articleId, result, { failuresBefore: row.failures, now });
      } catch (error) {
        console.error("paper-pdf: failed to save resolution", row.articleId, error instanceof Error ? error.message : String(error));
        summary.errors += 1;
        summary.processed += 1;
        continue;
      }
      if (result.status === "available") summary.available += 1;
      else if (result.status === "none") summary.none += 1;
      else summary.errors += 1;
      summary.processed += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, () => worker()));
  return summary;
}

export type { PaperPdfReason };
