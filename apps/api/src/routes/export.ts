// Export downloads: /api/site/items/:id/export/:format and /api/site/reports/:kind/:key/export/:format.
// Availability is decided by the same read layer as the page; cache hits are served straight from
// disk, misses are rendered by the separate geohot-export service (never inside this process).
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ARTICLE_ID_PATTERN } from "@aihot/contracts/taxonomy";
import type { ReportKind, SiteLang } from "@aihot/contracts/site";
import {
  exportCacheFile, exportFingerprint, hasCachedExport, isExportFormat, touchCachedExport,
} from "@aihot/backend/export/cache";
import { ensureExportFile, ExportUnavailableError } from "@aihot/backend/export/client";
import { buildItemExportData, buildReportExportData, contentDisposition } from "@aihot/backend/export/data";
import type { ExportData, ExportFormat } from "@aihot/backend/export/types";
import { EXPORT_MIME } from "@aihot/backend/export/version";
import { etagMatches, looseQuery, sendProblem } from "../http/respond.ts";

const REPORT_KINDS = new Set(["daily", "weekly", "monthly"]);
const REPORT_KEY = /^\d{4}-(\d{2}(-\d{2})?|W\d{2})$/;
const EXPORT_RATE_LIMIT = { max: 12, timeWindow: "1 minute" } as const;

/** Private, revalidate-always attachment headers: CDNs must not keep a stale copy after a withdrawal. */
const EXPORT_CACHE_CONTROL = "private, max-age=0, must-revalidate";
function exportEtag(fingerprint: string): string {
  return `W/"export-${fingerprint.slice(0, 32)}"`;
}

function langOf(req: FastifyRequest): SiteLang {
  return looseQuery(req).lang === "en" ? "en" : "zh";
}

function watchClientAbort(req: FastifyRequest, reply: FastifyReply): { signal: AbortSignal; stop: () => void } {
  const ac = new AbortController();
  const onClose = () => { if (!reply.raw.writableFinished) ac.abort(); };
  reply.raw.once("close", onClose);
  req.raw.once("aborted", onClose);
  return { signal: ac.signal, stop: () => { reply.raw.off("close", onClose); req.raw.off("aborted", onClose); } };
}

async function sendExport(req: FastifyRequest, reply: FastifyReply, initial: ExportData | null, format: ExportFormat): Promise<unknown> {
  if (!initial) {
    return sendProblem(req, reply, { status: 404, code: "not_found", detail: "Export is not available for this content.", cacheControl: "public, max-age=60" });
  }
  let data: ExportData = initial;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      // The snapshot changed between the API's read and the exporter's read (409): reload once.
      const fresh: ExportData | null = data.type === "item"
        ? await buildItemExportData(data.id, data.lang)
        : await buildReportExportData(data.kind, data.key, data.lang);
      if (!fresh) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "Export is not available for this content.", cacheControl: "public, max-age=60" });
      data = fresh;
    }
    const fingerprint = exportFingerprint(data, format);
    const etag = exportEtag(fingerprint);
    const cacheHeaders: Record<string, string> = {
      ETag: etag,
      "Cache-Control": EXPORT_CACHE_CONTROL,
      "X-Robots-Tag": "noindex",
    };
    if (etagMatches(req.headers["if-none-match"], etag)) {
      reply.headers(cacheHeaders).code(304);
      return reply.send();
    }
    const file = exportCacheFile(data, format, fingerprint);
    let ready = await hasCachedExport(file);
    if (!ready) {
      const abort = watchClientAbort(req, reply);
      try {
        await ensureExportFile(data, format, fingerprint, { signal: abort.signal });
        ready = true;
      } catch (error) {
        if (error instanceof ExportUnavailableError) {
          if (error.reason === "stale" && attempt === 0) continue;
          if (error.reason === "timeout" && abort.signal.aborted) return reply;
          return sendProblem(req, reply, {
            status: 503, code: error.reason === "busy" ? "export_busy" : "export_unavailable",
            detail: error.reason === "busy" ? "The export queue is busy; retry shortly." : "The export could not be generated right now; retry shortly.",
            retryAfter: error.retryAfter > 0 ? error.retryAfter : 5, cacheControl: "no-store",
          });
        }
        req.log.warn({ err: error }, "export render failed");
        return sendProblem(req, reply, { status: 503, code: "export_unavailable", detail: "The export could not be generated right now; retry shortly.", retryAfter: 5, cacheControl: "no-store" });
      } finally {
        abort.stop();
      }
    }
    let size: number;
    try {
      size = (await stat(file)).size;
    } catch {
      return sendProblem(req, reply, { status: 503, code: "export_unavailable", detail: "The export file disappeared; retry shortly.", retryAfter: 1, cacheControl: "no-store" });
    }
    void touchCachedExport(file);
    reply
      .headers({
        ...cacheHeaders,
        "Content-Type": EXPORT_MIME[format],
        "Content-Disposition": contentDisposition(data, format),
        "Content-Length": String(size),
        "X-Content-Type-Options": "nosniff",
      })
      .code(200);
    return reply.send(createReadStream(file));
  }
  return sendProblem(req, reply, { status: 503, code: "export_unavailable", detail: "The content kept changing while rendering; retry shortly.", retryAfter: 2, cacheControl: "no-store" });
}

export function registerExport(app: FastifyInstance): void {
  app.get("/api/site/items/:id/export/:format", { config: { rateLimit: EXPORT_RATE_LIMIT } }, async (req, reply) => {
    const { id, format } = req.params as { id: string; format: string };
    if (!ARTICLE_ID_PATTERN.test(id) || !isExportFormat(format)) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such export." });
    }
    let data: ExportData | null = null;
    try {
      data = await buildItemExportData(id, langOf(req));
    } catch (error) {
      req.log.warn({ err: error }, "export item lookup failed");
      return sendProblem(req, reply, { status: 503, code: "export_unavailable", detail: "The export could not be prepared right now; retry shortly.", retryAfter: 5, cacheControl: "no-store" });
    }
    return sendExport(req, reply, data, format);
  });

  app.get("/api/site/reports/:kind/:key/export/:format", { config: { rateLimit: EXPORT_RATE_LIMIT } }, async (req, reply) => {
    const { kind, key, format } = req.params as { kind: string; key: string; format: string };
    if (!REPORT_KINDS.has(kind) || !REPORT_KEY.test(key) || !isExportFormat(format)) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such export." });
    }
    let data: ExportData | null = null;
    try {
      data = await buildReportExportData(kind as ReportKind, key, langOf(req));
    } catch (error) {
      req.log.warn({ err: error }, "export report lookup failed");
      return sendProblem(req, reply, { status: 503, code: "export_unavailable", detail: "The export could not be prepared right now; retry shortly.", retryAfter: 5, cacheControl: "no-store" });
    }
    return sendExport(req, reply, data, format);
  });
}
