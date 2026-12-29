// 侧栏左下角账号入口：已登录用昵称 + 头像（与「我的空间」同源），无昵称回退邮箱；未登录保留登录入口。
import assert from "node:assert/strict";
import { test } from "node:test";
import { accountEntryAvatar, accountEntryText } from "../app/lib/account-entry.ts";
import { copy as accountCopy } from "../app/lib/i18n/account.ts";
import { getAvatar, getNickname, setAvatar, setNickname } from "../app/lib/local-state.ts";

const UPLOADED = "img:cccccccccccccccccccccccccccccccc.webp";

test("signed-in sidebar entry shows the nickname and falls back to the email", () => {
  for (const lang of ["zh", "en"] as const) {
    const c = accountCopy[lang];
    const signedIn = { signedIn: true, email: "xxc2007@example.com" };
    assert.deepEqual(accountEntryText(signedIn, "理想与现实", c), {
      label: "理想与现实",
      title: `${c.entryAccount}：理想与现实`,
    });
    assert.deepEqual(accountEntryText(signedIn, null, c), {
      label: "xxc2007@example.com",
      title: `${c.entryAccount}：xxc2007@example.com`,
    });
    assert.equal(accountEntryText(signedIn, "   ", c).label, "xxc2007@example.com");
    assert.equal(accountEntryText({ signedIn: true, email: null }, null, c).label, c.entryAccount);
    assert.deepEqual(accountEntryText({ signedIn: false, email: null }, "理想与现实", c), {
      label: c.entrySignIn,
      title: c.entrySignIn,
    });
  }
});

test("signed-in sidebar entry shows the reader's avatar; anonymous keeps the sign-in glyph", () => {
  assert.equal(accountEntryAvatar({ signedIn: true }, "star:amber"), "star:amber");
  assert.equal(accountEntryAvatar({ signedIn: true }, UPLOADED), UPLOADED);
  assert.equal(accountEntryAvatar({ signedIn: false }, UPLOADED), null);
  assert.equal(accountEntryAvatar({ signedIn: false }, "star:amber"), null);
});

test("renaming or changing the avatar in My Space updates the sidebar reading the same stores without a reload", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage } });
  try {
    setNickname("理想与现实");
    assert.equal(getNickname(), "理想与现实");
    const view = { signedIn: true, email: "xxc2007@example.com" };
    assert.equal(accountEntryText(view, getNickname(), accountCopy.zh).label, "理想与现实");
    setNickname("新昵称");
    assert.equal(accountEntryText(view, getNickname(), accountCopy.zh).label, "新昵称");
    setNickname(null);
    assert.equal(accountEntryText(view, getNickname(), accountCopy.zh).label, "xxc2007@example.com");

    setAvatar("star:amber");
    assert.equal(getAvatar(), "star:amber");
    assert.equal(accountEntryAvatar(view, getAvatar()), "star:amber");
    setAvatar(UPLOADED);
    assert.equal(accountEntryAvatar(view, getAvatar()), UPLOADED);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
