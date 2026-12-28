// Reader account endpoints: optional email + 6-digit code sign-in, session cookie, and the synced
// document (stars / read / prefs). Public reading never requires any of this; anonymous readers
// simply never call these routes. The admin session and this reader session are separate cookies and
// neither grants the other's access.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { deployBase } from "@aihot/contracts/http-policy";
import { config } from "@aihot/backend/config";
import { etagMatches, sendProblem } from "../http/respond.ts";
import { accountLoginAvailable } from "@aihot/backend/accounts/mail";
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

export function registerAccount(app: FastifyInstance) {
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
}
