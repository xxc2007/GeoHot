// 英文界面的本地快照（浏览记录/收藏）不能把中文标题、摘要或来源名直接印出来；中文界面原样保留。
import assert from "node:assert/strict";
import { test } from "node:test";
import { SNAPSHOT_CHINESE_TITLE_EN, isChineseSnapshot, snapshotText } from "../app/lib/local-display.ts";

test("英文界面屏蔽本地快照里的中文，中文界面不受影响", () => {
  const zhTitle = "中国地震台网中心正式测定西藏南部 Mw 7.1 地震";
  const enTitle = "Magnitude 7.1 earthquake strikes southern Tibet";
  assert.equal(isChineseSnapshot(zhTitle, "en"), true);
  assert.equal(isChineseSnapshot(zhTitle, "zh"), false);
  assert.equal(snapshotText(zhTitle, "en", SNAPSHOT_CHINESE_TITLE_EN), SNAPSHOT_CHINESE_TITLE_EN);
  assert.equal(snapshotText(zhTitle, "zh", SNAPSHOT_CHINESE_TITLE_EN), zhTitle);
  assert.equal(snapshotText(enTitle, "en", SNAPSHOT_CHINESE_TITLE_EN), enTitle);
  assert.equal(snapshotText("中文来源名", "en", ""), "");
  assert.equal(snapshotText("中文来源名", "zh", ""), "中文来源名");
});
