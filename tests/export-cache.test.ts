// Export cache: content fingerprint, path layout, atomic writes, LRU + TTL sweep.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { exportCacheFile, exportFingerprint, hasCachedExport, sweepExportCache, touchCachedExport, writeCachedExport } from "@aihot/backend/export/cache";
import type { ExportData } from "@aihot/backend/export/types";

function fixture(over: Partial<Record<string, unknown>> = {}): ExportData {
  return {
    type: "item", lang: "zh", id: "item-1", revision: 1, title: "标题", originalTitle: null,
    summary: "摘要", reason: null, score: 60, selected: true, category: "frontier", tags: ["海洋"],
    sourceName: "测试来源", sourceFirstParty: false, author: null, publishedAt: "2026-12-28T00:00:00.000Z",
    readingMode: "full", bodyLanguage: "zh", textLocale: "zh", markdownAvailable: true,
    blocks: [{ kind: "paragraph", runs: [{ text: "正文" }] }], summaryOnly: false, truncated: false, shownChars: null, totalChars: null,
    originalUrl: "https://example.org/a", pageUrl: "http://localhost:3000/items/item-1",
    filenameBase: "GEOHOT-条目-标题-2026-12-28", asciiBase: "geohot-item-item-1", ...over,
  } as ExportData;
}

test("fingerprint is deterministic, format/lang/content sensitive, and ignores nothing that changes output", () => {
  const a = fixture();
  const f1 = exportFingerprint(a, "pdf");
  assert.match(f1, /^[0-9a-f]{64}$/);
  assert.equal(exportFingerprint(fixture(), "pdf"), f1);
  assert.notEqual(exportFingerprint(a, "docx"), f1);
  assert.notEqual(exportFingerprint(fixture({ lang: "en" }), "pdf"), f1);
  assert.notEqual(exportFingerprint(fixture({ revision: 2 }), "pdf"), f1);
  assert.notEqual(exportFingerprint(fixture({ blocks: [{ kind: "paragraph", runs: [{ text: "改过的正文" }] }] }), "pdf"), f1);
});

test("cache files live under items/ or reports/ by fingerprint; writes are atomic and readable", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "geohot-export-cache-"));
  try {
    const a = fixture();
    const fp = exportFingerprint(a, "pdf");
    const file = exportCacheFile(a, "pdf", fp, dir);
    assert.equal(path.dirname(file), path.join(dir, "items"));
    assert.equal(path.basename(file), fp + ".pdf");
    assert.equal(await hasCachedExport(file), false);
    await writeCachedExport(file, Buffer.from("%PDF-test"));
    assert.equal(await hasCachedExport(file), true);
    assert.equal((await readFile(file)).toString(), "%PDF-test");
    await touchCachedExport(file);
    assert.equal(exportCacheFile({ type: "report" }, "docx", fp, dir), path.join(dir, "reports", fp + ".docx"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sweep removes expired, stale temp and least-recently-used files while keeping the cap", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "geohot-export-sweep-"));
  try {
    const now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const write = async (name: string, bytes: number, ageMs: number) => {
      const file = path.join(dir, "items", name);
      await writeCachedExport(file, Buffer.alloc(bytes, 1));
      const t = new Date(now - ageMs);
      await utimes(file, t, t);
      return file;
    };
    const old = await write("expired.pdf", 10, 40 * 86_400_000);
    const recent = await write("recent.pdf", 60, 10_000);
    const middle = await write("middle.pdf", 60, 20_000);
    const tmp = await write("tmp.pdf.tmp-1-2", 10, 2 * 3_600_000);
    const res = await sweepExportCache({ dir, maxBytes: 100, ttlMs: 30 * 86_400_000, now });
    assert.equal(await hasCachedExport(old), false, "TTL-expired file removed");
    assert.equal(await hasCachedExport(tmp), false, "stale temp file removed");
    assert.equal(await hasCachedExport(recent), true, "most recent fits and stays");
    assert.equal(await hasCachedExport(middle), false, "LRU-capped file removed");
    assert.equal(res.removed, 3);
    assert.equal(res.keptBytes, 60);
    const st = await stat(recent);
    assert.ok(st.mtimeMs <= now);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an untouched old cache file is removed once it exceeds the ttl even under the size cap", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "geohot-export-ttl-"));
  try {
    const now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const file = path.join(dir, "items", "old.pdf");
    await writeCachedExport(file, Buffer.alloc(4, 1));
    const t = new Date(now - 31 * 86_400_000);
    await utimes(file, t, t);
    const res = await sweepExportCache({ dir, maxBytes: 1024, ttlMs: 30 * 86_400_000, now });
    assert.equal(res.removed, 1);
    assert.equal(await hasCachedExport(file), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
