// 侧栏底部账号入口的显示文字（与「我的空间」共用同一份昵称：local-state 的 aihot-reader-nickname）。
// 已登录：昵称优先，没有昵称回退账号邮箱，两者都没有才显示入口名；未登录仍是登录 / 同步入口。
import type { AccountView } from "./account.ts";
import type { AccountCopy } from "./i18n/account.ts";

export interface AccountEntryText {
  label: string;
  title: string;
}

export function accountEntryText(
  view: Pick<AccountView, "signedIn" | "email">,
  nickname: string | null,
  copy: Pick<AccountCopy, "entrySignIn" | "entryAccount">,
): AccountEntryText {
  if (!view.signedIn) return { label: copy.entrySignIn, title: copy.entrySignIn };
  const name = nickname?.trim() || view.email || copy.entryAccount;
  return { label: name, title: `${copy.entryAccount}：${name}` };
}

/** 已登录显示读者头像（与「我的空间」同源，改头像即时同步）；未登录继续用登录图标。 */
export function accountEntryAvatar(view: Pick<AccountView, "signedIn">, avatar: string): string | null {
  return view.signedIn ? avatar : null;
}
