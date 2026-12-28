// HTTP surface for uploaded avatars: login required, same-origin guard, multipart upload, public
// immutable image route, fake MIME/oversize/limit handling, and sync-doc ownership via the real app.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import sharp from "sharp";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { smtpTransport, type SmtpOptions } from "@aihot/backend/notify/email";
import { avatarDir, removeAvatarFile } from "@aihot/backend/accounts/avatar-store";
import { buildApp } from "../apps/api/src/app.ts";
import path from "node:path";
import { stat } from "node:fs/promises";

process.env.ACCOUNT_SMTP_USER = "account@test.local";
process.env.ACCOUNT_SMTP_PASS = "test-auth-code";

const mailbox: string[] = [];
const realSubmit = smtpTransport.submit;
smtpTransport.submit = async (o: SmtpOptions) => {
  const split = o.data.indexOf("\r\n\r\n");
  const body = split >= 0 ? o.data.slice(split + 4) : "";
  const text = o.data.includes("Content-Transfer-Encoding: base64") ? Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") : body;
  mailbox.push(text);
};

const app = await buildApp();
const prefix = `avtr${tag()}`.toLowerCase();
const emails: string[] = [];
const createdFiles: string[] = [];
const emailOf = (name: string) => {
  const email = `${name}-${prefix}@test.local`;
  emails.push(email);
  return email;
};
const codeFrom = (text: string) => {
  const match = text.match(/\b(\d{6})\b/);
  assert.ok(match, "6-digit code in mail");
  return match[1]!;
};

async function login(email: string, origin: string): Promise<{ cookie: string; accountId: string }> {
  const send = await app.inject({ method: "POST", url: "/api/site/account/code", headers: { origin }, payload: { email } });
  assert.equal(send.statusCode, 200);
  const code = codeFrom(mailbox[mailbox.length - 1]!);
  const ok = await app.inject({ method: "POST", url: "/api/site/account/verify", headers: { origin }, payload: { email, code } });
  assert.equal(ok.statusCode, 200);
  const setCookie = String(ok.headers["set-cookie"] ?? "");
  const cookie = setCookie.split(";")[0]!;
  const account = ok.json().account as { id: string };
  return { cookie, accountId: account.id };
}

async function multipart(data: Buffer, filename = "avatar.png", type = "image/png", field = "avatar"): Promise<{ payload: Buffer; contentType: string }> {
  const form = new FormData();
  const bytes = Uint8Array.from(data);
  form.append(field, new File([bytes], filename, { type }));
  const request = new Request("http://localhost/avatar", { method: "POST", body: form });
  const payload = Buffer.from(await request.arrayBuffer());
  return { payload, contentType: String(request.headers.get("content-type") ?? "") };
}

async function exists(file: string): Promise<boolean> {
  return stat(path.join(avatarDir(), file)).then(() => true, () => false);
}

after(async () => {
  await app.close();
  for (const id of await sql<{ account_id: string; file_name: string }[]>`
    SELECT v.account_id::text AS account_id, v.file_name FROM reader_avatars v
    JOIN reader_accounts a ON a.id = v.account_id WHERE a.email = ANY(${emails}::text[])`) {
    await removeAvatarFile(id.file_name);
  }
  for (const file of createdFiles) await removeAvatarFile(file);
  for (const email of emails) {
    await sql`DELETE FROM reader_login_codes WHERE email = ${email}`;
    await sql`DELETE FROM reader_accounts WHERE email = ${email}`;
  }
  smtpTransport.submit = realSubmit;
  await closeDb();
});

test("avatar routes: auth, origin guard, upload, public WebP cache headers, fake/oversize rejection and limits", async () => {
  const origin = new URL(config.siteUrl).origin;
  const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 200, g: 70, b: 40, alpha: 1 } } }).png().toBuffer();
  const upload = await multipart(png, "me.png", "image/png");

  const noAuth = await app.inject({ method: "POST", url: "/api/site/account/avatar", headers: { origin, "content-type": upload.contentType }, payload: upload.payload });
  assert.equal(noAuth.statusCode, 401);

  const email = emailOf("route");
  const { cookie, accountId } = await login(email, origin);
  const cross = await app.inject({ method: "POST", url: "/api/site/account/avatar", headers: { origin: "https://evil.example", cookie, "content-type": upload.contentType }, payload: upload.payload });
  assert.equal(cross.statusCode, 403);

  const ok = await app.inject({
    method: "POST", url: "/api/site/account/avatar",
    headers: { origin, cookie, "x-reader-account": accountId, "content-type": upload.contentType },
    payload: upload.payload,
  });
  assert.equal(ok.statusCode, 200);
  const created = ok.json() as { avatar: string; file: string; url: string; width: number; height: number };
  assert.match(created.avatar, /^img:[a-f0-9]{32}\.webp$/);
  assert.equal(created.url, `/api/site/avatars/${created.file}`);
  assert.equal(created.width, 512);
  assert.equal(created.height, 512);
  createdFiles.push(created.file);
  assert.equal(ok.headers["cache-control"], "no-store");

  const served = await app.inject({ method: "GET", url: created.url });
  assert.equal(served.statusCode, 200);
  assert.equal(served.headers["content-type"], "image/webp");
  assert.equal(served.headers["x-content-type-options"], "nosniff");
  assert.match(String(served.headers["cache-control"]), /public, max-age=31536000, immutable/);
  assert.equal(served.rawPayload.subarray(0, 4).toString("latin1"), "RIFF");
  assert.equal(served.rawPayload.subarray(8, 12).toString("latin1"), "WEBP");

  const badName = await app.inject({ method: "GET", url: "/api/site/avatars/not-a-file.webp" });
  assert.equal(badName.statusCode, 404);
  const missing = await app.inject({ method: "GET", url: `/api/site/avatars/${"0".repeat(32)}.webp` });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.headers["cache-control"], "no-store");

  const second = await app.inject({
    method: "POST", url: "/api/site/account/avatar",
    headers: { origin, cookie, "x-reader-account": accountId, "content-type": upload.contentType },
    payload: upload.payload,
  });
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().code, "avatar_limited");
  assert.ok(Number(second.headers["retry-after"] ?? second.json().retryAfter) > 0);

  const svg = await multipart(Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"10\" height=\"10\"/></svg>"), "evil.png", "image/png");
  const fake = await app.inject({
    method: "POST", url: "/api/site/account/avatar",
    headers: { origin, cookie, "x-reader-account": accountId, "content-type": svg.contentType },
    payload: svg.payload,
  });
  assert.equal(fake.statusCode, 400);
  assert.equal(fake.json().code, "avatar_invalid_type");

  const hugeData = Buffer.alloc(2 * 1024 * 1024 + 16, 0);
  hugeData.set(png.subarray(0, 8), 0);
  const huge = await multipart(hugeData, "big.png", "image/png");
  const tooLarge = await app.inject({
    method: "POST", url: "/api/site/account/avatar",
    headers: { origin, cookie, "x-reader-account": accountId, "content-type": huge.contentType },
    payload: huge.payload,
  });
  assert.equal(tooLarge.statusCode, 413);
  assert.equal(tooLarge.json().code, "avatar_too_large");

  const empty = await multipart(Buffer.from("x"), "x.png", "image/png", "other");
  const noFile = await app.inject({
    method: "POST", url: "/api/site/account/avatar",
    headers: { origin, cookie, "x-reader-account": accountId, "content-type": empty.contentType },
    payload: empty.payload,
  });
  assert.equal(noFile.statusCode, 400);
  assert.equal(noFile.json().code, "invalid_request");

  assert.ok(await exists(created.file));
  // Sync document accepts the uploaded reference for its owner.
  const put = await app.inject({
    method: "PUT", url: "/api/site/account/data",
    headers: { origin, cookie, "x-reader-account": accountId },
    payload: { base: 0, doc: { v: 1, prefs: { avatar: { t: 500, v: created.avatar } } } },
  });
  assert.equal(put.statusCode, 200);

  // Reverting to a built-in avatar on sync deletes the stored file and its row.
  const revert = await app.inject({
    method: "PUT", url: "/api/site/account/data",
    headers: { origin, cookie, "x-reader-account": accountId },
    payload: { base: 1, doc: { v: 1, prefs: { avatar: { t: 600, v: "star:amber" } } } },
  });
  assert.equal(revert.statusCode, 200);
  assert.equal(await exists(created.file), false);
  const gone = await app.inject({ method: "GET", url: created.url });
  assert.equal(gone.statusCode, 404);
});
