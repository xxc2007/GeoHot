// Uploaded reader avatars: strict magic-byte/size validation, sharp re-encode to 512x512 WebP with
// metadata stripped, per-account cooldown/hourly limits and file cleanup on replacement, sync-doc
// changes and account deletion. Uses the checkout's throwaway *_test database.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { after, test } from "node:test";
import sharp from "sharp";
import { closeDb, sql } from "@aihot/backend/db";
import { smtpTransport, type SmtpOptions } from "@aihot/backend/notify/email";
import {
  AccountError,
  deleteReaderAccount,
  putAccountData,
  requestCode,
} from "@aihot/backend/accounts/service";
import {
  AVATAR_MAX_UPDATES_PER_HOUR,
  AVATAR_MIN_INTERVAL_MS,
  resetAvatarRateWindows,
  uploadReaderAvatar,
} from "@aihot/backend/accounts/avatar";
import { avatarDir, readAvatarFile, removeAvatarFile } from "@aihot/backend/accounts/avatar-store";
import { AVATAR_IMAGE_FILE_PATTERN, DEFAULT_AVATAR, uploadedAvatarFile } from "@aihot/contracts/account";
import path from "node:path";

process.env.ACCOUNT_SMTP_USER = "account@test.local";
process.env.ACCOUNT_SMTP_PASS = "test-auth-code";
delete process.env.ACCOUNT_SMTP_HOST;
delete process.env.ACCOUNT_SMTP_PORT;
delete process.env.ACCOUNT_MAIL_FROM;

const mailbox: Array<{ to: string; text: string }> = [];
const realSubmit = smtpTransport.submit;
smtpTransport.submit = async (o: SmtpOptions) => {
  const split = o.data.indexOf("\r\n\r\n");
  const body = split >= 0 ? o.data.slice(split + 4) : "";
  const text = o.data.includes("Content-Transfer-Encoding: base64") ? Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") : body;
  mailbox.push({ to: o.to, text });
};

const prefix = `avatar${tag()}`.toLowerCase();
const accountIds: string[] = [];
const emails: string[] = [];
async function makeAccount(name: string): Promise<{ id: string; email: string }> {
  const email = `${name}-${prefix}@test.local`;
  emails.push(email);
  const [row] = await sql<{ id: string }[]>`INSERT INTO reader_accounts (email) VALUES (${email}) RETURNING id::text AS id`;
  assert.ok(row?.id);
  accountIds.push(row!.id);
  return { id: row!.id, email };
}

function codeFrom(text: string): string {
  const match = text.match(/\b(\d{6})\b/);
  assert.ok(match, "mail carries a 6-digit code");
  return match[1]!;
}

async function image(format: "png" | "jpeg" | "webp", width: number, height: number, color: { r: number; g: number; b: number }): Promise<Buffer> {
  const pipeline = sharp({ create: { width, height, channels: 4, background: { ...color, alpha: 1 } } });
  if (format === "png") return pipeline.png().toBuffer();
  if (format === "jpeg") return pipeline.jpeg().toBuffer();
  return pipeline.webp().toBuffer();
}

/** Insert a JPEG COM segment after SOI to prove re-encoding strips metadata. */
function withJpegComment(jpeg: Buffer, text: string): Buffer {
  const body = Buffer.from(text, "utf8");
  const seg = Buffer.alloc(4 + body.length);
  seg[0] = 0xff;
  seg[1] = 0xfe;
  seg.writeUInt16BE(body.length + 2, 2);
  body.copy(seg, 4);
  return Buffer.concat([jpeg.subarray(0, 2), seg, jpeg.subarray(2)]);
}

function rejectsCode(promise: Promise<unknown>, code: string, status?: number) {
  return assert.rejects(promise, (error: unknown) => error instanceof AccountError && error.code === code && (status === undefined || error.status === status));
}

async function fileExists(file: string): Promise<boolean> {
  return stat(path.join(avatarDir(), file)).then(() => true, () => false);
}

after(async () => {
  for (const id of accountIds) {
    const rows = await sql<{ file_name: string }[]>`SELECT file_name FROM reader_avatars WHERE account_id = ${id}`;
    for (const row of rows) await removeAvatarFile(row.file_name);
  }
  for (const email of emails) {
    await sql`DELETE FROM reader_login_codes WHERE email = ${email}`;
    await sql`DELETE FROM reader_accounts WHERE email = ${email}`;
  }
  smtpTransport.submit = realSubmit;
  await closeDb();
});

test("avatar upload accepts PNG/JPEG/WebP by magic bytes, re-encodes to a clean 512px WebP and strips metadata", async () => {
  const png = await image("png", 800, 400, { r: 200, g: 60, b: 30 });
  const jpeg = withJpegComment(await image("jpeg", 600, 900, { r: 30, g: 80, b: 200 }), "GEOHOT-EXIF-MARKER");
  const webp = await image("webp", 300, 300, { r: 10, g: 150, b: 140 });
  const cases = [
    { format: "png", data: png, mime: "image/png" },
    { format: "jpeg", data: jpeg, mime: "image/jpeg" },
    { format: "webp", data: webp, mime: "image/webp" },
  ];
  for (const item of cases) {
    resetAvatarRateWindows();
    const { id } = await makeAccount(`ok-${item.format}`);
    const result = await uploadReaderAvatar(id, { data: item.data, declaredType: item.mime });
    assert.match(result.avatar, /^img:[a-f0-9]{32}\.webp$/);
    assert.equal(uploadedAvatarFile(result.avatar), result.file);
    assert.match(result.file, AVATAR_IMAGE_FILE_PATTERN);
    assert.equal(result.url, `/api/site/avatars/${result.file}`);
    assert.equal(result.width, 512);
    assert.equal(result.height, 512);
    assert.ok(await fileExists(result.file), "avatar file written to the persistent data dir");
    const stored = await readAvatarFile(result.file);
    assert.ok(stored && stored.length === result.bytes);
    const meta = await sharp(stored).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
    assert.equal(meta.exif, undefined, "EXIF is stripped by re-encoding");
    assert.ok(!stored.includes(Buffer.from("GEOHOT-EXIF-MARKER")), "comment/metadata removed");
    const [row] = await sql<{ bytes: number; width: number; height: number }[]>`
      SELECT bytes, width, height FROM reader_avatars WHERE account_id = ${id} AND file_name = ${result.file}`;
    assert.ok(row);
    assert.equal(row!.bytes, result.bytes);
    assert.equal(row!.width, 512);
    assert.equal(row!.height, 512);
  }
});

test("avatar upload rejects SVG, spoofed MIME, broken magic, oversized source and empty data", async () => {
  const { id } = await makeAccount("invalid");
  const png = await image("png", 64, 64, { r: 1, g: 2, b: 3 });
  const before = (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM reader_avatars WHERE account_id = ${id}`)[0]!.n;
  await rejectsCode(uploadReaderAvatar(id, { data: Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>"), declaredType: "image/png" }), "avatar_invalid_type", 400);
  await rejectsCode(uploadReaderAvatar(id, { data: png, declaredType: "image/svg+xml" }), "avatar_invalid_type", 400);
  await rejectsCode(uploadReaderAvatar(id, { data: Buffer.from("not an image at all, just text"), declaredType: "image/png" }), "avatar_invalid_type", 400);
  await rejectsCode(uploadReaderAvatar(id, { data: Buffer.concat([png.subarray(0, 8), Buffer.alloc(64, 0x41)]), declaredType: "image/png" }), "avatar_invalid_image", 400);
  await rejectsCode(uploadReaderAvatar(id, { data: Buffer.alloc(2 * 1024 * 1024 + 1, 0), declaredType: "image/png" }), "avatar_too_large", 413);
  await rejectsCode(uploadReaderAvatar(id, { data: Buffer.alloc(0), declaredType: "image/png" }), "avatar_invalid_image", 400);
  const after = (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM reader_avatars WHERE account_id = ${id}`)[0]!.n;
  assert.equal(after, before, "rejected uploads leave no row behind");
});

test("avatar updates enforce the cooldown and hourly cap, replace the old file and change the URL", async () => {
  resetAvatarRateWindows();
  const { id } = await makeAccount("limits");
  const png = await image("png", 120, 120, { r: 180, g: 40, b: 80 });
  const jpg = await image("jpeg", 200, 100, { r: 20, g: 120, b: 60 });
  const now = 1_800_000_000_000;
  const first = await uploadReaderAvatar(id, { data: png, declaredType: "image/png" }, now);
  assert.ok(await fileExists(first.file));
  await assert.rejects(uploadReaderAvatar(id, { data: jpg, declaredType: "image/jpeg" }, now + 5_000), (error: unknown) =>
    error instanceof AccountError && error.code === "avatar_limited" && error.status === 429 && (error.retryAfter ?? 0) > 0);
  assert.ok(await fileExists(first.file), "rejected update kept the current file");

  const second = await uploadReaderAvatar(id, { data: jpg, declaredType: "image/jpeg" }, now + AVATAR_MIN_INTERVAL_MS + 1);
  assert.notEqual(second.file, first.file, "a replacement gets a new URL");
  assert.ok(await fileExists(second.file));
  assert.equal(await fileExists(first.file), false, "old file removed on replacement");
  const rows = await sql<{ file_name: string }[]>`SELECT file_name FROM reader_avatars WHERE account_id = ${id}`;
  assert.deepEqual(rows.map((r) => r.file_name), [second.file], "one active avatar row per account");

  resetAvatarRateWindows();
  let clock = now + 2 * AVATAR_MIN_INTERVAL_MS + 2;
  let lastFile = second.file;
  for (let i = 0; i < AVATAR_MAX_UPDATES_PER_HOUR; i++) {
    const res = await uploadReaderAvatar(id, { data: png, declaredType: "image/png" }, clock);
    assert.notEqual(res.file, lastFile);
    lastFile = res.file;
    clock += AVATAR_MIN_INTERVAL_MS + 1;
  }
  await assert.rejects(uploadReaderAvatar(id, { data: jpg, declaredType: "image/jpeg" }, clock), (error: unknown) =>
    error instanceof AccountError && error.code === "avatar_limited" && error.status === 429);
});

test("avatar references in sync documents are ownership-checked and removed files are cleaned on revert", async () => {
  resetAvatarRateWindows();
  const a = await makeAccount("owner-a");
  const b = await makeAccount("owner-b");
  const png = await image("png", 100, 100, { r: 70, g: 90, b: 120 });
  const uploaded = await uploadReaderAvatar(a.id, { data: png, declaredType: "image/png" });

  const saved = await putAccountData(a.id, { base: 0, doc: { v: 1, prefs: { avatar: { t: 1000, v: uploaded.avatar } } } });
  assert.equal(saved.revision, 1);
  assert.ok(await fileExists(uploaded.file), "referenced avatar stays on disk");

  await rejectsCode(putAccountData(b.id, { base: 0, doc: { v: 1, prefs: { avatar: { t: 1000, v: uploaded.avatar } } } }), "invalid_request", 400);
  const missingRef = `img:${"0".repeat(32)}.webp`;
  const normalized = await putAccountData(b.id, { base: 0, doc: { v: 1, prefs: { avatar: { t: 1000, v: missingRef } } } });
  const normalizedDoc = normalized.doc as { prefs?: { avatar?: { v?: string } } };
  assert.equal(normalizedDoc.prefs?.avatar?.v, DEFAULT_AVATAR, "a stale image reference falls back to the built-in default");

  await putAccountData(a.id, { base: 1, doc: { v: 1, prefs: { avatar: { t: 2000, v: "star:amber" } } } });
  const rows = await sql<{ file_name: string }[]>`SELECT file_name FROM reader_avatars WHERE account_id = ${a.id}`;
  assert.equal(rows.length, 0, "reverting to a built-in avatar removes the row");
  assert.equal(await fileExists(uploaded.file), false, "reverting to a built-in avatar removes the file");
});

test("deleting an account removes its uploaded avatar row and file", async () => {
  resetAvatarRateWindows();
  const account = await makeAccount("delete");
  const png = await image("png", 90, 90, { r: 90, g: 30, b: 30 });
  const uploaded = await uploadReaderAvatar(account.id, { data: png, declaredType: "image/png" });
  assert.ok(await fileExists(uploaded.file));
  const before = mailbox.length;
  await requestCode({ email: account.email, purpose: "delete", ip: "203.0.113.77" });
  assert.equal(mailbox.length, before + 1);
  const code = codeFrom(mailbox[mailbox.length - 1]!.text);
  await deleteReaderAccount(account.email, code);
  const rows = await sql<{ file_name: string }[]>`SELECT file_name FROM reader_avatars WHERE account_id = ${account.id}`;
  assert.equal(rows.length, 0);
  assert.equal(await fileExists(uploaded.file), false, "account deletion removes the avatar file");
});
