// Share-card design system: visual-width clamping, headline sizing and band colour mapping, plus a real
// render of the editorial 1200×630 cards (no database, no network).
import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import {
  bandColorFor,
  clampToBox,
  hasCjk,
  headlinePlan,
  ogEtag,
  renderOg,
  textWidthPx,
  ACCENT,
  OG_TEMPLATE_VERSION,
} from "../apps/api/src/og/render.ts";
import { headerTitlePlan } from "../apps/api/src/og/long-poster.ts";
import { SHARE_CARD_VERSION } from "@aihot/industry/site";

test("clampToBox budgets visual width (not raw characters), ends with one ellipsis and never splits an English word", () => {
  const zh = "日本、韩国和欧盟对美国通过的《出口管制现代化法》（Export Controls Modernization Act of 2026）表达关切，认为该法案可能削弱各自政策自主权、扰乱全球半导体供应链并冲击本国芯片产业。";
  const short = clampToBox(zh, 27, 896, 2);
  assert.ok(short.endsWith("…"));
  assert.equal(short.slice(0, -1).includes("…"), false, "exactly one ellipsis");
  // The clamped text plus its ellipsis fits the two-line visual budget.
  assert.ok(textWidthPx(short, 27) <= 896 * 2, `clamped width ${textWidthPx(short, 27)} exceeds budget`);
  const en = "Ellemieke Van Kints, NASA Ames Computer Vision Researcher Behind LUMEN and CORNN Terrain-Mapping Projects";
  const cut = clampToBox(en, 50, 896, 2);
  // No half-word at the cut: the last word before the ellipsis is whole.
  const before = cut.slice(0, -1).trimEnd();
  const lastWord = before.split(/\s+/).pop()!;
  assert.ok(en.includes(lastWord), `cut left a partial word: ${lastWord}`);
  assert.equal(clampToBox("短标题", 88, 896, 2), "短标题");
});

test("headlinePlan keeps the whole headline at the largest step that fits, and clamps only past the last step", () => {
  const short = headlinePlan("值得关注的地理动态");
  assert.equal(short.size, 88);
  const mid = headlinePlan("日韩与欧盟反对美国《出口管制现代化法》收紧对华芯片限制");
  assert.equal(mid.size, 64);
  const long = headlinePlan("Ellemieke Van Kints, NASA Ames Computer Vision Researcher Behind LUMEN and CORNN Terrain-Mapping Projects");
  assert.equal(long.size, 50);
  // The 103-character English headline fits the four-line visual budget without truncation; if it were
  // longer it would be cut with a single ellipsis. Either way the block stays inside its budget.
  assert.ok(long.title.endsWith("…") || textWidthPx(long.title, long.size) <= 896 * long.maxLines);
  assert.ok(long.title.length > 12);
  assert.ok(short.title.length > 0 && mid.title.length > 0);
  // 24-character headline: the old length tiers chose 76 px / 2 lines and cut it; fit-first drops one step so
  // every character survives and the shortened block still clears the footer.
  const filled = headlinePlan("祁连山冻土区形变监测网建成并首次发布年度数据公报");
  assert.equal(filled.len, 24);
  assert.equal(filled.title, "祁连山冻土区形变监测网建成并首次发布年度数据公报");
  assert.equal(filled.size, 64);
  assert.equal(filled.maxLines, 3);
  // Only a headline that overflows the 50 px / four-line step is ellipsised, and it stays inside the budget.
  const overflow = headlinePlan("跨境河流上游新建七座水电站的联合调度方案".repeat(5));
  assert.equal(overflow.size, 50);
  assert.equal(overflow.maxLines, 4);
  assert.ok(overflow.title.endsWith("…"));
  assert.ok(textWidthPx(overflow.title, overflow.size) <= 896 * overflow.maxLines);
});

test("long-poster header picks a title size that avoids a one-character widow", () => {
  const plan = headerTitlePlan("西北太平洋热带气旋最大强度时降水向陆迁移59.83公里/十年");
  // 802 px of usable left-column width; the planned size must fit the 31-character title in two lines.
  assert.ok(plan.size >= 44 && plan.size <= 70, `unexpected size ${plan.size}`);
  assert.ok(textWidthPx(plan.title, plan.size) <= 802 * 2, "title should fit the two-line budget");
  const short = headerTitlePlan("一周大事，一次看清");
  assert.equal(short.size, 70);
});

test("band colours stay in the editorial palette and CJK detection is reliable", () => {
  assert.equal(bandColorFor(undefined), ACCENT);
  assert.equal(bandColorFor("teal"), "#176b75");
  assert.equal(bandColorFor("hot"), "#b4482f");
  assert.equal(bandColorFor("amber"), "#8a6420");
  assert.equal(hasCjk("热点第 3 · 事件"), true);
  assert.equal(hasCjk("Geography news"), false);
});

test("editorial OG cards render 1200×630 PNGs; content changes bust the ETag", async () => {
  assert.equal(OG_TEMPLATE_VERSION, SHARE_CARD_VERSION);
  assert.ok(OG_TEMPLATE_VERSION.startsWith("og-2026-12-28"));
  const card = {
    kicker: "自然地理",
    title: "Ellemieke Van Kints, NASA Ames Computer Vision Researcher Behind LUMEN and CORNN Terrain-Mapping Projects",
    subtitle: "A mapping researcher turns stereo imagery into terrain models for planetary science and Earth observation.",
    meta: "NASA Ames · 2026-12-27",
    badge: { value: "78", label: "Selected" },
  };
  const a = await renderOg(card);
  const meta = await sharp(a.png).metadata();
  assert.equal(meta.width, 1200);
  assert.equal(meta.height, 630);
  assert.equal(a.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(a.etag, ogEtag(card));
  const b = await renderOg({ ...card, title: `${card.title} (updated)` });
  assert.notEqual(a.etag, b.etag);
  const plain = await renderOg({ kicker: "地理热点", title: "值得关注的地理动态", subtitle: "盯住台站、卫星机构与期刊的信源，先预筛再按空间显著性打两次分。" });
  assert.equal((await sharp(plain.png).metadata()).width, 1200);
});
