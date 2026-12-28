// geohot-export: the separate, low-priority export renderer (systemd unit geohot-export.service).
// Loopback only. One render at a time, a short bounded queue, and every job can be cancelled by its
// caller (HTTP disconnect or the per-job timeout). The API process calls POST /render on a cache
// miss and streams the resulting file from the shared cache directory — it never loads pdfkit/docx.
import http from "node:http";
import { stat } from "node:fs/promises";
import { ARTICLE_ID_PATTERN } from "@aihot/contracts/taxonomy";
import type { ReportKind, SiteLang } from "@aihot/contracts/site";
import { closeDb } from "@aihot/backend/db";
import { exportCacheDir, exportCacheFile, exportFingerprint, hasCachedExport, sweepExportCache, writeCachedExport } from "@aihot/backend/export/cache";
import { buildItemExportData, buildReportExportData } from "@aihot/backend/export/data";
import { ExportAbortedError, throwIfAborted } from "@aihot/backend/export/errors";
import { renderExport } from "@aihot/backend/export/render";
import type { ExportData, ExportFormat } from "@aihot/backend/export/types";

const HOST = process.env.EXPORT_SERVICE_HOST || "127.0.0.1";
const PORT = Number.parseInt(process.env.EXPORT_SERVICE_PORT || "3100", 10);
const MAX_BODY = 8192;
const MAX_QUEUE = Math.max(1, Number.parseInt(process.env.EXPORT_QUEUE_MAX || "8", 10) || 8);
const JOB_TIMEOUT_MS = Math.max(5_000, Number.parseInt(process.env.EXPORT_JOB_TIMEOUT_MS || "25000", 10) || 25_000);
const REQUEST_WAIT_MS = JOB_TIMEOUT_MS + 2_000;
const SWEEP_INTERVAL_MS = 10 * 60_000;
const REPORT_KINDS = new Set(["daily", "weekly", "monthly"]);
const REPORT_KEY = /^\d{4}-(\d{2}(-\d{2})?|W\d{2})$/;

interface RenderRequest {
  type: "item" | "report";
  lang: SiteLang;
  format: ExportFormat;
  fingerprint: string;
  id?: string;
  kind?: ReportKind;
  key?: string;
}
interface JobResult { ok: boolean; code?: string; bytes?: number; cached?: boolean; error?: string }
class ExportStaleError extends Error {}
class ExportNotFoundError extends Error {}

function log(level: "info" | "warn" | "error", msg: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ level, msg, ...extra }));
}

function parseRenderRequest(raw: unknown): RenderRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const format = r.format, lang = r.lang, type = r.type, fingerprint = r.fingerprint;
  if (type !== "item" && type !== "report") return null;
  if (format !== "pdf" && format !== "docx") return null;
  if (lang !== "zh" && lang !== "en") return null;
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint)) return null;
  if (type === "item") {
    if (typeof r.id !== "string" || !ARTICLE_ID_PATTERN.test(r.id)) return null;
    return { type, lang, format, fingerprint, id: r.id };
  }
  if (typeof r.kind !== "string" || !REPORT_KINDS.has(r.kind) || typeof r.key !== "string" || !REPORT_KEY.test(r.key)) return null;
  return { type, lang, format, fingerprint, kind: r.kind as ReportKind, key: r.key };
}

async function runJob(req: RenderRequest, signal: AbortSignal): Promise<JobResult> {
  const data: ExportData | null = req.type === "item"
    ? await buildItemExportData(req.id!, req.lang)
    : await buildReportExportData(req.kind!, req.key!, req.lang);
  throwIfAborted(signal);
  if (!data) throw new ExportNotFoundError("not found");
  const fp = exportFingerprint(data, req.format);
  if (fp !== req.fingerprint) throw new ExportStaleError("snapshot changed");
  const file = exportCacheFile(data, req.format, fp);
  if (await hasCachedExport(file)) return { ok: true, bytes: (await stat(file)).size, cached: true };
  const started = Date.now();
  const buf = await renderExport(data, req.format, { signal, now: new Date() });
  throwIfAborted(signal);
  await writeCachedExport(file, buf);
  log("info", "rendered", { type: req.type, format: req.format, lang: req.lang, ms: Date.now() - started, bytes: buf.length });
  return { ok: true, bytes: buf.length };
}

/* ------------------------------ single-slot queue ------------------------------ */
interface Job {
  key: string;
  request: RenderRequest;
  controller: AbortController;
  waiters: number;
  done: boolean;
  promise: Promise<JobResult>;
  resolve: (r: JobResult) => void;
}
const inflight = new Map<string, Job>();
const queue: Job[] = [];
let active: Job | null = null;
let jobsSinceSweep = 0;

function finishJob(job: Job, result: JobResult): void {
  if (job.done) return;
  job.done = true;
  inflight.delete(job.key);
  job.resolve(result);
}
function cancelQueued(job: Job): void {
  const i = queue.indexOf(job);
  if (i >= 0) queue.splice(i, 1);
  finishJob(job, { ok: false, code: "cancelled" });
}
function getOrCreateJob(request: RenderRequest): Job | { busy: true } {
  const key = `${request.type}:${request.id ?? request.kind + ":" + request.key}:${request.lang}:${request.format}:${request.fingerprint}`;
  const found = inflight.get(key);
  if (found) return found;
  if (queue.length >= MAX_QUEUE) return { busy: true };
  let resolve!: (r: JobResult) => void;
  const promise = new Promise<JobResult>((r) => { resolve = r; });
  const job: Job = { key, request, controller: new AbortController(), waiters: 0, done: false, promise, resolve };
  inflight.set(key, job);
  queue.push(job);
  // Defer the pump until the caller has registered its waiter: pump() cancels a job with no waiters,
  // and the handler increments job.waiters right after this function returns.
  queueMicrotask(pump);
  return job;
}
function pump(): void {
  if (active) return;
  const next = queue.shift();
  if (!next) return;
  if (next.waiters <= 0) { finishJob(next, { ok: false, code: "cancelled" }); pump(); return; }
  active = next;
  const timer = setTimeout(() => next.controller.abort(), JOB_TIMEOUT_MS);
  void (async () => {
    let result: JobResult;
    try {
      result = await runJob(next.request, next.controller.signal);
    } catch (error) {
      if (error instanceof ExportAbortedError || next.controller.signal.aborted) result = { ok: false, code: "timeout", error: "aborted" };
      else if (error instanceof ExportStaleError) result = { ok: false, code: "stale" };
      else if (error instanceof ExportNotFoundError) result = { ok: false, code: "not_found" };
      else {
        log("warn", "render failed", { type: next.request.type, format: next.request.format, error: error instanceof Error ? error.message : String(error) });
        result = { ok: false, code: "failed", error: "render failed" };
      }
    } finally {
      clearTimeout(timer);
    }
    active = null;
    finishJob(next, result);
    if (++jobsSinceSweep >= 25) { jobsSinceSweep = 0; void sweep(); }
    pump();
  })();
}
function releaseWaiter(job: Job): void {
  if (job.done || job.waiters <= 0) return;
  job.waiters--;
  if (job.waiters > 0) return;
  if (active === job) job.controller.abort();
  else if (!job.done) cancelQueued(job);
}
async function sweep(): Promise<void> {
  try {
    const res = await sweepExportCache();
    if (res.removed > 0) log("info", "cache sweep", { removed: res.removed, keptMB: Math.round(res.keptBytes / 1048576) });
  } catch (error) {
    log("warn", "cache sweep failed", { error: error instanceof Error ? error.message : String(error) });
  }
}

/* ---------------------------------- HTTP ---------------------------------- */
function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
  res.end(text);
}
async function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

const server = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, active: !!active, queued: queue.length, inflight: inflight.size });
      return;
    }
    if (req.method !== "POST" || url.pathname !== "/render") { sendJson(res, 404, { ok: false, code: "not_found" }); return; }
    let raw: unknown;
    try { raw = await readJson(req); } catch { sendJson(res, 400, { ok: false, code: "bad_request" }); return; }
    const request = parseRenderRequest(raw);
    if (!request) { sendJson(res, 400, { ok: false, code: "bad_request" }); return; }

    // Cache hit: answer immediately without occupying the single render slot.
    const cachedFile = exportCacheFile({ type: request.type }, request.format, request.fingerprint);
    if (await hasCachedExport(cachedFile)) {
      const st = await stat(cachedFile).catch(() => null);
      if (st) { sendJson(res, 200, { ok: true, bytes: st.size, cached: true }); return; }
    }

    const job = getOrCreateJob(request);
    if ("busy" in job) { sendJson(res, 429, { ok: false, code: "queue_full" }); return; }
    job.waiters++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (!job.done) releaseWaiter(job);
    };
    res.on("close", () => { if (!res.writableFinished) release(); });
    let timedOut = false;
    const waitTimer = setTimeout(() => { timedOut = true; release(); sendJson(res, 504, { ok: false, code: "timeout" }); }, REQUEST_WAIT_MS);
    const result = await job.promise;
    clearTimeout(waitTimer);
    if (released && timedOut) return;
    if (result.ok) { sendJson(res, 200, result); return; }
    if (result.code === "stale") { sendJson(res, 409, result); return; }
    if (result.code === "not_found") { sendJson(res, 404, result); return; }
    if (result.code === "timeout") { sendJson(res, 504, result); return; }
    if (result.code === "cancelled") { sendJson(res, 503, { ok: false, code: "cancelled" }); return; }
    sendJson(res, 500, result);
  })().catch((error) => {
    log("error", "request handler failed", { error: error instanceof Error ? error.message : String(error) });
    sendJson(res, 500, { ok: false, code: "internal_error" });
  });
});

server.listen(PORT, HOST, () => {
  log("info", "geohot-export listening", { host: HOST, port: PORT, cacheDir: exportCacheDir(), maxQueue: MAX_QUEUE });
});
void sweep();
const sweepTimer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
sweepTimer.unref();

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.close();
  if (active) active.controller.abort();
  await closeDb().catch(() => {});
  process.exit(0);
}
process.once("SIGTERM", () => { void shutdown(); });
process.once("SIGINT", () => { void shutdown(); });
