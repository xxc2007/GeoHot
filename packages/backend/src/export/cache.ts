// Content-fingerprinted disk cache for generated exports. The exporter writes atomically; the API
// only reads (and touches mtime so the exporter's LRU keeps recently downloaded files).
import { createHash } from "node:crypto";
import { mkdir, readdir, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { config, positiveInt } from "../config.ts";
import type { ExportData, ExportFormat } from "./types.ts";
import { EXPORT_TEMPLATE_VERSION } from "./version.ts";

export const EXPORT_FORMATS: readonly ExportFormat[] = ["pdf", "docx"] as const;
export function isExportFormat(v: unknown): v is ExportFormat {
  return v === "pdf" || v === "docx";
}

/** `EXPORT_CACHE_DIR` overrides; the default lives under the deployment's persistent .data dir. */
export function exportCacheDir(): string {
  return process.env.EXPORT_CACHE_DIR || path.join(config.dataDir, "exports");
}
export function exportCacheMaxBytes(): number {
  return positiveInt(process.env.EXPORT_CACHE_MAX_MB, "EXPORT_CACHE_MAX_MB", 2048) * 1024 * 1024;
}
export function exportCacheTtlMs(): number {
  return positiveInt(process.env.EXPORT_CACHE_TTL_DAYS, "EXPORT_CACHE_TTL_DAYS", 30) * 86_400_000;
}

/**
 * Strong content fingerprint (sha256 hex). Includes the template version, format and canonical
 * snapshot — so any correction, withdrawal or template change yields a new key; a rotated image-proxy
 * signature does not (snapshots carry original image URLs).
 */
export function exportFingerprint(data: ExportData, format: ExportFormat): string {
  return createHash("sha256").update(JSON.stringify({ v: EXPORT_TEMPLATE_VERSION, format, data })).digest("hex");
}

export function exportCacheFile(data: Pick<ExportData, "type">, format: ExportFormat, fingerprint: string, dir = exportCacheDir()): string {
  return path.join(dir, data.type === "report" ? "reports" : "items", `${fingerprint}.${format}`);
}

export async function hasCachedExport(file: string): Promise<boolean> {
  try {
    const st = await stat(file);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

/** Refresh mtime on a cache hit (LRU signal for the exporter's sweep). Best effort. */
export async function touchCachedExport(file: string): Promise<void> {
  try {
    const now = new Date();
    await utimes(file, now, now);
  } catch { /* a missing file simply regenerates next time */ }
}

export async function writeCachedExport(file: string, body: Buffer): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await writeFile(tmp, body);
  await rename(tmp, file);
}

async function walk(dir: string): Promise<Array<{ file: string; size: number; mtimeMs: number }>> {
  const out: Array<{ file: string; size: number; mtimeMs: number }> = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else if (e.isFile()) {
      try { const st = await stat(p); out.push({ file: p, size: st.size, mtimeMs: st.mtimeMs }); } catch { /* raced with sweep */ }
    }
  }
  return out;
}

/**
 * LRU + TTL sweep: remove temp leftovers, files older than the TTL, then the least-recently-used
 * files until the total size fits the cap. Only the exporter calls this (single writer).
 */
export async function sweepExportCache(opts: { dir?: string; maxBytes?: number; ttlMs?: number; now?: number } = {}): Promise<{ removed: number; keptBytes: number }> {
  const dir = opts.dir ?? exportCacheDir();
  const maxBytes = opts.maxBytes ?? exportCacheMaxBytes();
  const ttlMs = opts.ttlMs ?? exportCacheTtlMs();
  const now = opts.now ?? Date.now();
  const files = await walk(dir);
  let removed = 0;
  const live: typeof files = [];
  for (const f of files) {
    const base = path.basename(f.file);
    if (base.includes(".tmp-")) {
      if (now - f.mtimeMs > 3_600_000) { await unlink(f.file).catch(() => {}); removed++; }
      continue;
    }
    if (now - f.mtimeMs > ttlMs) { await unlink(f.file).catch(() => {}); removed++; continue; }
    live.push(f);
  }
  live.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let kept = 0;
  for (const f of live) {
    if (kept + f.size > maxBytes) {
      await unlink(f.file).catch(() => {});
      removed++;
    } else {
      kept += f.size;
    }
  }
  return { removed, keptBytes: kept };
}
