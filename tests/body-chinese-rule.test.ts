// 对齐上游 2026-11-23 的中文正文判定：声明语言优先；长文里零星汉字（如英文正文里的「简体中文」链接）不算中文稿。
import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyIsChinese } from "@aihot/contracts/copy";

test("声明为 zh 的正文直接算中文，声明为 en 的不算", () => {
  assert.equal(bodyIsChinese("zh", "短"), true);
  assert.equal(bodyIsChinese("en", "中文正文"), false);
  assert.equal(bodyIsChinese("en-US", "中文正文"), false);
});

test("长英文正文里只出现「简体中文」链接词时不再误判为中文", () => {
  const english = "A new study of the Tibetan Plateau was published this week, with supporting data and maps. ".repeat(12) + "Also available in 简体中文.";
  assert.equal(bodyIsChinese(null, english), false);
});

test("短文本按有无汉字判定，中文长文保持中文", () => {
  assert.equal(bodyIsChinese(null, "近海发生 7.2 级地震"), true);
  const chinese = "中国科学院地球化学研究所今日发布消息，研究团队在青藏高原发现了新的深部流体活动证据，相关成果已发表于国际期刊，并附有观测数据与图表说明。".repeat(5);
  assert.equal(bodyIsChinese(null, chinese), true);
});

test("夹带假名或谚文不当作中文稿", () => {
  const japanese = "これは日本語の本文です。".repeat(4);
  assert.equal(bodyIsChinese(null, japanese), false);
});
