// Production web server: built client assets, the shared redirect table and SSR. Api-owned paths are
// proxied to the api process, so one port serves the whole site; a reverse proxy in front may also send
// them to the api directly.
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequestListener } from "@react-router/node";
import { createAdminControl, isAdminControlPath } from "./admin-control.ts";
import { deployBase, isApiOwned, resolveRedirect, toAppPath, toPublicPath } from "@aihot/contracts/http-policy";

const PORT = Number(process.env.WEB_PORT || process.env.PORT || 3000);
const HOST = process.env.WEB_HOST || "127.0.0.1";
const API = new URL(process.env.API_BASE_URL || "http://127.0.0.1:3001");
/**
 * Whether a reverse proxy in front (Caddy, nginx) records the visitor in X-Forwarded-For. Without one
 * the header is never believed: a visitor could name any address and slip past the api's per-visitor
 * limits (sign-in attempts, feedback).
 */
const TRUST_PROXY = process.env.TRUST_PROXY === "true";
const CLIENT_DIR = path.resolve(import.meta.dirname, "build/client");
/** Browsers keep a page at most this long, so a withdrawal reaches them within minutes. */
const BROWSER_MAX_SECONDS = 300;

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
  ".map": "application/json",
};

// 2026-11-04：干净 clone 上直接 `node --env-file=.env apps/web/server.ts` 会在这里抛一个
// ERR_MODULE_NOT_FOUND —— 对第一次跑这个仓库的人，那句话等于"这个项目坏了"。
// 这里把缺的那一步直接说出来（构建产物不进 git，必须先建）。
const buildEntry = path.resolve(import.meta.dirname, "build/server/index.js");
if (!existsSync(buildEntry)) {
  console.error(
    [
      "web 还没构建过：apps/web/build/server/index.js 不存在。",
      "先跑一次：",
      "  npm run build -w @aihot/web",
      "然后重新启动：",
      "  node --env-file=.env --env-file=.env.ports apps/web/server.ts",
    ].join("\n"),
  );
  process.exit(9);
}
const build = await import(pathToFileURL(buildEntry).href);
const ssr = createRequestListener({ build, mode: "production" });
const control = await createAdminControl();

/**
 * The path this deployment answers on (`/geohot`), taken from the build so it can never disagree with the
 * client bundle or with `basename`. Empty at the domain root, where every call below returns its argument.
 */
const BASE = (() => {
  const basename = String(build.basename ?? "/");
  return basename === "/" ? "" : basename.replace(/\/+$/, "");
})();
const siteBase = deployBase(process.env.SITE_URL);
if (siteBase !== BASE) {
  console.warn(JSON.stringify({ level: "warn", msg: "SITE_URL path and the built basename disagree", basename: BASE || "/", siteUrl: process.env.SITE_URL ?? "" }));
}

class BadRequest extends Error {}

/** Hashed build assets are immutable; anything else from the client build gets a short cache. */
async function serveStatic(pathname: string, res: import("node:http").ServerResponse): Promise<boolean> {
  if (pathname.includes("..") || pathname.endsWith("/")) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new BadRequest("malformed percent-encoding");
  }
  const file = path.join(CLIENT_DIR, decoded);
  // startsWith(CLIENT_DIR) is not enough: a sibling directory named CLIENT_DIR + "-bak" shares the
  // prefix. Resolve the relative path and reject anything that escapes the client dir, including
  // percent-encoded ".." that decodeURIComponent unfolded before this check.
  const rel = path.relative(CLIENT_DIR, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return false;
  const immutable = pathname.startsWith("/assets/");
  applySecurityHeaders(res);
  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  });
  createReadStream(file).pipe(res);
  return true;
}

// 2026-11-06 复核：HTML 与 API 两条主路径此前没有任何安全头，CSP 只活在 nginx 片段里，
// 直连 3000 或未被覆盖的路径就裸奔。这里补最小集合（不碰 script-src，不会白屏）：
// 禁嵌套、禁插件内容、禁 base 改写，外加 nosniff / Referrer / frame 三件套。
function applySecurityHeaders(target: import("node:http").ServerResponse, contentType?: string) {
  const html = String(contentType ?? target.getHeader("Content-Type") ?? "").toLowerCase().startsWith("text/html");
  if (!target.hasHeader("X-Content-Type-Options")) target.setHeader("X-Content-Type-Options", "nosniff");
  if (!target.hasHeader("Referrer-Policy")) target.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (!target.hasHeader("X-Frame-Options")) target.setHeader("X-Frame-Options", "DENY");
  if (html && !target.hasHeader("Content-Security-Policy")) {
    target.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
  }
}

// One bad request must never take the process down: answer it and keep serving.
const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    const bad = error instanceof BadRequest || error instanceof URIError;
    if (!bad) console.error(JSON.stringify({ level: "error", msg: "web request failed", path: (req.url ?? "").split("?")[0]!.slice(0, 200), error: String(error).slice(0, 500) }));
    if (res.headersSent) return res.destroy();
    applySecurityHeaders(res);
    res.writeHead(bad ? 400 : 500, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(bad ? "Bad request" : "Internal error");
  });
});

/** Public navigation returns all matched loaders, so `_routes` never changes a cached answer. */
function pageCache(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, appPath: string) {
  const url = new URL(req.url ?? "/", "http://web.local");
  const pathname = decodeURIComponent(appPath).replace(/\.data$/, "");
  const publicRead = (req.method === "GET" || req.method === "HEAD") && !/^\/admin(?:\/|$)/i.test(pathname);
  if (publicRead && url.pathname.endsWith(".data")) {
    url.searchParams.delete("_routes");
    req.url = url.pathname + url.search;
  }

  // React Router uses the same route headers for HTML and single-fetch data. Apply the final
  // status here: a route's successful cache policy must never cache its error or action result.
  const writeHead = res.writeHead.bind(res);
  res.writeHead = ((status: number, messageOrHeaders?: string | import("node:http").OutgoingHttpHeaders, headers?: import("node:http").OutgoingHttpHeaders) => {
    const outgoing = typeof messageOrHeaders === "string" ? headers : messageOrHeaders;
    for (const [name, value] of Object.entries(outgoing ?? {})) if (value !== undefined) res.setHeader(name, value);
    const cc = String(res.getHeader("Cache-Control") ?? "");
    if (!publicRead || status !== 200 || res.hasHeader("Set-Cookie") || !cc || /(?:private|no-store)/i.test(cc)) {
      res.removeHeader("Expires");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Accel-Expires", "0");
    } else {
      const now = new Date();
      const nowSeconds = Math.floor(now.getTime() / 1000);
      const sharedSeconds = Number(cc.match(/(?:^|,)\s*s-maxage=(\d+)/i)?.[1] ?? 0);
      const expires = String(res.getHeader("X-Accel-Expires") ?? `@${nowSeconds + sharedSeconds}`);
      // A sibling loader may have delayed this response after the selected loader set its TTL.
      const seconds = /(?:^|,)\s*no-cache(?:,|$)/i.test(cc) || expires === "0" ? 0
        : Math.max(0, Math.min(sharedSeconds, Number(expires.slice(1)) - nowSeconds));
      res.setHeader("Date", now.toUTCString());
      res.setHeader("X-Accel-Expires", seconds > 0 ? expires : "0");
      // Reuse intent-prefetched data in the browser within the same shared-cache deadline (capped).
      // 2026-11-28 现场：这里过去追加 `must-revalidate`，于是 s-maxage 一过，nginx 就必须**阻塞**
      // 等源站重新渲染（实测 /geohot/en/all 移动端 TTFB 16.5s），`proxy_cache_background_update`
      // 和 `stale-while-revalidate` 全被这一条作废。改成 stale-while-revalidate：读者永远先拿到
      // 上一版，刷新在后台做；stale-if-error 再把 5xx 兜成旧内容。
      const directives = cc.split(",").map((value) => value.trim()).filter((value) => !/^(?:max-age|s-maxage|stale-while-revalidate|stale-if-error|must-revalidate)(?:=|$)/i.test(value));
      res.setHeader("Cache-Control", seconds > 0
        ? `${directives.join(", ")}, max-age=${Math.min(seconds, BROWSER_MAX_SECONDS)}, s-maxage=${seconds}, stale-while-revalidate=${Math.max(60, Math.min(600, seconds))}, stale-if-error=86400`
        : "no-cache");
    }
    applySecurityHeaders(res);
    return typeof messageOrHeaders === "string" ? writeHead(status, messageOrHeaders) : writeHead(status);
  }) as typeof res.writeHead;
}


/** Removes duplicate <link rel="modulepreload"> hints (React Router emits entry.client twice). */
function dedupeModulepreloads(html: string): string {
  const seen = new Set<string>();
  return html.replace(/<link\b[^>]*\brel="modulepreload"[^>]*>/g, (tag) => {
    const href = tag.match(/\bhref="([^"]+)"/)?.[1];
    if (!href) return tag;
    if (seen.has(href)) return "";
    seen.add(href);
    return tag;
  });
}

/** Buffer an SSR HTML document, dedupe its modulepreload hints, then hand the whole body to the original writer. */
function installHtmlDedupe(res: import("node:http").ServerResponse) {
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const toBuf = (chunk: unknown, encoding?: unknown): Buffer =>
    Buffer.isBuffer(chunk) ? chunk
      : chunk instanceof Uint8Array ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        : Buffer.from(String(chunk), typeof encoding === "string" ? encoding as BufferEncoding : "utf8");
  res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
    if (chunk !== undefined && chunk !== null && typeof chunk !== "function") chunks.push(toBuf(chunk, encoding));
    const done = typeof encoding === "function" ? encoding : cb;
    if (typeof done === "function") (done as () => void)();
    return true;
  }) as typeof res.write;
  res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
    if (chunk !== undefined && chunk !== null && typeof chunk !== "function") chunks.push(toBuf(chunk, encoding));
    let body = Buffer.concat(chunks).toString("utf8");
    if (/text\/html/i.test(String(res.getHeader("content-type") ?? ""))) body = dedupeModulepreloads(body);
    const buf = Buffer.from(body, "utf8");
    if (res.hasHeader("content-length")) res.setHeader("Content-Length", String(buf.length));
    origWrite(buf);
    const done = typeof encoding === "function" ? encoding : cb;
    return origEnd(typeof done === "function" ? done as () => void : undefined);
  }) as typeof res.end;
}

async function handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
  const raw = req.url ?? "/";
  const qi = raw.indexOf("?");
  const pathname = qi >= 0 ? raw.slice(0, qi) : raw;
  const search = qi >= 0 ? raw.slice(qi) : "";
  // Whether or not the proxy in front stripped the prefix, the path tables, the client build and the api
  // are all written for the root, and React Router is handed the prefixed path its basename matches.
  const appPath = toAppPath(pathname, BASE);
  if (BASE) req.url = toPublicPath(appPath, BASE) + search;

  const decision = resolveRedirect(appPath, search);
  if (decision) {
    for (const [k, v] of Object.entries(decision.headers)) res.setHeader(k, v);
    // The tables are written for the root; the browser needs the prefix back (React Router already adds
    // it to its own redirects, and the api's are rewritten below, so nginx needs no `proxy_redirect`).
    if (decision.location) res.setHeader("Location", toPublicPath(decision.location, BASE));
    res.statusCode = decision.status;
    return res.end(decision.location ? undefined : decision.status === 410 ? "Gone" : "Not found");
  }

  if (isAdminControlPath(appPath)) {
    req.url = appPath + search;
    control.routing(req, res);
    return;
  }
  if (isApiOwned(appPath)) {
    // The visitor's address, decided here: the one the trusted proxy saw, or this connection's own.
    // Which header that is depends on who is in front. nginx appends its own `$remote_addr`, so with a
    // CDN between (Cloudflare → nginx → here) the LAST X-Forwarded-For entry is the CDN's edge address,
    // not the reader's, and every visitor would share one rate-limit bucket. A CDN that overwrites a
    // dedicated header at the edge makes that header the honest answer, so it is configurable; the
    // default stays the last hop, which is right for a plain reverse proxy.
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    const named = TRUST_PROXY ? String(req.headers[(process.env.CLIENT_IP_HEADER ?? "").toLowerCase()] ?? "").trim() : "";
    const client = named || (TRUST_PROXY && forwarded.length ? forwarded[forwarded.length - 1]! : (req.socket.remoteAddress ?? ""));
    const headers = { ...req.headers, "x-forwarded-for": client, "x-real-ip": client };
    // Budget for the upstream: connect phase 20s (write 504 if no headers), body phase uses socket
    // idle timeout (if data stalls after headers, just destroy — headers already went out so we
    // cannot rewrite status). Without any timeout a wedged api process holds the browser request open
    // until the outer proxy (Cloudflare) gives up.
    const CONNECT_TIMEOUT_MS = Number(process.env.API_PROXY_TIMEOUT_MS || 20_000);
    const BODY_IDLE_MS = Number(process.env.API_PROXY_BODY_IDLE_MS || 60_000);
    let headersArrived = false;
    let bodyEnded = false;
    const upstream = httpRequest({ hostname: API.hostname, port: API.port, path: appPath + search, method: req.method, headers }, (up) => {
      headersArrived = true;
      // Switch from connect budget to body idle budget: the same socket now carries the response body.
      upstream.setTimeout(BODY_IDLE_MS);
      // The api knows nothing about the prefix, so its root-relative redirects get it here.
      const outHeaders = { ...up.headers };
      if (BASE && typeof outHeaders.location === "string") outHeaders.location = toPublicPath(outHeaders.location, BASE);
      res.writeHead(up.statusCode ?? 502, outHeaders);
      up.pipe(res);
      up.on("end", () => {
        bodyEnded = true;
        upstream.setTimeout(0);
      });
      up.on("aborted", () => { if (!bodyEnded) upstream.destroy(); });
    });
    upstream.setTimeout(CONNECT_TIMEOUT_MS, () => {
      if (!headersArrived) {
        // Still in connect phase: we can still write a 504 status.
        upstream.destroy(new Error("upstream connect timeout"));
        if (!res.headersSent) {
          applySecurityHeaders(res);
          res.writeHead(504, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end("api timeout");
        }
      } else {
        // Body idle timeout: headers already sent, just tear down the connection.
        upstream.destroy();
        res.destroy();
      }
    });
    upstream.on("error", (err) => {
      if (res.headersSent) { res.destroy(); return; }
      // The reader went away before we answered: do not log a 500, just close.
      if (req.socket.destroyed || (err as NodeJS.ErrnoException).code === "ECONNRESET") { res.destroy(); return; }
      applySecurityHeaders(res);
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("api unavailable");
    });
    // Propagate a client disconnect in any phase: if the browser navigates away before the response
    // fully streams out, destroy the upstream request so we do not keep a loopback connection open.
    // Use res "close" (not req "close"): for GET requests req emits close as soon as headers are parsed.
    // Do NOT gate on headersArrived: a client that closes mid-body must also cancel the upstream pipe.
    res.on("close", () => {
      if (!res.writableEnded) upstream.destroy();
    });
    return req.pipe(upstream);
  }

  if ((req.method === "GET" || req.method === "HEAD") && appPath.includes(".") && (await serveStatic(appPath, res))) return;
  pageCache(req, res, appPath);
  // HTML documents get buffered only long enough to drop duplicate modulepreload hints; JSON single-fetch
  // data, admin pages and API traffic are untouched.
  const htmlDoc = (req.method === "GET" || req.method === "HEAD") && !appPath.startsWith("/admin") && !appPath.endsWith(".data");
  if (htmlDoc) installHtmlDedupe(res);
  return ssr(req, res);
}

process.on("unhandledRejection", (reason) => {
  console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", error: String(reason).slice(0, 500) }));
});

server.keepAliveTimeout = 65_000;
server.listen(PORT, HOST, () => {
  const port = (server.address() as import("node:net").AddressInfo).port;
  // Resolve port 0 too: preview/tests may ask the OS for a free port.
  process.env.ADMIN_CONTROL_BASE_URL ||= `http://127.0.0.1:${port}`;
  console.log(JSON.stringify({ level: "info", msg: "web started", port, pid: process.pid }));
});

const shutdown = () => server.close(() => { void control.close().finally(() => process.exit(0)); });
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
