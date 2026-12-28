// Export content extraction: sanitised body HTML becomes ordered blocks; publisher boilerplate is
// dropped; image blocks carry the ORIGINAL url (not the rotating signed proxy path) so the cache
// fingerprint stays stable; links are http(s) only; filenames and Content-Disposition are safe.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isBoilerplateText, parseArticleHtml } from "@aihot/backend/export/content";
import { contentDisposition, sanitizeFilenamePart } from "@aihot/backend/export/data";
import type { ItemExportData } from "@aihot/backend/export/types";

test("parseArticleHtml turns body HTML into blocks with captions attached to the image above", () => {
  const html = [
    "<p>2026-12-28&nbsp;&nbsp;&nbsp;来源：某某实验室&nbsp;&nbsp;|&nbsp;【&nbsp;大&nbsp;中&nbsp;小&nbsp;】&nbsp;【<a href=\"https://example.org/x\">打印</a>】&nbsp;【关闭】</p>",
    "<h2>研究背景</h2>",
    "<p>正文第一段，含<strong>加粗</strong>与<a href=\"https://example.org/ref\">来源</a>，还有 <em>Larimichthys crocea</em>。</p>",
    "<p><img src=\"/geohot/api/img-proxy?u=https%3A%2F%2Fexample.org%2Ffig1.png&amp;mode=full&amp;exp=1&amp;sig=abc\" alt=\"图1\"></p>",
    "<p>图1 历史样本与现生样本对比</p>",
    "<ul><li>第一点</li><li>第二点</li></ul>",
    "<blockquote><p>一段引文。</p></blockquote>",
    "<table><tr><th>模型</th><th>分数</th></tr><tr><td>A</td><td>10</td></tr></table>",
    "<p>结尾段落。</p>",
  ].join("");
  const blocks = parseArticleHtml(html);
  assert.equal(blocks[0]?.kind, "heading");
  const para = blocks[1];
  assert.equal(para?.kind, "paragraph");
  if (para?.kind === "paragraph") {
    const runs = para.runs;
    assert.ok(runs.some((r) => r.text.includes("加粗") && r.bold));
    assert.ok(runs.some((r) => r.link === "https://example.org/ref"));
    assert.ok(runs.some((r) => r.italic && r.text.includes("Larimichthys")));
  }
  const img = blocks.find((b) => b.kind === "image");
  assert.ok(img && img.kind === "image");
  assert.equal(img.kind === "image" ? img.url : "", "https://example.org/fig1.png", "original URL, not the signed proxy");
  assert.equal(img.kind === "image" ? img.caption : "", "图1 历史样本与现生样本对比");
  assert.equal(blocks.filter((b) => b.kind === "listItem").length, 2);
  assert.ok(blocks.some((b) => b.kind === "quote" && b.text.includes("引文")));
  assert.ok(blocks.some((b) => b.kind === "paragraph" && b.runs.some((r) => r.text.includes("模型　｜　分数"))));
  assert.ok(!blocks.some((b) => b.kind === "paragraph" && b.runs.some((r) => /【\s*打印|【\s*关闭|大\s*中\s*小/.test(r.text))));
});

test("boilerplate and unsafe links are filtered; empty or script-only HTML yields no blocks", () => {
  assert.equal(isBoilerplateText("2026-12-28 来源：某台站 | 【大 中 小】 | 【打印】【关闭】"), true);
  assert.equal(isBoilerplateText("近日，某研究所发表论文。"), false);
  const blocks = parseArticleHtml('<p><a href="javascript:alert(1)">坏链接</a><script>alert(1)</script></p>');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.kind, "paragraph");
  if (blocks[0]?.kind === "paragraph") assert.equal(blocks[0].runs.some((r) => !!r.link), false);
  assert.deepEqual(parseArticleHtml(""), []);
  assert.deepEqual(parseArticleHtml("<p>【打印】【关闭】</p>"), []);
});

test("filename sanitising and Content-Disposition are header-injection safe", () => {
  assert.equal(sanitizeFilenamePart('标题/含\r\n换行:与"引号"?'), "标题 含 换行 与 引号");
  const data = { filenameBase: "GEOHOT-条目-测试标题-2026-12-28", asciiBase: "geohot-item-ab12", type: "item" } as ItemExportData;
  const cd = contentDisposition(data, "pdf");
  assert.match(cd, /^attachment; filename="geohot-item-ab12\.pdf"; filename\*=UTF-8''GEOHOT-/);
  assert.ok(!/[\r\n]/.test(cd));
  assert.ok(cd.includes("%E6%9D%A1%E7%9B%AE"), "UTF-8 filename is percent-encoded");
  assert.ok(contentDisposition(data, "docx").endsWith(".docx"));
});
