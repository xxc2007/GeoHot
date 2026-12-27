// Reader account panel and shell entry (optional email + 6-digit code sign-in, sync status, sign out).
// Same dictionary shape as the other page dicts: `en: typeof zh` locks the key sets together.
const zh = {
  /** 侧栏与「更多」页的入口。 */
  entrySignIn: "登录 / 同步",
  entryAccount: "账号与同步",
  entrySignedOutSub: "登录后同步收藏与已读",
  entrySignedInSub: "已登录，自动同步",
  entryPendingSub: "有改动待同步",
  entryOfflineSub: "离线，稍后重试",

  titleSignIn: "登录 GEOHOT",
  titleAccount: "账号与同步",
  closeAria: "关闭",

  // 验证码通过后的绿色登录成功页（不是账号管理面板；管理面板仍可从「账号与同步」进入）。
  successTitle: "登录成功",
  successLead: "收藏、已读与外观偏好会同步到你登录的每台设备，换设备用同一邮箱登录即可取回。",
  successContinue: "继续浏览",
  successManage: "账号与同步",
  successSynced: "已同步到云端",
  successSyncing: "正在同步到云端…",
  successSyncPending: "已登录，稍后会自动同步",
  successCloseAria: "关闭登录成功页",
  lead: "收藏、已读和偏好会同步到你登录的每台设备；不登录也照常能用。",

  emailLabel: "邮箱",
  emailPlaceholder: "name@example.com",
  sendCode: "获取验证码",
  sending: "发送中…",
  resendIn: (seconds: number) => `${seconds} 秒后重发`,
  resend: "重新获取",
  codeLabel: "验证码",
  codePlaceholder: "6 位验证码",
  sentTo: (email: string) => `验证码已发到 ${email}`,
  changeEmail: "修改邮箱",
  verify: "登录",
  verifying: "验证中…",
  agreePrefix: "登录即表示同意",
  terms: "公开使用规则",
  andText: "和",
  privacy: "隐私说明",

  mailUnavailable: "邮箱登录暂时用不了，稍后再试。",
  mailChecking: "正在检查邮箱登录…",

  statusIdle: "已同步",
  statusSyncing: "同步中…",
  statusPending: "有改动待同步",
  statusOffline: "离线，稍后重试",
  statusError: "同步没成功，稍后再试",
  lastSynced: "上次同步",
  counts: (stars: number, read: number) => `收藏 ${stars} 条 · 已读 ${read} 条`,
  syncNow: "立即同步",
  syncingNow: "同步中…",
  logout: "退出登录",
  logoutUnsent: "还有改动没同步完，等同步好再退出。",
  logoutHint: "退出后，本机收藏和已读仍可匿名使用；云端记录保留，下次登录同一账号会取回。",

  logoutAll: "退出所有设备",
  deleteAccount: "注销账号",
  dangerHint: "需要邮箱验证码确认。退出所有设备后云端数据保留；注销账号会立刻删除云端账号与同步数据，无法恢复，这台设备上的记录会留着。",
  confirmFor: (action: string) => `确认${action}`,
  confirmLead: (action: string, email: string) => `${action}需要确认是你本人。点「发送验证码」，我们会把 6 位验证码发到 ${email}。`,
  sendConfirmCode: "发送验证码",
  confirm: "确认",
  confirming: "确认中…",
  back: "返回",

  errors: {
    invalid_email: () => "邮箱格式不正确。",
    too_many: (retryAfter?: number) => (retryAfter ? `发得太频繁了，${zhWait(retryAfter)}后再试。` : "发得太频繁了，稍后再试。"),
    mail_full: () => "今天的验证码发完了，明天再试。",
    mail_off: () => "邮箱登录暂时用不了，稍后再试。",
    temporarily_unavailable: () => "邮箱登录暂时用不了，稍后再试。",
    wrong_code: (triesLeft?: number) => (triesLeft !== undefined && triesLeft > 0 ? `验证码不对，还能再试 ${triesLeft} 次。` : "验证码不对，请重新获取。"),
    code_expired: () => "验证码过期了，重新发一个。",
    rate_limited: () => "操作太频繁，稍后再试。",
    network: () => "网络暂时不可用，请稍后再试。",
    too_large: () => "同步内容太多了，删减一些后再试。",
    sync_limited: () => "同步太频繁，稍后再试。",
    conflict: () => "其他设备正在同步，稍后再试。",
    account_changed: () => "这台设备上记录的账号已变化，请重新登录。",
    default: () => "操作没成功，请稍后再试。",
  },
};

function zhWait(seconds: number): string {
  if (seconds >= 3600) return `${Math.ceil(seconds / 3600)} 小时`;
  if (seconds >= 90) return `${Math.ceil(seconds / 60)} 分钟`;
  return `${Math.max(1, seconds)} 秒`;
}

const en: typeof zh = {
  entrySignIn: "Sign in / sync",
  entryAccount: "Account & sync",
  entrySignedOutSub: "Sign in to sync saved items and read history",
  entrySignedInSub: "Signed in, syncing automatically",
  entryPendingSub: "Changes waiting to sync",
  entryOfflineSub: "Offline, will retry",

  titleSignIn: "Sign in to GEOHOT",
  titleAccount: "Account & sync",
  closeAria: "Close",

  successTitle: "You're signed in",
  successLead: "Saved items, read history and appearance preferences now sync across every device you sign in on with this email.",
  successContinue: "Continue reading",
  successManage: "Account & sync",
  successSynced: "Synced to the cloud",
  successSyncing: "Syncing to the cloud…",
  successSyncPending: "Signed in — sync will continue automatically",
  successCloseAria: "Close sign-in success screen",
  lead: "Saved items, read history and preferences sync to every device you sign in on. Everything still works without signing in.",

  emailLabel: "Email",
  emailPlaceholder: "name@example.com",
  sendCode: "Get code",
  sending: "Sending…",
  resendIn: (seconds: number) => `Resend in ${seconds}s`,
  resend: "Send again",
  codeLabel: "6-digit code",
  codePlaceholder: "6-digit code",
  sentTo: (email: string) => `Code sent to ${email}`,
  changeEmail: "Change email",
  verify: "Sign in",
  verifying: "Signing in…",
  agreePrefix: "By signing in you agree to the",
  terms: "Terms of Use",
  andText: "and",
  privacy: "Privacy Notice",

  mailUnavailable: "Email sign-in isn't available right now. Try again later.",
  mailChecking: "Checking email sign-in…",

  statusIdle: "Synced",
  statusSyncing: "Syncing…",
  statusPending: "Changes waiting to sync",
  statusOffline: "Offline, will retry",
  statusError: "Sync didn't go through; try again",
  lastSynced: "Last synced",
  counts: (stars: number, read: number) => `${stars} saved · ${read} read`,
  syncNow: "Sync now",
  syncingNow: "Syncing…",
  logout: "Sign out",
  logoutUnsent: "Some changes haven't synced yet; wait for sync to finish, then sign out.",
  logoutHint: "After signing out, saved items and read history stay usable anonymously on this device; the cloud copy stays and comes back when you sign in again.",

  logoutAll: "Sign out everywhere",
  deleteAccount: "Delete account",
  dangerHint: "Both ask for an emailed code. Signing out everywhere keeps your cloud data; deleting removes the account and its synced data right away and can't be undone — what's on this device stays.",
  confirmFor: (action: string) => `Confirm ${action}`,
  confirmLead: (action: string, email: string) => `To ${action.toLowerCase()}, confirm it's you. Tap “Send code” and we'll email a 6-digit code to ${email}.`,
  sendConfirmCode: "Send code",
  confirm: "Confirm",
  confirming: "Confirming…",
  back: "Back",

  errors: {
    invalid_email: () => "That email address doesn't look right.",
    too_many: (retryAfter?: number) => (retryAfter ? `Too many requests. Try again in ${enWait(retryAfter)}.` : "Too many requests. Try again later."),
    mail_full: () => "We've sent all the codes we can for today. Try again tomorrow.",
    mail_off: () => "Email sign-in isn't available right now. Try again later.",
    temporarily_unavailable: () => "Email sign-in isn't available right now. Try again later.",
    wrong_code: (triesLeft?: number) => (triesLeft !== undefined && triesLeft > 0 ? `Wrong code. ${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left.` : "Wrong code. Request a new one."),
    code_expired: () => "That code has expired. Get a new one.",
    rate_limited: () => "Too many requests. Try again later.",
    network: () => "Network unavailable. Try again in a moment.",
    too_large: () => "That's more than sync can hold. Remove some saved items and try again.",
    sync_limited: () => "Sync is busy right now. Try again later.",
    conflict: () => "Another device is syncing. Try again in a moment.",
    account_changed: () => "The account on this device changed. Please sign in again.",
    default: () => "That didn't go through. Try again.",
  },
};

function enWait(seconds: number): string {
  if (seconds >= 3600) {
    const h = Math.ceil(seconds / 3600);
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  if (seconds >= 90) {
    const m = Math.ceil(seconds / 60);
    return `${m} ${m === 1 ? "minute" : "minutes"}`;
  }
  const s = Math.max(1, seconds);
  return `${s} ${s === 1 ? "second" : "seconds"}`;
}

export const copy = { zh, en } as const;
export type AccountCopy = typeof zh;
