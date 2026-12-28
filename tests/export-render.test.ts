// Renderer tests (no database, no network): canonical snapshots go through the real pdfkit/docx
// pipelines. Asserts document shape (A4 PDF with embedded fonts + link annotations; DOCX OOXML with
// PAGE/NUMPAGES fields, Chinese fonts, hyperlinks), summary-only/truncated/English templates, and
// cooperative cancellation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateRawSync } from "node:zlib";
import { ExportAbortedError } from "@aihot/backend/export/errors";
import { renderExport } from "@aihot/backend/export/render";
import type { ItemExportData, ReportExportData } from "@aihot/backend/export/types";

const NOW = new Date("2026-12-28T10:30:00Z");

function item(over: Partial<ItemExportData> = {}): ItemExportData {
  return {
    type: "item", lang: "zh", id: "item-export-1", revision: 1,
    title: "导出探针：一条用于排版测试的条目", originalTitle: "Export probe original title",
    summary: "这是一段用于导出排版测试的摘要，包含足够长的中文句子来触发自动换行与两端对齐，确认版心不会被撑破。".repeat(2),
    reason: "推荐理由：用来验证 AI 导读下面的推荐理由块。",
    score: 64, selected: true, category: "frontier", tags: ["研究/发现", "海洋"],
    sourceName: "测试信源 · 科研进展", sourceFirstParty: true, author: null,
    publishedAt: "2026-12-28T00:00:00.000Z", readingMode: "full", bodyLanguage: "zh", textLocale: "zh",
    markdownAvailable: true, summaryOnly: false, truncated: false, shownChars: null, totalChars: null,
    originalUrl: "https://example.org/article/1", pageUrl: "https://geohot.example/items/item-export-1",
    filenameBase: "GEOHOT-条目-导出探针-2026-12-28", asciiBase: "geohot-item-item-export-1",
    blocks: [
      { kind: "heading", level: 2, text: "研究背景" },
      { kind: "paragraph", runs: [{ text: "第一段正文，包含" }, { text: "加粗强调", bold: true }, { text: "、斜体学名 " }, { text: "Larimichthys crocea", italic: true }, { text: " 与一个" }, { text: "来源链接", link: "https://example.org/ref" }, { text: "。" + "这一段文字用来把行拉满并检查中文避头尾规则，句号不应落到行首，标点可以悬挂。".repeat(3) }] },
      { kind: "listItem", ordered: false, index: 1, runs: [{ text: "列表项一：带缩进的悬挂段落，第二行要与第一行文字对齐而不是回到页边。" }] },
      { kind: "quote", text: "引文：地理观测资料显示区域降水格局正在变化。" },
      { kind: "divider" },
      { kind: "code", text: "const rows = 3;" },
    ],
    ...over,
  };
}

function report(over: Partial<ReportExportData> = {}): ReportExportData {
  return {
    type: "report", lang: "zh", kind: "daily", key: "2026-12-28", issueNo: 62,
    title: "地理日报 · 2026-12-28", textLocale: "zh",
    windowStart: "2026-12-27T00:00:00.000Z", windowEnd: "2026-12-28T00:00:00.000Z",
    generatedAt: "2026-12-28T00:00:40.000Z", revision: 1,
    lead: { title: "头条标题：测试日报的导语与头条", leadParagraph: "西北太平洋热带气旋在生命期强度最大时，降水显著向陆地一侧迁移，这一段导语用于测试版面换行与分页表现。".repeat(2) },
    overview: null,
    highlights: [{ itemId: "cite-1", title: "看点一：第一条引用的标题", summary: "引用摘要", sourceName: "来源甲", sourceUrl: "https://example.org/a", publishedAt: "2026-12-27T10:00:00.000Z" }],
    sections: [{ label: "学科", summary: null, items: [
      { itemId: "cite-1", title: "学科第一条：测试条目的引用标题", summary: "这是日报正文里的引用摘要，用来检查两端对齐、来源行与原文/站内阅读链接。".repeat(2), sourceName: "来源甲", sourceUrl: "https://example.org/a", publishedAt: "2026-12-27T10:00:00.000Z" },
      { itemId: null, title: "只带原文链接的引用第二条", summary: "这条没有站内条目，只有原文地址。", sourceName: "来源乙", sourceUrl: "https://example.org/b", publishedAt: null },
    ] }],
    flashes: [{ itemId: "cite-1", title: "简讯一：一条只有标题的快讯", summary: null, sourceName: "来源甲", sourceUrl: "https://example.org/a", publishedAt: null }],
    metrics: { totalEvents: 8, sourcesCount: 5, firstPartyEvents: 2, readingMinutes: 4 },
    omittedUnavailable: 0,
    pageUrl: "https://geohot.example/daily/2026-12-28",
    filenameBase: "GEOHOT-日报-2026-12-28-第62期", asciiBase: "geohot-daily-2026-12-28",
    ...over,
  };
}

/** Minimal ZIP reader (central directory) so the test can inspect OOXML without extra dependencies. */
function unzipEntry(buf: Buffer, name: string): string {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd > 0, "zip must have an end-of-central-directory record");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(off), 0x02014b50, "central directory header");
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const entryName = buf.toString("utf8", off + 46, off + 46 + nameLen);
    if (entryName === name) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(start, start + compSize);
      return (method === 0 ? data : inflateRawSync(data)).toString("utf8");
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error("zip entry not found: " + name);
}
const zipNames = (buf: Buffer): string[] => {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.toString("utf8", off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
};

test("item PDF: A4 document with embedded Noto Serif SC subset, links and page footers", async () => {
  const pdf = await renderExport(item(), "pdf", { now: NOW });
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  const raw = pdf.toString("latin1");
  assert.match(raw, /\/Type\s*\/Page\b/);
  assert.match(raw, /NotoSerifSC/);
  assert.match(raw, /\/FontFile[23]?/, "font program embedded");
  assert.ok((raw.match(/\/URI\b/g) ?? []).length >= 2, "clickable original/site links");
  assert.ok(pdf.length > 60_000, "contains embedded fonts + QR, got " + pdf.length + " bytes");
  assert.ok(raw.includes("/Title"), "metadata present");
});

test("item DOCX: OOXML with PAGE/NUMPAGES fields, Chinese fonts, hyperlinks and colophon", async () => {
  const docx = await renderExport(item(), "docx", { now: NOW });
  assert.equal(docx.subarray(0, 2).toString("latin1"), "PK");
  const names = zipNames(docx);
  assert.ok(names.includes("word/document.xml") && names.includes("word/header1.xml") && names.includes("word/footer1.xml"));
  const xml = unzipEntry(docx, "word/document.xml");
  const footer = unzipEntry(docx, "word/footer1.xml");
  const header = unzipEntry(docx, "word/header1.xml");
  assert.equal(xml.includes("w:eastAsia=\"宋体\""), true);
  assert.equal(xml.includes("w:eastAsia=\"微软雅黑\""), true);
  assert.ok((xml.match(/<w:hyperlink /g) ?? []).length >= 2, "original + site links");
  assert.ok(xml.includes("AI 导读") && xml.includes("推荐理由") && xml.includes("全 文 完"));
  assert.ok(header.includes("前沿地理") && header.includes("条目"));
  assert.ok(footer.includes("PAGE") && footer.includes("NUMPAGES"));
  assert.ok(xml.includes("https://example.org/article/1"));
  assert.ok(!xml.includes("【打印】"));
});

test("summary-licence and truncated items carry notices; summary-only does not print a body", async () => {
  const summary = item({ readingMode: "summary-licence", markdownAvailable: false, summaryOnly: true, blocks: [] });
  const docx = await renderExport(summary, "docx", { now: NOW });
  const xml = unzipEntry(docx, "word/document.xml");
  assert.ok(xml.includes("摘要版：该来源仅授权本站发布标题与摘要"), "summary-licence notice is explicit");
  assert.ok(xml.includes("AI 导读"));
  assert.ok(!xml.includes("第一段正文"), "no body text invented");
  const pdf = await renderExport(summary, "pdf", { now: NOW });
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");

  const truncated = item({ truncated: true, shownChars: 5000, totalChars: 90000 });
  const xml2 = unzipEntry(await renderExport(truncated, "docx", { now: NOW }), "word/document.xml");
  assert.ok(xml2.includes("节选：正文较长") && xml2.includes("5000") && xml2.includes("90000"));
});

test("English item uses English template labels and a fallback notice when the text stayed Chinese", async () => {
  const en = item({ lang: "en", textLocale: "zh" });
  const docx = await renderExport(en, "docx", { now: NOW });
  const xml = unzipEntry(docx, "word/document.xml");
  assert.ok(xml.includes("AI digest") && xml.includes("Why it matters") && xml.includes("Source &amp; original"));
  assert.ok(xml.includes("not yet available in English"));
  const enPdf = await renderExport(en, "pdf", { now: NOW });
  assert.equal(enPdf.subarray(0, 5).toString("latin1"), "%PDF-");
});

test("report PDF/DOCX: masthead, issue number, sections and links render; English labels switch too", async () => {
  const pdf = await renderExport(report(), "pdf", { now: NOW });
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.length > 40_000);
  const raw = pdf.toString("latin1");
  assert.ok((raw.match(/\/URI\b/g) ?? []).length >= 3);
  assert.match(raw, /NotoSerifSC/);

  const docx = await renderExport(report(), "docx", { now: NOW });
  const xml = unzipEntry(docx, "word/document.xml");
  const footer = unzipEntry(docx, "word/footer1.xml");
  assert.ok(xml.includes("地理日报") && xml.includes("第 62 期"));
  assert.ok(xml.includes("今日看点") && xml.includes("简讯") && xml.includes("头条"));
  assert.ok((xml.match(/<w:hyperlink /g) ?? []).length >= 4);
  assert.ok(footer.includes("PAGE") && footer.includes("NUMPAGES"));
  assert.ok(xml.includes("关于本期"));

  const enDocx = await renderExport(report({ lang: "en", textLocale: "en", title: "Daily · 2026-12-28" }), "docx", { now: NOW });
  const enXml = unzipEntry(enDocx, "word/document.xml");
  assert.ok(enXml.includes("Daily Brief"));
  assert.ok(enXml.includes("Today") && enXml.includes("highlights"));
  assert.ok(enXml.includes("ABOUT THIS ISSUE"));
});

test("an aborted signal stops the render before any work is done", async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => renderExport(item(), "pdf", { signal: ac.signal, now: NOW }), (e: unknown) => e instanceof ExportAbortedError);
});
