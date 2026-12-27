// UI-side guarantees for the two reader-facing changes: the full-article poster URL/copy and the green
// sign-in success screen copy. Interaction itself is covered by the browser E2E run (account + poster).
import assert from "node:assert/strict";
import { test } from "node:test";
import { longPosterPath } from "../app/lib/poster-url.ts";
import { copy as itemCopy } from "../app/lib/i18n/item-ui.ts";
import { copy as accountCopy } from "../app/lib/i18n/account.ts";

test("long poster path points at the API long-poster route and keeps the language", () => {
  assert.equal(longPosterPath("abc123", "zh"), "/og/long-posters/abc123.png");
  assert.equal(longPosterPath("abc123", "en"), "/og/long-posters/abc123.png?lang=en");
  assert.equal(longPosterPath("a/b", "zh"), "/og/long-posters/a%2Fb.png");
});

test("poster dialog has long-image states in both languages", () => {
  for (const lang of ["zh", "en"] as const) {
    const p = itemCopy[lang].poster;
    for (const key of ["title", "longBadge", "generating", "scrollHint", "retry", "save", "saveHint", "failed", "shareFailed"] as const) {
      assert.equal(typeof p[key], "string", `${lang} poster.${key}`);
      assert.ok(p[key].length > 0, `${lang} poster.${key} must not be empty`);
    }
  }
  assert.notEqual(itemCopy.zh.poster.longBadge, itemCopy.en.poster.longBadge);
  assert.notEqual(itemCopy.zh.poster.generating, itemCopy.en.poster.generating);
});

test("sign-in success screen copy exists in both languages and is distinct from the account panel", () => {
  for (const lang of ["zh", "en"] as const) {
    const c = accountCopy[lang];
    for (const key of ["successTitle", "successManage", "successSynced", "successSyncing", "successSyncPending", "successCloseAria"] as const) {
      assert.equal(typeof c[key], "string", `${lang} ${key}`);
      assert.ok(c[key].length > 0, `${lang} ${key} must not be empty`);
    }
    assert.notEqual(c.successTitle, c.titleAccount, `${lang}: success title must differ from the account panel title`);
    assert.equal(c.successManage, c.titleAccount, `${lang}: the bar opens the account panel by its own name`);
    // The old full-screen copy is gone: the notice is a slim top bar, not a landing page.
    assert.equal("successLead" in c, false);
    assert.equal("successContinue" in c, false);
  }
  assert.equal(accountCopy.zh.successTitle, "登录成功");
  assert.match(accountCopy.en.successTitle, /signed in/i);
});
