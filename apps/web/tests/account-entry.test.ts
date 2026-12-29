// 侧栏左下角账号入口的显示名：已登录用昵称（与「我的空间」标题同源），无昵称回退邮箱。
import assert from "node:assert/strict";
import { test } from "node:test";
import { accountEntryText } from "../app/lib/account-entry.ts";
import { copy as accountCopy } from "../app/lib/i18n/account.ts";
import { getNickname, setNickname } from "../app/lib/local-state.ts";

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

test("renaming in My Space updates the sidebar reading of the same nickname store without a reload", async () => {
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
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
