// Login-code mail for reader accounts. Reuses the site's existing SMTP channel (the same QQ mailbox
// transport as feedback, `notify/email.ts`): dedicated ACCOUNT_SMTP_* settings win when present,
// otherwise FEEDBACK_SMTP_* is used. No keys live here; unset credentials simply leave mail sign-in off.
import { config, credential, envFlag } from "../config.ts";
import { CapacityGate, CapacityExceeded } from "../lib/capacity.ts";
import { buildFeedbackMail, smtpTransport } from "../notify/email.ts";
import type { AccountPurpose } from "@aihot/contracts/account";

/** Operators can switch the whole channel off without removing credentials. */
export function accountLoginEnabled(): boolean {
  return envFlag("ACCOUNT_LOGIN_ENABLED", true);
}

export interface AccountMailConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  /** Header From; the SMTP envelope sender stays `user` (the authenticated mailbox). */
  from: string;
}

export function accountMailConfig(): AccountMailConfig | null {
  const user = credential("integrations", "ACCOUNT_SMTP_USER") ?? credential("integrations", "FEEDBACK_SMTP_USER");
  const pass = credential("integrations", "ACCOUNT_SMTP_PASS") ?? credential("integrations", "FEEDBACK_SMTP_PASS");
  if (!user || !pass) return null;
  const host = credential("integrations", "ACCOUNT_SMTP_HOST") ?? credential("integrations", "FEEDBACK_SMTP_HOST") ?? "smtp.qq.com";
  const portValue = Number(credential("integrations", "ACCOUNT_SMTP_PORT") ?? credential("integrations", "FEEDBACK_SMTP_PORT") ?? "465");
  const from = credential("integrations", "ACCOUNT_MAIL_FROM") ?? user;
  return { host, port: Number.isFinite(portValue) && portValue > 0 ? portValue : 465, user, pass, from };
}

export function accountLoginAvailable(): boolean {
  return accountLoginEnabled() && accountMailConfig() !== null;
}

const delivery = new CapacityGate(1, 0);

const SUBJECT: Record<AccountPurpose, string> = {
  login: "GEOHOT 登录验证码",
  "logout-all": "GEOHOT 退出所有设备验证码",
  delete: "GEOHOT 注销账号验证码",
};

export function accountCodeMailText(code: string, purpose: AccountPurpose, ttlMinutes: number): string {
  const action = purpose === "login" ? "登录" : purpose === "logout-all" ? "退出所有设备" : "注销账号";
  return [
    `你的 GEOHOT ${action}验证码是：${code}`,
    "",
    `验证码 ${ttlMinutes} 分钟内有效，只能使用一次。请直接在页面里输入，不要转发给任何人。`,
    "如果不是你本人操作，忽略这封邮件即可，你的账号不会有任何变化。",
    "",
    "—",
    "GEOHOT 地理热点",
    config.siteUrl,
  ].join("\r\n");
}

export async function sendAccountCodeEmail(to: string, code: string, purpose: AccountPurpose, ttlMinutes: number): Promise<void> {
  const mail = accountMailConfig();
  if (!accountLoginEnabled() || !mail) throw new Error("ACCOUNT_SMTP_USER/PASS 未配置，无法发送验证码");
  const text = accountCodeMailText(code, purpose, ttlMinutes);
  const data = buildFeedbackMail({
    from: mail.from,
    fromName: "GEOHOT",
    to,
    subject: SUBJECT[purpose],
    text,
    date: new Date(),
  });
  try {
    await delivery.run(() => smtpTransport.submit({
      host: mail.host, port: mail.port, user: mail.user, pass: mail.pass, from: mail.user, to, data,
    }));
  } catch (error) {
    if (error instanceof CapacityExceeded) throw new Error("邮件发送正忙，请稍后再试");
    throw error;
  }
}
