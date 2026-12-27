// 2026-12-27 23:55 事故：PR #418 部署在验收（配置漂移）失败后，把 .env.bak-release 整份拷回 .env，
// 连带抹掉另一个任务 23:54 刚写入的 Resend 三项（ACCOUNT_MAIL_PROVIDER / ACCOUNT_MAIL_FROM /
// RESEND_API_KEY）；模板缺键又让下一次验收继续报「配置漂移」。本测试钉住修复形状：
//   · 部署只能回滚版本标记（.env 的 AIHOT_RELEASE 一行 + .release 文件），不能整份覆盖 .env；
//   · Resend、FEEDBACK_SMTP_* 等其它键在部署成功/失败后都保持部署当时的现状；
//   · 迁移、预构建、构建等提前中止路径也必须调用同一回滚函数，避免 .release 自称未上线的新版本。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const DEPLOY = new URL("../deploy/geohot/deploy.sh", import.meta.url);
const source = () => readFileSync(DEPLOY, "utf8");

test("验收失败只还原版本标记，不整份覆盖 .env", () => {
  const text = source();
  // 旧的整份覆盖写法必须彻底消失（这是 23:55 Resend 配置被抹掉的直接原因）。
  assert.ok(!/cp -a[^\n]*\.env\.bak-release[^\n]*\.env/.test(text), "不能再把 .env.bak-release 整份拷回 .env");

  const start = text.indexOf("rollback_release_stamp() {");
  const end = text.indexOf('printf \'%s\\n\' "$REV" > "$APP_ROOT/.release"', start);
  assert.ok(start > 0 && end > start, "找不到 rollback_release_stamp 函数");

  const fn = text.slice(start, end);
  assert.match(fn, /AIHOT_RELEASE/);
  assert.match(fn, /OLD_ENV_RELEASE/);
  assert.match(fn, /\.release/);
  const fnCode = fn.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.ok(!/\.env\.bak-release/.test(fnCode), "回滚函数内不能使用 .env.bak-release");

  const verifyStart = text.indexOf('if [ "$VERIFY_RC" != "0" ]; then');
  const verifyEnd = text.indexOf('rm -f "$PKG"', verifyStart);
  assert.ok(verifyStart > 0 && verifyEnd > verifyStart, "找不到验收失败分支");
  const verifyBlock = text.slice(verifyStart, verifyEnd);
  assert.match(verifyBlock, /rollback_release_stamp/);
  assert.ok(!/\.env\.bak-release/.test(verifyBlock), "验收失败分支不能再用 .env.bak-release 覆盖");
});

test("迁移/构建/预构建等提前中止也回滚版本标记", () => {
  const text = source();
  // 函数定义 1 次 + 至少 4 个调用点（迁移、预构建、构建、验收）。
  const calls = (text.match(/rollback_release_stamp/g) || []).length;
  assert.ok(calls >= 5, `rollback_release_stamp 出现次数过少：${calls}`);
});

test(".env.bak-release 只作为审计备份保留", () => {
  const text = source();
  assert.match(text, /cp -a "\$APP_ROOT\/\.env" "\$APP_ROOT\/\.env\.bak-release"/);
});
