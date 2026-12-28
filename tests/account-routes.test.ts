// Reader account HTTP surface: options, same-origin guard, code + verify cookie flags (including the
// /geohot prefix + Secure under the production SITE_URL), ETag/304 on the sync document, conflict and logout.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { smtpTransport, type SmtpOptions } from "@aihot/backend/notify/email";
import { buildApp } from "../apps/api/src/app.ts";

process.env.ACCOUNT_SMTP_USER = "account@test.local";
process.env.ACCOUNT_SMTP_PASS = "test-auth-code";

const mailbox: string[] = [];
const realSubmit = smtpTransport.submit;
smtpTransport.submit = async (o: SmtpOptions) => {
  // Verification mail is a single base64 text/plain part (no multipart wrapper).
  const split = o.data.indexOf("\r\n\r\n");
  const body = split >= 0 ? o.data.slice(split + 4) : "";
  const text = o.data.includes("Content-Transfer-Encoding: base64") ? Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") : body;
  mailbox.push(text);
};

const app = await buildApp();
const prefix = `acctroute${tag()}`.toLowerCase();
const emails: string[] = [];
const emailOf = (name: string) => {
  const email = `${name}-${prefix}@test.local`;
  emails.push(email);
  return email;
};
const codeFrom = (text: string) => {
  const m = text.match(/\b(\d{6})\b/);
  assert.ok(m, "6-digit code in mail");
  return m[1]!;
};

after(async () => {
  await app.close();
  for (const email of emails) {
    await sql`DELETE FROM reader_login_codes WHERE email = ${email}`;
    await sql`DELETE FROM reader_accounts WHERE email = ${email}`;
  }
  smtpTransport.submit = realSubmit;
  await closeDb();
});

test("account routes: options, origin guard, cookie flags, data ETag/conflict, logout", async () => {
  const origin = new URL(config.siteUrl).origin;
  const options = await app.inject({ method: "GET", url: "/api/site/account/options" });
  assert.equal(options.statusCode, 200);
  assert.deepEqual(options.json(), { mail: true });
  assert.equal(options.headers["cache-control"], "no-store");

  const crossOrigin = await app.inject({
    method: "POST", url: "/api/site/account/code", headers: { origin: "https://evil.example" }, payload: { email: "x@test.local" },
  });
  assert.equal(crossOrigin.statusCode, 403);
  assert.equal(crossOrigin.json().code, "forbidden");

  const email = emailOf("route");
  const send = await app.inject({ method: "POST", url: "/api/site/account/code", headers: { origin }, payload: { email } });
  assert.equal(send.statusCode, 200);
  assert.equal(send.json().retryAfter, 60);
  const cooldown = await app.inject({ method: "POST", url: "/api/site/account/code", headers: { origin }, payload: { email } });
  assert.equal(cooldown.statusCode, 429);
  assert.equal(cooldown.json().code, "too_many");
  assert.ok(cooldown.json().retryAfter > 0);
  assert.ok(Number(cooldown.headers["retry-after"]) > 0);

  const code = codeFrom(mailbox[mailbox.length - 1]!);
  const wrong = code === "000000" ? "111111" : "000000";
  const bad = await app.inject({ method: "POST", url: "/api/site/account/verify", headers: { origin }, payload: { email, code: wrong } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().code, "wrong_code");
  assert.equal(bad.json().triesLeft, 4);

  const ok = await app.inject({ method: "POST", url: "/api/site/account/verify", headers: { origin }, payload: { email, code } });
  assert.equal(ok.statusCode, 200);
  const account = ok.json().account as { id: string; email: string };
  assert.equal(account.email, email);
  const setCookie = String(ok.headers["set-cookie"] ?? "");
  assert.match(setCookie, /^geohot_reader=[A-Za-z0-9_-]+;/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\/(;|$)/);
  assert.match(setCookie, /Max-Age=7776000/);
  assert.doesNotMatch(setCookie, /Secure/);
  const cookie = setCookie.split(";")[0]!;

  const noCookie = await app.inject({ method: "GET", url: "/api/site/account/data", headers: { "x-reader-account": account.id } });
  assert.equal(noCookie.statusCode, 401);
  const mismatch = await app.inject({ method: "GET", url: "/api/site/account/data", headers: { cookie, "x-reader-account": "00000000-0000-0000-0000-000000000000" } });
  assert.equal(mismatch.statusCode, 409);
  assert.equal(mismatch.json().code, "account_changed");

  const empty = await app.inject({ method: "GET", url: "/api/site/account/data", headers: { cookie, "x-reader-account": account.id } });
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json(), { revision: 0, doc: null });

  const doc = { v: 1, read: { read1: { t: 10, v: true } }, prefs: { theme: { t: 20, v: "dark" } } };
  const put = await app.inject({ method: "PUT", url: "/api/site/account/data", headers: { cookie, "x-reader-account": account.id, origin }, payload: { base: 0, doc } });
  assert.equal(put.statusCode, 200);
  assert.equal(put.json().revision, 1);
  const etag = `"${account.id}:1"`;
  const cached = await app.inject({ method: "GET", url: "/api/site/account/data", headers: { cookie, "x-reader-account": account.id, "if-none-match": etag } });
  assert.equal(cached.statusCode, 304);
  assert.equal(cached.body, "");
  const stale = await app.inject({ method: "PUT", url: "/api/site/account/data", headers: { cookie, "x-reader-account": account.id, origin }, payload: { base: 0, doc } });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, "conflict");

  const crossHistory = await app.inject({ method: "POST", url: "/api/site/account/history", headers: { origin: "https://evil.example", cookie }, payload: { items: [] } });
  assert.equal(crossHistory.statusCode, 403);
  const noCookieHistory = await app.inject({ method: "POST", url: "/api/site/account/history", headers: { origin }, payload: { items: [] } });
  assert.equal(noCookieHistory.statusCode, 401);
  const mismatchHistory = await app.inject({ method: "POST", url: "/api/site/account/history", headers: { origin, cookie, "x-reader-account": "00000000-0000-0000-0000-000000000000" }, payload: { items: [] } });
  assert.equal(mismatchHistory.statusCode, 409);
  assert.equal(mismatchHistory.json().code, "account_changed");
  const history = await app.inject({
    method: "POST", url: "/api/site/account/history", headers: { origin, cookie, "x-reader-account": account.id },
    payload: { items: [{ id: "route-art", first: Date.now() - 1000, last: Date.now(), visits: 1 }] },
  });
  assert.equal(history.statusCode, 200);
  assert.deepEqual(history.json(), { saved: 1, removed: 0 });
  assert.equal(history.headers["cache-control"], "no-store");

  const logout = await app.inject({ method: "POST", url: "/api/site/account/logout", headers: { cookie, origin }, payload: {} });
  assert.equal(logout.statusCode, 204);
  assert.match(String(logout.headers["set-cookie"] ?? ""), /Max-Age=0/);
  const afterLogout = await app.inject({ method: "GET", url: "/api/site/account/data", headers: { cookie, "x-reader-account": account.id } });
  assert.equal(afterLogout.statusCode, 401);
});

test("under the production sub-path the session cookie is scoped to /geohot and Secure", async () => {
  const saved = config.siteUrl;
  try {
    config.siteUrl = "https://xxc2007.me/geohot";
    const origin = "https://xxc2007.me";
    const email = emailOf("prodpath");
    const send = await app.inject({ method: "POST", url: "/api/site/account/code", headers: { origin }, payload: { email } });
    assert.equal(send.statusCode, 200);
    const code = codeFrom(mailbox[mailbox.length - 1]!);
    const ok = await app.inject({ method: "POST", url: "/api/site/account/verify", headers: { origin }, payload: { email, code } });
    assert.equal(ok.statusCode, 200);
    const setCookie = String(ok.headers["set-cookie"] ?? "");
    assert.match(setCookie, /; Path=\/geohot;/);
    assert.match(setCookie, /; Secure/);
    const foreign = await app.inject({ method: "POST", url: "/api/site/account/logout", headers: { origin: "https://xxc2007.me.evil.example" }, payload: {} });
    assert.equal(foreign.statusCode, 403);
  } finally {
    config.siteUrl = saved;
  }
});
