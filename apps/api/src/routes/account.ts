// Reader account endpoints: optional email + 6-digit code sign-in, session cookie, and the synced
// document (stars / read / prefs). Public reading never requires any of this; anonymous readers
// simply never call these routes. The admin session and this reader session are separate cookies and
// neither grants the other's access.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { deployBase } from "@aihot/contracts/http-policy";
import { config } from "@aihot/backend/config";
import { etagMatches, sendProblem } from "../http/respond.ts";
import { accountLoginAvailable } from "@aihot/backend/accounts/mail";
import { uploadReaderAvatar } from "@aihot/backend/accounts/avatar";
import { findAvatarOwner, isValidAvatarFileName, readAvatarFile } from "@aihot/backend/accounts/avatar-store";
import {
  AccountError,
  SESSION_DAYS,
  READER_SESSION_COOKIE,
  admitVerify,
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

const MAX_AGE = SESSION_DAYS * 86400;

function clientIp(req: FastifyRequest): string {
  const forwarded = process.env.TRUST_PROXY === "true" ? req.headers["x-real-ip"] : undefined;
  return String(Array.isArray(forwarded) ? forwarded[0] : forwarded ?? req.ip ?? "");
}

function sessionCookie(value: string, maxAgeSeconds: number): string {
  const base = deployBase(config.siteUrl);
  const path = base || "/";
  const secure = config.siteUrl.startsWith("https://");
  return `${READER_SESSION_COOKIE}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

/** Browsers send Origin on cross-site and same-site POST/PUT; reject any other origin. */
function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin) {
    try {
      return new URL(origin).origin === new URL(config.siteUrl).origin;
    } catch {
      return false;
    }
  }
  const site = req.headers["sec-fetch-site"];
  if (typeof site === "string" && site && site !== "same-origin" && site !== "none") return false;
  return true;
}

function bodyOf(req: FastifyRequest): Record<string, unknown> {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

function problem(req: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof AccountError) {
    return sendProblem(req, reply, {
      status: error.status,
      code: error.code,
      detail: error.message,
      retryAfter: error.retryAfter,
      extra: error.triesLeft !== undefined ? { triesLeft: error.triesLeft } : undefined,
    });
  }
  req.log.error({ err: error }, "account api failed");
  return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "服务暂时繁忙，请稍后再试。", retryAfter: 30 });
}

async function avatarUploadFromBody(raw: unknown, contentType: string): Promise<{ data: Buffer; declaredType: string | null }> {
  if (!Buffer.isBuffer(raw)) throw new AccountError(400, "invalid_request", "头像上传格式不正确。");
  let form: FormData;
  try {
    form = await new Response(raw as Buffer<ArrayBuffer>, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw new AccountError(400, "invalid_request", "头像上传格式不正确。");
  }
  const file = form.get("avatar");
  if (!(file instanceof File)) throw new AccountError(400, "invalid_request", "请选择要上传的图片。");
  return { data: Buffer.from(await file.arrayBuffer()), declaredType: file.type || null };
}

export function registerAccount(app: FastifyInstance) {
  // The feedback route registers the same buffer parser on the shared app; keep this guard so a
  // different route registration order in tests never throws FST_ERR_CTP_ALREADY_PRESENT.
  if (!app.hasContentTypeParser("multipart/form-data")) {
    app.addContentTypeParser("multipart/form-data", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  }
  app.get("/api/site/account/options", async (_req, reply) => {
    return reply.header("Cache-Control", "no-store").send({ mail: accountLoginAvailable() });
  });

  app.post("/api/site/account/code", { bodyLimit: 16 * 1024 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    try {
      const b = bodyOf(req);
      const result = await requestCode({ email: b.email, purpose: b.purpose, ip: clientIp(req) });
      return reply.send({ ok: true, retryAfter: result.retryAfter });
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  app.post("/api/site/account/verify", { bodyLimit: 16 * 1024 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    if (!admitVerify(clientIp(req))) {
      return sendProblem(req, reply, { status: 429, code: "too_many", detail: "验证太频繁，请稍后再试。", retryAfter: 900 });
    }
    try {
      const b = bodyOf(req);
      const result = await verifyLoginCode({ email: b.email, code: b.code, userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined });
      reply.header("Set-Cookie", sessionCookie(result.token, MAX_AGE));
      return reply.send({ account: result.account });
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  app.post("/api/site/account/logout", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    await endReaderSession(req.headers.cookie);
    reply.header("Set-Cookie", sessionCookie("", 0));
    return reply.code(204).send();
  });

  app.post("/api/site/account/logout-all", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    try {
      const b = bodyOf(req);
      await endAllReaderSessionsForEmail(b.email, b.code);
      reply.header("Set-Cookie", sessionCookie("", 0));
      return reply.code(204).send();
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  app.post("/api/site/account/delete", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    try {
      const b = bodyOf(req);
      await deleteReaderAccount(b.email, b.code);
      reply.header("Set-Cookie", sessionCookie("", 0));
      return reply.code(204).send();
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  async function accountFor(req: FastifyRequest, reply: FastifyReply) {
    const session = await readerSession(req.headers.cookie);
    if (!session) {
      await sendProblem(req, reply, { status: 401, code: "unauthorized", detail: "请先登录账号。" });
      return null;
    }
    const claimed = req.headers["x-reader-account"];
    if (typeof claimed === "string" && claimed && claimed !== session.account.id) {
      await sendProblem(req, reply, { status: 409, code: "account_changed", detail: "这台设备上记录的账号与当前登录不一致，请重新登录。" });
      return null;
    }
    return session;
  }

  app.get("/api/site/account/data", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      const session = await accountFor(req, reply);
      if (!session) return reply;
      const data = await getAccountData(session.account.id);
      const etag = `"${session.account.id}:${data.revision}"`;
      reply.header("ETag", etag);
      if (etagMatches(req.headers["if-none-match"], etag)) return reply.code(304).send();
      return reply.send({ revision: data.revision, doc: data.doc });
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  app.put("/api/site/account/data", { bodyLimit: 320 * 1024 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    try {
      const session = await accountFor(req, reply);
      if (!session) return reply;
      const result = await putAccountData(session.account.id, req.body);
      return reply.send(result);
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  // Browsing history reported by a signed-in reader: item ids, open times and visit counts only.
  // Anonymous readers never reach this route (the browser client returns before calling it).
  app.post("/api/site/account/history", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    try {
      const session = await accountFor(req, reply);
      if (!session) return reply;
      return reply.send(await reportReaderHistory(session.account.id, req.body));
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  // Upload a custom avatar: signed-in reader only, multipart field `avatar`. The server re-encodes
  // every image to a 512x512 WebP and returns the opaque `img:<file>` reference for the sync doc.
  app.post("/api/site/account/avatar", { bodyLimit: 3 * 1024 * 1024 }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!sameOrigin(req)) return sendProblem(req, reply, { status: 403, code: "forbidden", detail: "请求来源不被允许。" });
    try {
      const session = await accountFor(req, reply);
      if (!session) return reply;
      const input = await avatarUploadFromBody(req.body, String(req.headers["content-type"] ?? ""));
      return reply.send(await uploadReaderAvatar(session.account.id, input));
    } catch (error) {
      return problem(req, reply, error);
    }
  });

  // Public avatar image route: unguessable random file name, immutable cache because a replacement
  // always gets a new URL. The database row is checked before reading the file, so deleting an
  // avatar or an account makes the old URL 404 immediately.
  app.get("/api/site/avatars/:file", async (req, reply) => {
    const file = String((req.params as { file?: string }).file ?? "");
    if (!isValidAvatarFileName(file)) return reply.code(404).header("Cache-Control", "no-store").send();
    const owner = await findAvatarOwner(file);
    if (!owner) return reply.code(404).header("Cache-Control", "no-store").send();
    const data = await readAvatarFile(file);
    if (!data) return reply.code(404).header("Cache-Control", "no-store").send();
    return reply
      .header("Content-Type", "image/webp")
      .header("Cache-Control", "public, max-age=31536000, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .send(data);
  });
}
