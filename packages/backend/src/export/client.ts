// API-side helper: hand a cache miss to the local geohot-export service and wait for the file.
// The API process never loads pdfkit/docx; the exporter owns rendering and the cache directory.
import { positiveInt } from "../config.ts";
import { exportCacheFile, hasCachedExport } from "./cache.ts";
import type { ExportData, ExportFormat } from "./types.ts";

export class ExportUnavailableError extends Error {
  readonly reason: "busy" | "timeout" | "failed" | "stale";
  readonly retryAfter: number;
  constructor(reason: "busy" | "timeout" | "failed" | "stale", message: string, retryAfter = 5) {
    super(message);
    this.name = "ExportUnavailableError";
    this.reason = reason;
    this.retryAfter = retryAfter;
  }
}

export function exportServiceBaseUrl(): string {
  return (process.env.EXPORT_SERVICE_URL || `http://127.0.0.1:${positiveInt(process.env.EXPORT_SERVICE_PORT, "EXPORT_SERVICE_PORT", 3100)}`).replace(/\/$/, "");
}
export function exportRequestTimeoutMs(): number {
  return positiveInt(process.env.EXPORT_REQUEST_TIMEOUT_MS, "EXPORT_REQUEST_TIMEOUT_MS", 20_000);
}

interface RenderReply { ok?: boolean; code?: string; bytes?: number }

async function callRender(payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
  if (signal) signals.push(signal);
  try {
    return await fetch(exportServiceBaseUrl() + "/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.any(signals),
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (signal?.aborted) throw new ExportUnavailableError("timeout", "client disconnected", 0);
    if (name === "TimeoutError" || name === "AbortError") throw new ExportUnavailableError("timeout", "export service timed out");
    throw new ExportUnavailableError("failed", "export service unreachable");
  }
}

/**
 * Return the cache file for this snapshot/format, asking the exporter to render it on a miss.
 * A 409 from the exporter means the snapshot changed between the API's read and the exporter's read;
 * the caller retries with a fresh snapshot.
 */
export async function ensureExportFile(data: ExportData, format: ExportFormat, fingerprint: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<string> {
  const file = exportCacheFile(data, format, fingerprint);
  if (await hasCachedExport(file)) return file;
  const payload = data.type === "item"
    ? { type: "item", id: data.id, lang: data.lang, format, fingerprint }
    : { type: "report", kind: data.kind, key: data.key, lang: data.lang, format, fingerprint };
  const res = await callRender(payload, opts.timeoutMs ?? exportRequestTimeoutMs(), opts.signal);
  if (res.status === 409) throw new ExportUnavailableError("stale", "snapshot changed while rendering", 1);
  if (res.status === 429) throw new ExportUnavailableError("busy", "export queue is full");
  if (res.status === 404) throw new ExportUnavailableError("stale", "export source no longer available", 1);
  if (!res.ok) throw new ExportUnavailableError("failed", `export service returned ${res.status}`, 5);
  const body = (await res.json().catch(() => ({}))) as RenderReply;
  if (!body.ok) throw new ExportUnavailableError("failed", "export service returned an invalid response");
  if (!(await hasCachedExport(file))) throw new ExportUnavailableError("failed", "export finished without a cache file");
  return file;
}
