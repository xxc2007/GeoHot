// Login-code mail for reader accounts — a pluggable transactional channel.
//
// Preferred: an own-domain transactional API (Resend / Brevo / Mailgun / Postmark) selected with
// ACCOUNT_MAIL_PROVIDER (or auto-detected from its API key) and ACCOUNT_MAIL_FROM, so the From
// address aligns with the site domain's SPF/DKIM/DMARC instead of a shared free mailbox.
// Fallback: the site's existing SMTP channel (dedicated ACCOUNT_SMTP_* settings win when present,
// otherwise FEEDBACK_SMTP_*). No keys live here; unset credentials simply leave mail sign-in off.
import { config, credential, envFlag } from "../config.ts";
import { CapacityGate, CapacityExceeded } from "../lib/capacity.ts";
import { buildFeedbackMail, formatAddress, smtpTransport } from "../notify/email.ts";
import type { AccountPurpose } from "@aihot/contracts/account";

/** Operators can switch the whole channel off without removing credentials. */
export function accountLoginEnabled(): boolean {
  return envFlag("ACCOUNT_LOGIN_ENABLED", true);
}

export type AccountMailProvider = "smtp" | "resend" | "brevo" | "mailgun" | "postmark";

export interface AccountMailConfig {
  provider: AccountMailProvider;
  /** Header From address. With an API provider this is the DMARC-aligned own-domain sender. */
  from: string;
  /** SMTP submission settings (provider === "smtp"); the envelope sender stays `user`. */
  host?: string;
  port?: number;
  user?: string;
  pass?: string;
  /** API key / server token for HTTP providers. */
  apiKey?: string;
  /** Mailgun sending domain. */
  domain?: string;
  /** Optional API base override (regional endpoints, tests). */
  apiBase?: string;
}

const PROVIDERS: AccountMailProvider[] = ["smtp", "resend", "brevo", "mailgun", "postmark"];
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function envAny(names: string[]): string | null {
  for (const name of names) {
    const value = credential("integrations", name);
    if (value) return value.trim();
  }
  return null;
}

/** Explicit ACCOUNT_MAIL_PROVIDER pins the channel; otherwise a configured API key wins over
 *  SMTP so an own-domain credential is never left dormant behind the free-mailbox fallback. */
function resolveProvider(): AccountMailProvider | null {
  const configured = envAny(["ACCOUNT_MAIL_PROVIDER"])?.toLowerCase();
  if (configured) return PROVIDERS.includes(configured as AccountMailProvider) ? (configured as AccountMailProvider) : null;
  if (envAny(["RESEND_API_KEY", "ACCOUNT_RESEND_API_KEY"])) return "resend";
  if (envAny(["BREVO_API_KEY", "ACCOUNT_BREVO_API_KEY"])) return "brevo";
  if (envAny(["MAILGUN_API_KEY", "ACCOUNT_MAILGUN_API_KEY"])) return "mailgun";
  if (envAny(["POSTMARK_SERVER_TOKEN", "ACCOUNT_POSTMARK_SERVER_TOKEN"])) return "postmark";
  return "smtp";
}

function smtpMailConfig(): AccountMailConfig | null {
  const user = credential("integrations", "ACCOUNT_SMTP_USER") ?? credential("integrations", "FEEDBACK_SMTP_USER");
  const pass = credential("integrations", "ACCOUNT_SMTP_PASS") ?? credential("integrations", "FEEDBACK_SMTP_PASS");
  if (!user || !pass) return null;
  const host = credential("integrations", "ACCOUNT_SMTP_HOST") ?? credential("integrations", "FEEDBACK_SMTP_HOST") ?? "smtp.qq.com";
  const portValue = Number(credential("integrations", "ACCOUNT_SMTP_PORT") ?? credential("integrations", "FEEDBACK_SMTP_PORT") ?? "465");
  const from = credential("integrations", "ACCOUNT_MAIL_FROM") ?? user;
  return { provider: "smtp", from, host, port: Number.isFinite(portValue) && portValue > 0 ? portValue : 465, user, pass };
}

function apiMailConfig(provider: Exclude<AccountMailProvider, "smtp">): AccountMailConfig | null {
  const rawFrom = envAny(["ACCOUNT_MAIL_FROM"]);
  if (provider === "resend") {
    const apiKey = envAny(["RESEND_API_KEY", "ACCOUNT_RESEND_API_KEY"]);
    if (!apiKey || !rawFrom || !EMAIL.test(rawFrom)) return null;
    return { provider, from: rawFrom, apiKey, apiBase: (envAny(["RESEND_API_BASE_URL"]) ?? "https://api.resend.com").replace(/\/$/, "") };
  }
  if (provider === "brevo") {
    const apiKey = envAny(["BREVO_API_KEY", "ACCOUNT_BREVO_API_KEY"]);
    if (!apiKey || !rawFrom || !EMAIL.test(rawFrom)) return null;
    return { provider, from: rawFrom, apiKey, apiBase: (envAny(["BREVO_API_BASE_URL"]) ?? "https://api.brevo.com").replace(/\/$/, "") };
  }
  if (provider === "mailgun") {
    const apiKey = envAny(["MAILGUN_API_KEY", "ACCOUNT_MAILGUN_API_KEY"]);
    const domain = envAny(["MAILGUN_DOMAIN", "ACCOUNT_MAILGUN_DOMAIN"]);
    if (!apiKey || !domain) return null;
    const from = rawFrom && EMAIL.test(rawFrom) ? rawFrom : `noreply@${domain}`;
    const region = envAny(["MAILGUN_API_REGION"])?.toLowerCase();
    const apiBase = envAny(["MAILGUN_API_BASE_URL"]) ?? (region === "eu" ? "https://api.eu.mailgun.net" : "https://api.mailgun.net");
    return { provider, from, apiKey, domain, apiBase: apiBase.replace(/\/$/, "") };
  }
  const apiKey = envAny(["POSTMARK_SERVER_TOKEN", "ACCOUNT_POSTMARK_SERVER_TOKEN"]);
  if (!apiKey || !rawFrom || !EMAIL.test(rawFrom)) return null;
  return { provider, from: rawFrom, apiKey, apiBase: (envAny(["POSTMARK_API_BASE_URL"]) ?? "https://api.postmarkapp.com").replace(/\/$/, "") };
}

export function accountMailConfig(): AccountMailConfig | null {
  const provider = resolveProvider();
  if (!provider) return null;
  return provider === "smtp" ? smtpMailConfig() : apiMailConfig(provider);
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

/** Injectable HTTP sender so tests exercise provider payloads without touching the network. */
export const accountMailHttp: {
  post: (url: string, headers: Record<string, string>, body: string) => Promise<{ status: number; text: string }>;
} = {
  post: async (url, headers, body) => {
    const response = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(20_000) });
    return { status: response.status, text: await response.text() };
  },
};

const FROM_NAME = "GEOHOT";

/** Sends one verification code through the configured channel. Throws on any provider failure. */
async function deliverAccountMail(mail: AccountMailConfig, to: string, subject: string, text: string): Promise<void> {
  if (mail.provider === "smtp") {
    const data = buildFeedbackMail({
      from: mail.from,
      fromName: FROM_NAME,
      to,
      subject,
      text,
      date: new Date(),
      autoGenerated: true,
    });
    await smtpTransport.submit({
      host: mail.host!, port: mail.port!, user: mail.user!, pass: mail.pass!, from: mail.user!, to, data,
    });
    return;
  }
  let url: string;
  let headers: Record<string, string>;
  let body: string;
  if (mail.provider === "resend") {
    url = `${mail.apiBase}/emails`;
    headers = { Authorization: `Bearer ${mail.apiKey}`, "Content-Type": "application/json" };
    body = JSON.stringify({
      from: formatAddress(FROM_NAME, mail.from),
      to: [to],
      subject,
      text,
      headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
    });
  } else if (mail.provider === "brevo") {
    url = `${mail.apiBase}/v3/smtp/email`;
    headers = { "api-key": mail.apiKey!, "Content-Type": "application/json", Accept: "application/json" };
    body = JSON.stringify({
      sender: { name: FROM_NAME, email: mail.from },
      to: [{ email: to }],
      subject,
      textContent: text,
      headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
    });
  } else if (mail.provider === "mailgun") {
    url = `${mail.apiBase}/v3/${encodeURIComponent(mail.domain!)}/messages`;
    headers = {
      Authorization: `Basic ${Buffer.from(`api:${mail.apiKey}`, "utf8").toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    };
    const form = new URLSearchParams();
    form.set("from", formatAddress(FROM_NAME, mail.from));
    form.set("to", to);
    form.set("subject", subject);
    form.set("text", text);
    form.set("h:Auto-Submitted", "auto-generated");
    form.set("h:X-Auto-Response-Suppress", "All");
    body = form.toString();
  } else {
    url = `${mail.apiBase}/email`;
    headers = { "X-Postmark-Server-Token": mail.apiKey!, "Content-Type": "application/json", Accept: "application/json" };
    body = JSON.stringify({
      From: formatAddress(FROM_NAME, mail.from),
      To: to,
      Subject: subject,
      TextBody: text,
      MessageStream: "transactional",
      Headers: [
        { Name: "Auto-Submitted", Value: "auto-generated" },
        { Name: "X-Auto-Response-Suppress", Value: "All" },
      ],
    });
  }
  const result = await accountMailHttp.post(url, headers, body);
  if (result.status < 200 || result.status >= 300) {
    const detail = result.text.replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`${mail.provider} 发信失败（HTTP ${result.status}）：${detail}`);
  }
}

export async function sendAccountCodeEmail(to: string, code: string, purpose: AccountPurpose, ttlMinutes: number): Promise<void> {
  const mail = accountMailConfig();
  if (!accountLoginEnabled() || !mail) throw new Error("验证码邮件通道未配置，无法发送验证码");
  const text = accountCodeMailText(code, purpose, ttlMinutes);
  try {
    await delivery.run(() => deliverAccountMail(mail, to, SUBJECT[purpose], text));
  } catch (error) {
    if (error instanceof CapacityExceeded) throw new Error("邮件发送正忙，请稍后再试");
    throw error;
  }
}
