// Reader account login service: 6-digit codes by email (reusing the SMTP channel), expiry, resend and
// wrong-attempt limits, hashed sessions, and the timestamped sync document with optimistic locking.
// SMTP is stubbed so nothing leaves the process; the database is the checkout's throwaway *_test DB.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { sha256 } from "@aihot/backend/lib/ids";
import { smtpTransport, type SmtpOptions } from "@aihot/backend/notify/email";
import { accountLoginAvailable } from "@aihot/backend/accounts/mail";
import {
  AccountError,
  CODE_MAX_ATTEMPTS,
  CODE_TTL_MINUTES,
  READER_SESSION_COOKIE,
  SESSION_DAYS,
  deleteReaderAccount,
  endAllReaderSessionsForEmail,
  endReaderSession,
  getAccountData,
  putAccountData,
  readerSession,
  reportReaderHistory,
  requestCode,
  verifyLoginCode,
} from "@aihot/backend/accounts/service";

process.env.ACCOUNT_SMTP_USER = "account@test.local";
process.env.ACCOUNT_SMTP_PASS = "test-auth-code";
delete process.env.ACCOUNT_SMTP_HOST;
delete process.env.ACCOUNT_SMTP_PORT;
delete process.env.ACCOUNT_MAIL_FROM;

const mailbox: Array<{ to: string; subject: string; text: string }> = [];
const realSubmit = smtpTransport.submit;
smtpTransport.submit = async (o: SmtpOptions) => {
  const encoded = o.data.match(/^Subject: =\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/m);
  const subject = encoded ? Buffer.from(encoded[1]!, "base64").toString("utf8") : (o.data.match(/^Subject: (.*)$/m)?.[1] ?? "");
  // Verification mail is a single base64 text/plain part (no multipart wrapper).
  const split = o.data.indexOf("\r\n\r\n");
  const body = split >= 0 ? o.data.slice(split + 4) : "";
  const text = o.data.includes("Content-Transfer-Encoding: base64") ? Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") : body;
  mailbox.push({ to: o.to, subject, text });
};

const prefix = `acct${tag()}`.toLowerCase();
const emails = new Set<string>();
function emailOf(name: string): string {
  const email = `${name}-${prefix}@test.local`;
  emails.add(email);
  return email;
}

after(async () => {
  for (const email of emails) {
    await sql`DELETE FROM reader_login_codes WHERE email = ${email}`;
    await sql`DELETE FROM reader_accounts WHERE email = ${email}`;
  }
  smtpTransport.submit = realSubmit;
  await closeDb();
});

function codeFrom(text: string): string {
  const match = text.match(/\b(\d{6})\b/);
  assert.ok(match, "mail text carries a 6-digit code");
  return match[1]!;
}

async function sendAndReadCode(email: string, ip: string, purpose: "login" | "logout-all" | "delete" = "login"): Promise<string> {
  const before = mailbox.length;
  const result = await requestCode({ email, purpose, ip });
  assert.equal(result.retryAfter, 60);
  assert.equal(mailbox.length, before + 1, "one mail per accepted code request");
  return codeFrom(mailbox[mailbox.length - 1]!.text);
}

async function ageCodes(email: string, seconds: number): Promise<void> {
  await sql`UPDATE reader_login_codes SET created_at = now() - (${seconds} * interval '1 second') WHERE email = ${email}`;
}

async function loginAccount(email: string, ip: string) {
  const code = await sendAndReadCode(email, ip);
  return verifyLoginCode({ email, code, userAgent: "account-test" });
}

test("email code login: mail carries a 6-digit code valid 10 minutes; wrong tries count down; the right code opens a hashed session", async () => {
  const email = emailOf("basic");
  const started = Date.now();
  const result = await requestCode({ email: `  ${email.toUpperCase()}  `, ip: "203.0.113.11" });
  assert.equal(result.retryAfter, 60);
  const mail = mailbox[mailbox.length - 1]!;
  assert.equal(mail.to, email);
  assert.match(mail.subject, /登录验证码/);
  const code = codeFrom(mail.text);
  assert.match(code, /^\d{6}$/);
  assert.match(mail.text, /10 分钟/);
  const [row] = await sql<{ code_hash: string; expires_at: Date }[]>`
    SELECT code_hash, expires_at FROM reader_login_codes WHERE email = ${email} ORDER BY id DESC LIMIT 1`;
  assert.ok(row);
  assert.notEqual(row!.code_hash, code);
  assert.ok(!row!.code_hash.includes(code), "plaintext code is not stored");
  const ttl = new Date(row!.expires_at).getTime() - started;
  assert.ok(ttl > (CODE_TTL_MINUTES - 1) * 60_000 && ttl <= (CODE_TTL_MINUTES + 1) * 60_000, `ttl=${ttl}`);

  const wrong = code === "000000" ? "111111" : "000000";
  for (let attempt = 1; attempt < CODE_MAX_ATTEMPTS; attempt++) {
    await assert.rejects(
      verifyLoginCode({ email, code: wrong }),
      (error: unknown) => error instanceof AccountError && error.code === "wrong_code" && error.triesLeft === CODE_MAX_ATTEMPTS - attempt,
    );
  }
  const ok = await verifyLoginCode({ email, code, userAgent: "account-test" });
  assert.equal(ok.account.email, email);
  assert.match(ok.token, /^[A-Za-z0-9_-]{40,}$/);
  const [session] = await sql<{ id_hash: string; user_agent: string; expires_at: Date }[]>`
    SELECT id_hash, user_agent, expires_at FROM reader_sessions WHERE account_id = ${ok.account.id}`;
  assert.equal(session!.id_hash, sha256(ok.token));
  assert.notEqual(session!.id_hash, ok.token);
  assert.equal(session!.user_agent, "account-test");
  const sessionTtl = new Date(session!.expires_at).getTime() - Date.now();
  assert.ok(sessionTtl > (SESSION_DAYS - 1) * 86400_000 && sessionTtl <= SESSION_DAYS * 86400_000);
  const found = await readerSession(`other=x; ${READER_SESSION_COOKIE}=${encodeURIComponent(ok.token)}`);
  assert.equal(found?.account.id, ok.account.id);
  assert.equal(await readerSession(`${READER_SESSION_COOKIE}=bogus`), null);
  await assert.rejects(verifyLoginCode({ email, code }), (error: unknown) => error instanceof AccountError && error.code === "code_expired");
});

test("codes expire after their window and lock after five wrong tries", async () => {
  const email = emailOf("expire");
  const code = await sendAndReadCode(email, "203.0.113.12");
  await sql`UPDATE reader_login_codes SET expires_at = now() - interval '1 second' WHERE email = ${email}`;
  await assert.rejects(verifyLoginCode({ email, code }), (error: unknown) => error instanceof AccountError && error.code === "code_expired");

  const email2 = emailOf("attempts");
  const code2 = await sendAndReadCode(email2, "203.0.113.13");
  const wrong = code2 === "000000" ? "111111" : "000000";
  for (let attempt = 1; attempt <= CODE_MAX_ATTEMPTS; attempt++) {
    await assert.rejects(
      verifyLoginCode({ email: email2, code: wrong }),
      (error: unknown) => error instanceof AccountError && error.code === "wrong_code" && error.triesLeft === CODE_MAX_ATTEMPTS - attempt,
    );
  }
  await assert.rejects(verifyLoginCode({ email: email2, code: code2 }), (error: unknown) => error instanceof AccountError && error.code === "code_expired");
});

test("send frequency is capped per mailbox and per address; a resend replaces the previous code", async () => {
  const email = emailOf("cooldown");
  const firstCode = await sendAndReadCode(email, "203.0.113.14");
  const before = mailbox.length;
  await assert.rejects(
    requestCode({ email, ip: "203.0.113.14" }),
    (error: unknown) => error instanceof AccountError && error.code === "too_many" && error.status === 429 && (error.retryAfter ?? 0) > 0 && (error.retryAfter ?? 0) <= 60,
  );
  assert.equal(mailbox.length, before, "the cooldown does not send another mail");

  await ageCodes(email, 61);
  const secondCode = await sendAndReadCode(email, "203.0.113.14");
  assert.notEqual(secondCode, firstCode);
  if (firstCode !== secondCode) {
    await assert.rejects(verifyLoginCode({ email, code: firstCode }), (error: unknown) => error instanceof AccountError && error.code === "wrong_code");
  }
  const ok = await verifyLoginCode({ email, code: secondCode });
  assert.equal(ok.account.email, email);

  // Five codes within an hour: the sixth request is refused before sending.
  const email2 = emailOf("hourly");
  await sendAndReadCode(email2, "203.0.113.15");
  await ageCodes(email2, 120);
  for (let i = 0; i < 4; i++) {
    await sql`INSERT INTO reader_login_codes (email, purpose, code_hash, expires_at, created_at, ip_hash)
              VALUES (${email2}, 'login', 'synthetic', now() + interval '5 minutes', now() - interval '2 minutes', 'synthetic')`;
  }
  const mails2 = mailbox.length;
  await assert.rejects(
    requestCode({ email: email2, ip: "203.0.113.15" }),
    (error: unknown) => error instanceof AccountError && error.code === "too_many" && (error.retryAfter ?? 0) > 60,
  );
  assert.equal(mailbox.length, mails2);

  // Ten codes in one (Shanghai) day: mail_full, checked before the cooldown.
  const email3 = emailOf("daily");
  await sql`INSERT INTO reader_login_codes (email, purpose, code_hash, expires_at, created_at, ip_hash)
            SELECT ${email3}, 'login', 'synthetic', now() + interval '5 minutes',
                   date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' + interval '1 second', 'synthetic'
            FROM generate_series(1, 10)`;
  await assert.rejects(
    requestCode({ email: email3, ip: "203.0.113.16" }),
    (error: unknown) => error instanceof AccountError && error.code === "mail_full" && (error.retryAfter ?? 0) > 0 && (error.retryAfter ?? 0) <= 86400,
  );
  assert.ok(!mailbox.some((mail) => mail.to === email3));
});

test("sync document: validated, optimistic revision, conflict and size limits", async () => {
  const email = emailOf("sync");
  const { account } = await loginAccount(email, "203.0.113.17");
  assert.deepEqual(await getAccountData(account.id), { revision: 0, doc: null });

  const starId = "star1";
  const doc = {
    v: 1,
    stars: {
      [starId]: {
        t: 1000,
        v: { id: starId, title: "地理热点", summary: null, sourceName: "来源", savedAt: "2026-12-27T00:00:00.000Z", publishedAt: null, score: 88, aiSelected: true },
      },
    },
    read: { read1: { t: 2000, v: true } },
    prefs: { theme: { t: 3000, v: "dark" }, timelineOrder: { t: 4000, v: "asc" } },
  };
  const first = await putAccountData(account.id, { base: 0, doc });
  assert.equal(first.revision, 1);
  const stored = await getAccountData(account.id);
  assert.equal(stored.revision, 1);
  assert.deepEqual(stored.doc, first.doc);

  await assert.rejects(putAccountData(account.id, { base: 0, doc }), (error: unknown) => error instanceof AccountError && error.code === "conflict" && error.retryAfter === 5);
  const second = await putAccountData(account.id, { base: 1, doc: { ...doc, prefs: { theme: { t: 5000, v: null } } } });
  assert.equal(second.revision, 2);

  await assert.rejects(putAccountData(account.id, { base: 2, doc: { v: 1, prefs: { accent: { t: 1, v: "red" } } } }), (error: unknown) => error instanceof AccountError && error.code === "invalid_request");
  await assert.rejects(putAccountData(account.id, { base: 2, doc: { v: 1, read: { read1: { t: 1, v: "yes" } } } }), (error: unknown) => error instanceof AccountError && error.code === "invalid_request");
  await assert.rejects(putAccountData(account.id, { base: 2, doc: { v: 1, stars: { "../bad": { t: 1, v: null } } } }), (error: unknown) => error instanceof AccountError && error.code === "invalid_request");

  const manyStars: Record<string, unknown> = {};
  for (let i = 0; i < 1501; i++) {
    const id = `s${i}`;
    manyStars[id] = { t: 1, v: { id, title: "x", summary: null, sourceName: "", savedAt: "2026-12-27T00:00:00.000Z", publishedAt: null, score: null, aiSelected: false } };
  }
  await assert.rejects(putAccountData(account.id, { base: 2, doc: { v: 1, stars: manyStars } }), (error: unknown) => error instanceof AccountError && error.code === "too_large" && error.status === 413);
});

test("browsing history report: idempotent upsert, remove, clear, validation, retention and the 500-row cap", async () => {
  const email = emailOf("history");
  const { account } = await loginAccount(email, "203.0.113.21");
  const base = Date.now() - 5_000;
  const rowsOf = () =>
    sql<{ article_id: string; first_opened_at: Date; last_opened_at: Date; visits: number }[]>`
      SELECT article_id, first_opened_at, last_opened_at, visits FROM reader_history
      WHERE account_id = ${account.id} ORDER BY article_id`;

  assert.deepEqual(await reportReaderHistory(account.id, { items: [] }), { saved: 0, removed: 0 });
  assert.deepEqual(
    await reportReaderHistory(account.id, {
      items: [
        { id: "art-1", first: base, last: base + 1000, visits: 2 },
        { id: "art-2", first: base + 5000, last: base + 6000, visits: 1 },
      ],
    }),
    { saved: 2, removed: 0 },
  );
  let rows = await rowsOf();
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.article_id, "art-1");
  assert.equal(new Date(rows[0]!.first_opened_at).getTime(), base);
  assert.equal(new Date(rows[0]!.last_opened_at).getTime(), base + 1000);
  assert.equal(rows[0]!.visits, 2);

  // An older or retried report never moves a row backwards; a newer one moves it forward.
  await reportReaderHistory(account.id, { items: [{ id: "art-1", first: base + 500, last: base + 500, visits: 1 }] });
  rows = await rowsOf();
  assert.equal(new Date(rows[0]!.first_opened_at).getTime(), base, "earliest first time wins");
  assert.equal(new Date(rows[0]!.last_opened_at).getTime(), base + 1000, "latest last time wins");
  assert.equal(rows[0]!.visits, 2, "largest visit count wins");
  await reportReaderHistory(account.id, { items: [{ id: "art-1", first: base - 1000, last: base + 9000, visits: 4 }] });
  rows = await rowsOf();
  assert.equal(new Date(rows[0]!.first_opened_at).getTime(), base - 1000);
  assert.equal(new Date(rows[0]!.last_opened_at).getTime(), base + 9000);
  assert.equal(rows[0]!.visits, 4);

  assert.deepEqual(await reportReaderHistory(account.id, { remove: ["art-2"] }), { saved: 0, removed: 1 });
  assert.deepEqual((await rowsOf()).map((r) => r.article_id), ["art-1"]);

  await reportReaderHistory(account.id, { items: [{ id: "art-3", first: base, last: base, visits: 1 }] });
  assert.deepEqual(await reportReaderHistory(account.id, { clear: true }), { saved: 0, removed: 0 });
  assert.equal((await rowsOf()).length, 0);

  await assert.rejects(reportReaderHistory(account.id, { items: [{ id: "bad id!", first: base, last: base, visits: 1 }] }), (error: unknown) => error instanceof AccountError && error.code === "invalid_request");
  await assert.rejects(reportReaderHistory(account.id, { items: [{ id: "art-1", first: base, last: base - 1, visits: 1 }] }), (error: unknown) => error instanceof AccountError && error.code === "invalid_request");
  await assert.rejects(reportReaderHistory(account.id, { items: [{ id: "art-1", first: base, last: base, visits: 0 }] }), (error: unknown) => error instanceof AccountError && error.code === "invalid_request");
  const tooMany = Array.from({ length: 201 }, (_, i) => ({ id: `x-${i}`, first: base, last: base, visits: 1 }));
  await assert.rejects(reportReaderHistory(account.id, { items: tooMany }), (error: unknown) => error instanceof AccountError && error.code === "too_large" && error.status === 413);

  // Rows older than the 90-day retention window are pruned on the next report.
  await sql`
    INSERT INTO reader_history (account_id, article_id, first_opened_at, last_opened_at, visits)
    VALUES (${account.id}, 'old-row', now() - interval '91 days', now() - interval '91 days', 1)`;
  await reportReaderHistory(account.id, { items: [{ id: "fresh", first: base, last: base, visits: 1 }] });
  assert.deepEqual((await rowsOf()).map((r) => r.article_id), ["fresh"]);

  // Beyond 500 rows, the oldest by last open time are dropped.
  await sql`
    INSERT INTO reader_history (account_id, article_id, first_opened_at, last_opened_at, visits)
    SELECT ${account.id}, 'bulk-' || g, now() - (g * interval '1 minute'), now() - (g * interval '1 minute'), 1
    FROM generate_series(1, 505) g`;
  await reportReaderHistory(account.id, { items: [{ id: "newest", first: base, last: base, visits: 1 }] });
  const countRows = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM reader_history WHERE account_id = ${account.id}`;
  assert.equal(countRows[0]!.count, 500);
  const capped = await rowsOf();
  assert.ok(capped.some((r) => r.article_id === "bulk-1"), "newest bulk rows survive");
  assert.ok(!capped.some((r) => r.article_id === "bulk-505" || r.article_id === "bulk-504"), "oldest rows dropped");
});

test("logout ends one session; logout-all ends every session; delete removes the account and its cloud data", async () => {
  const email = emailOf("sessions");
  const first = await loginAccount(email, "203.0.113.19");
  await ageCodes(email, 61);
  const second = await loginAccount(email, "203.0.113.19");
  assert.notEqual(first.token, second.token);

  await endReaderSession(`${READER_SESSION_COOKIE}=${first.token}`);
  assert.equal(await readerSession(`${READER_SESSION_COOKIE}=${first.token}`), null);
  assert.ok(await readerSession(`${READER_SESSION_COOKIE}=${second.token}`));

  await putAccountData(second.account.id, { base: 0, doc: { v: 1, read: { r1: { t: 1, v: true } } } });
  await reportReaderHistory(second.account.id, { items: [{ id: "del-me", first: Date.now(), last: Date.now(), visits: 1 }] });
  await ageCodes(email, 61);
  await requestCode({ email, purpose: "logout-all", ip: "203.0.113.19" });
  const logoutAllCode = codeFrom(mailbox[mailbox.length - 1]!.text);
  // A logout-all code cannot sign in (login looks only at login-purpose codes).
  await assert.rejects(verifyLoginCode({ email, code: logoutAllCode }), (error: unknown) => error instanceof AccountError && error.code === "code_expired");
  await endAllReaderSessionsForEmail(email, logoutAllCode);
  assert.equal(await readerSession(`${READER_SESSION_COOKIE}=${second.token}`), null);

  await ageCodes(email, 61);
  await requestCode({ email, purpose: "delete", ip: "203.0.113.19" });
  const deleteCode = codeFrom(mailbox[mailbox.length - 1]!.text);
  await deleteReaderAccount(email, deleteCode);
  const [accountRow] = await sql<{ id: string }[]>`SELECT id FROM reader_accounts WHERE email = ${email}`;
  const [dataRow] = await sql<{ account_id: string }[]>`SELECT account_id FROM reader_account_data WHERE account_id = ${second.account.id}`;
  const [historyRow] = await sql<{ article_id: string }[]>`SELECT article_id FROM reader_history WHERE account_id = ${second.account.id}`;
  assert.equal(accountRow, undefined);
  assert.equal(dataRow, undefined);
  assert.equal(historyRow, undefined);
});

test("without SMTP credentials mail sign-in reports off and refuses to send", async () => {
  const saved = {
    ACCOUNT_SMTP_USER: process.env.ACCOUNT_SMTP_USER,
    ACCOUNT_SMTP_PASS: process.env.ACCOUNT_SMTP_PASS,
    FEEDBACK_SMTP_USER: process.env.FEEDBACK_SMTP_USER,
    FEEDBACK_SMTP_PASS: process.env.FEEDBACK_SMTP_PASS,
  };
  delete process.env.ACCOUNT_SMTP_USER;
  delete process.env.ACCOUNT_SMTP_PASS;
  delete process.env.FEEDBACK_SMTP_USER;
  delete process.env.FEEDBACK_SMTP_PASS;
  try {
    assert.equal(accountLoginAvailable(), false);
    await assert.rejects(requestCode({ email: emailOf("off"), ip: "203.0.113.20" }), (error: unknown) => error instanceof AccountError && error.code === "mail_off" && error.status === 503);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value !== undefined) process.env[key] = value;
    }
  }
  assert.equal(accountLoginAvailable(), true);
});
