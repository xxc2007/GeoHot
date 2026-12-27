// Transactional mail channel selection and payloads: own-domain API providers (Resend / Brevo /
// Mailgun / Postmark) win when configured, QQ SMTP stays as the fallback. No network is touched.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  accountLoginAvailable,
  accountMailConfig,
  accountMailHttp,
  sendAccountCodeEmail,
} from "@aihot/backend/accounts/mail";
import { smtpTransport, type SmtpOptions } from "@aihot/backend/notify/email";

const KEYS = [
  "ACCOUNT_MAIL_PROVIDER", "ACCOUNT_MAIL_FROM", "ACCOUNT_LOGIN_ENABLED",
  "RESEND_API_KEY", "ACCOUNT_RESEND_API_KEY", "RESEND_API_BASE_URL",
  "BREVO_API_KEY", "ACCOUNT_BREVO_API_KEY", "BREVO_API_BASE_URL",
  "MAILGUN_API_KEY", "ACCOUNT_MAILGUN_API_KEY", "MAILGUN_DOMAIN", "ACCOUNT_MAILGUN_DOMAIN", "MAILGUN_API_REGION", "MAILGUN_API_BASE_URL",
  "POSTMARK_SERVER_TOKEN", "ACCOUNT_POSTMARK_SERVER_TOKEN", "POSTMARK_API_BASE_URL",
  "ACCOUNT_SMTP_USER", "ACCOUNT_SMTP_PASS", "ACCOUNT_SMTP_HOST", "ACCOUNT_SMTP_PORT",
  "FEEDBACK_SMTP_USER", "FEEDBACK_SMTP_PASS", "FEEDBACK_SMTP_HOST", "FEEDBACK_SMTP_PORT",
];
const savedEnv = new Map<string, string | undefined>();
const realPost = accountMailHttp.post;
const realSubmit = smtpTransport.submit;
const posts: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
const submitted: SmtpOptions[] = [];

function resetEnv(keep: Record<string, string> = {}): void {
  for (const key of KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(keep)) process.env[key] = value;
}

afterEach(() => {
  accountMailHttp.post = realPost;
  smtpTransport.submit = realSubmit;
  posts.length = 0;
  submitted.length = 0;
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("Resend: own-domain From overrides the QQ fallback and the API payload carries the code", async () => {
  resetEnv({
    ACCOUNT_MAIL_PROVIDER: "resend",
    RESEND_API_KEY: "re_test_key",
    ACCOUNT_MAIL_FROM: "noreply@xxc2007.me",
    FEEDBACK_SMTP_USER: "xxc200707@qq.com",
    FEEDBACK_SMTP_PASS: "qq-auth-code",
  });
  const cfg = accountMailConfig();
  assert.equal(cfg?.provider, "resend");
  assert.equal(cfg?.from, "noreply@xxc2007.me");
  assert.equal(accountLoginAvailable(), true);
  accountMailHttp.post = async (url, headers, body) => {
    posts.push({ url, headers, body });
    return { status: 200, text: '{"id":"email_1"}' };
  };
  await sendAccountCodeEmail("reader@gmail.com", "123456", "login", 10);
  assert.equal(posts.length, 1);
  const post = posts[0]!;
  assert.equal(post.url, "https://api.resend.com/emails");
  assert.equal(post.headers.Authorization, "Bearer re_test_key");
  const payload = JSON.parse(post.body) as { from: string; to: string[]; subject: string; text: string; headers: Record<string, string> };
  assert.equal(payload.from, '"GEOHOT" <noreply@xxc2007.me>');
  assert.deepEqual(payload.to, ["reader@gmail.com"]);
  assert.equal(payload.subject, "GEOHOT 登录验证码");
  assert.match(payload.text, /123456/);
  assert.match(payload.text, /10 分钟/);
  assert.equal(payload.headers["Auto-Submitted"], "auto-generated");
  assert.ok(!post.body.includes("qq-auth-code"));
});

test("provider errors surface as failures without hiding the HTTP status", async () => {
  resetEnv({ ACCOUNT_MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_key", ACCOUNT_MAIL_FROM: "noreply@xxc2007.me" });
  accountMailHttp.post = async () => ({ status: 422, text: '{"message":"domain not verified"}' });
  await assert.rejects(sendAccountCodeEmail("reader@gmail.com", "123456", "login", 10), /resend 发信失败（HTTP 422）.*domain not verified/);
});

test("API keys auto-select their provider when ACCOUNT_MAIL_PROVIDER is unset", async () => {
  resetEnv({ BREVO_API_KEY: "xkeysib-test", ACCOUNT_MAIL_FROM: "no-reply@xxc2007.me" });
  assert.equal(accountMailConfig()?.provider, "brevo");
  accountMailHttp.post = async (url, headers, body) => {
    posts.push({ url, headers, body });
    return { status: 201, text: '{"messageId":"m1"}' };
  };
  await sendAccountCodeEmail("reader@gmail.com", "654321", "delete", 10);
  const post = posts[0]!;
  assert.equal(post.url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(post.headers["api-key"], "xkeysib-test");
  const payload = JSON.parse(post.body) as { sender: { name: string; email: string }; to: Array<{ email: string }>; textContent: string; subject: string };
  assert.deepEqual(payload.sender, { name: "GEOHOT", email: "no-reply@xxc2007.me" });
  assert.deepEqual(payload.to, [{ email: "reader@gmail.com" }]);
  assert.match(payload.subject, /注销账号验证码/);
  assert.match(payload.textContent, /654321/);
});

test("Mailgun and Postmark payloads use their regional endpoints and form/JSON shapes", async () => {
  resetEnv({ MAILGUN_API_KEY: "key-test", MAILGUN_DOMAIN: "mg.xxc2007.me", MAILGUN_API_REGION: "eu", ACCOUNT_MAIL_FROM: "noreply@xxc2007.me" });
  assert.equal(accountMailConfig()?.provider, "mailgun");
  accountMailHttp.post = async (url, headers, body) => {
    posts.push({ url, headers, body });
    return { status: 200, text: '{"id":"m"}' };
  };
  await sendAccountCodeEmail("reader@gmail.com", "111111", "login", 10);
  assert.equal(posts[0]!.url, "https://api.eu.mailgun.net/v3/mg.xxc2007.me/messages");
  assert.equal(posts[0]!.headers.Authorization, `Basic ${Buffer.from("api:key-test").toString("base64")}`);
  const form = new URLSearchParams(posts[0]!.body);
  assert.equal(form.get("from"), '"GEOHOT" <noreply@xxc2007.me>');
  assert.equal(form.get("to"), "reader@gmail.com");
  assert.equal(form.get("h:Auto-Submitted"), "auto-generated");
  assert.match(form.get("text") ?? "", /111111/);

  resetEnv({ POSTMARK_SERVER_TOKEN: "pm-test", ACCOUNT_MAIL_FROM: "noreply@xxc2007.me" });
  posts.length = 0;
  assert.equal(accountMailConfig()?.provider, "postmark");
  accountMailHttp.post = async (url, headers, body) => {
    posts.push({ url, headers, body });
    return { status: 200, text: '{"MessageID":"p"}' };
  };
  await sendAccountCodeEmail("reader@gmail.com", "222222", "logout-all", 10);
  assert.equal(posts[0]!.url, "https://api.postmarkapp.com/email");
  assert.equal(posts[0]!.headers["X-Postmark-Server-Token"], "pm-test");
  const payload = JSON.parse(posts[0]!.body) as { From: string; To: string; MessageStream: string; TextBody: string };
  assert.equal(payload.From, '"GEOHOT" <noreply@xxc2007.me>');
  assert.equal(payload.To, "reader@gmail.com");
  assert.equal(payload.MessageStream, "transactional");
  assert.match(payload.TextBody, /222222/);
});

test("SMTP fallback keeps working and its MIME carries clean headers", async () => {
  resetEnv({ FEEDBACK_SMTP_USER: "xxc200707@qq.com", FEEDBACK_SMTP_PASS: "qq-auth-code", FEEDBACK_SMTP_HOST: "smtp.qq.com", FEEDBACK_SMTP_PORT: "465" });
  assert.equal(accountMailConfig()?.provider, "smtp");
  smtpTransport.submit = async (o) => { submitted.push(o); };
  await sendAccountCodeEmail("reader@gmail.com", "333333", "login", 10);
  assert.equal(submitted.length, 1);
  const o = submitted[0]!;
  assert.equal(o.from, "xxc200707@qq.com", "envelope sender remains the authenticated mailbox");
  assert.ok(o.data.startsWith('From: "GEOHOT" <xxc200707@qq.com>'));
  assert.ok(!o.data.includes("multipart/"));
  assert.ok(/^Message-ID: <[0-9a-f-]+@qq\.com>$/m.test(o.data));
  assert.ok(o.data.includes("Auto-Submitted: auto-generated"));
  assert.ok(o.data.includes("Content-Type: text/plain; charset=UTF-8"));
});

test("an unknown provider or an incomplete API config leaves mail sign-in off instead of silently using QQ", () => {
  resetEnv({ ACCOUNT_MAIL_PROVIDER: "resnd", RESEND_API_KEY: "re_test_key", ACCOUNT_MAIL_FROM: "noreply@xxc2007.me", FEEDBACK_SMTP_USER: "u@qq.com", FEEDBACK_SMTP_PASS: "p" });
  assert.equal(accountMailConfig(), null);
  assert.equal(accountLoginAvailable(), false);
  resetEnv({ ACCOUNT_MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_key", FEEDBACK_SMTP_USER: "u@qq.com", FEEDBACK_SMTP_PASS: "p" });
  assert.equal(accountMailConfig(), null, "Resend without ACCOUNT_MAIL_FROM is not usable");
  resetEnv({ ACCOUNT_MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_key", ACCOUNT_MAIL_FROM: "not-an-email", FEEDBACK_SMTP_USER: "u@qq.com", FEEDBACK_SMTP_PASS: "p" });
  assert.equal(accountMailConfig(), null);
});
