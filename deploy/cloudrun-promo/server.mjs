import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1";

const UPSTREAM_HOST = "xxc2007.me";
const UPSTREAM_PORT = 443;
const CONNECT_TIMEOUT_MS = 15_000;
const BODY_IDLE_MS = 30_000;

const ALLOWED_PROMO_FILES = new Map([
  ["index.html", { type: "text/html; charset=utf-8", cache: "no-cache" }],
  ["poster.jpg", { type: "image/jpeg", cache: "public, max-age=86400" }],
  ["geohot-promo.mp4", { type: "video/mp4", cache: "public, max-age=86400" }],
  ["geohot-promo-en.mp4", { type: "video/mp4", cache: "public, max-age=86400" }],
  ["geohot-promo-nobgm.mp4", { type: "video/mp4", cache: "public, max-age=86400" }],
]);

// Startup-built allowlist maps so request handling never calls fs/path APIs with user input.
const PROMO_MAP = new Map();
const realPublic = fs.existsSync(PUBLIC_DIR) ? fs.realpathSync(PUBLIC_DIR) : null;
if (realPublic) {
  for (const [name, meta] of ALLOWED_PROMO_FILES.entries()) {
    const candidate = path.join(realPublic, name);
    let lst;
    try {
      lst = fs.lstatSync(candidate);
    } catch {
      continue;
    }
    if (!lst.isFile() || lst.isSymbolicLink()) continue;
    const real = fs.realpathSync(candidate);
    if (!real.startsWith(realPublic + path.sep)) continue;
    const entry = { file: real, size: lst.size, type: meta.type, cache: meta.cache };
    PROMO_MAP.set(`/promo/${name}`, entry);
    PROMO_MAP.set(`/geohot/promo/${name}`, entry);
    if (name === "index.html") {
      PROMO_MAP.set("/promo/", entry);
      PROMO_MAP.set("/geohot/promo/", entry);
    }
  }
}

const SHORT_REDIRECTS = new Map([
  ["/", "/geohot/"],
  ["/geohot", "/geohot/"],
  ["/promo", "/promo/"],
  ["/geohot/promo", "/geohot/promo/"],
  ["/all", "/geohot/all"],
  ["/daily", "/geohot/daily"],
  ["/stories", "/geohot/stories"],
  ["/topics", "/geohot/topics"],
  ["/changelog", "/geohot/changelog"],
  ["/about", "/geohot/about"],
  ["/agent", "/geohot/agent"],
  ["/en", "/geohot/en"],
  ["/en/", "/geohot/en"],
]);

const BLOCKED_PREFIXES = [
  "/geohot/admin",
  "/geohot/api/admin",
  "/geohot/api/auth",
  "/geohot/api/internal",
  "/geohot/api/feedback",
  "/geohot/api/server",
  "/geohot/api/mcp",
  "/geohot/mcp",
];

const FORWARD_REQ_HEADERS = [
  "accept",
  "accept-language",
  "accept-encoding",
  "range",
  "if-range",
  "if-none-match",
  "if-modified-since",
  "user-agent",
];

const PASS_RES_HEADERS = [
  "content-type",
  "content-length",
  "content-encoding",
  "content-range",
  "accept-ranges",
  "cache-control",
  "etag",
  "last-modified",
  "vary",
  "content-security-policy",
  "permissions-policy",
  "x-frame-options",
  "x-geohot-public-cache",
  "retry-after",
];

function baseHeaders() {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Robots-Tag": "noindex, nofollow",
  };
}

function sendText(req, res, status, text, extra = {}) {
  const body = Buffer.from(text, "utf8");
  res.writeHead(status, {
    ...baseHeaders(),
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...extra,
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

function sendPromoFile(req, res, entry) {
  const size = entry.size;
  const headers = {
    ...baseHeaders(),
    "Content-Type": entry.type,
    "Accept-Ranges": "bytes",
    "Cache-Control": entry.cache,
  };

  const range = req.headers.range;
  if (typeof range === "string" && range.startsWith("bytes=")) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
      res.end();
      return;
    }
    let start = match[1] === "" ? null : Number(match[1]);
    let end = match[2] === "" ? null : Number(match[2]);
    if (start === null && end !== null) {
      if (end <= 0) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
        res.end();
        return;
      }
      start = Math.max(0, size - end);
      end = size - 1;
    } else {
      start = start ?? 0;
      end = end === null ? size - 1 : Math.min(end, size - 1);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size) {
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...headers,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": end - start + 1,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(entry.file, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    ...headers,
    "Content-Length": size,
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(entry.file).pipe(res);
}

function isBlockedPath(pathname) {
  const lower = pathname.toLowerCase();
  for (const prefix of BLOCKED_PREFIXES) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

function sanitizeLocation(raw) {
  if (typeof raw !== "string") return null;
  if (raw.includes("\r") || raw.includes("\n") || raw.includes("\\")) return null;
  if (raw.startsWith("/geohot") && !raw.startsWith("//")) return raw;
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && u.hostname === UPSTREAM_HOST && (u.pathname === "/geohot" || u.pathname.startsWith("/geohot/"))) {
      return `${u.pathname}${u.search}${u.hash}`;
    }
  } catch {
    return null;
  }
  return null;
}

function proxyReadOnly(req, res, upstreamPath) {
  const outReqHeaders = { host: UPSTREAM_HOST };
  for (const key of FORWARD_REQ_HEADERS) {
    const val = req.headers[key];
    if (typeof val === "string" && val.length > 0 && val.length < 4096) {
      outReqHeaders[key] = val;
    }
  }
  if (!outReqHeaders["user-agent"]) {
    outReqHeaders["user-agent"] = "GeoHot-CloudRun-Mirror/1.0";
  }

  let headersArrived = false;
  let bodyEnded = false;

  const upstream = https.request(
    {
      hostname: UPSTREAM_HOST,
      port: UPSTREAM_PORT,
      path: upstreamPath,
      method: req.method,
      headers: outReqHeaders,
    },
    (up) => {
      headersArrived = true;
      upstream.setTimeout(BODY_IDLE_MS);
      const status = up.statusCode ?? 502;
      const outHeaders = {};
      for (const key of PASS_RES_HEADERS) {
        const val = up.headers[key];
        if (val !== undefined) outHeaders[key] = val;
      }
      if (up.headers.location) {
        const safeLoc = sanitizeLocation(up.headers.location);
        if (safeLoc) outHeaders.location = safeLoc;
      }
      // Always enforce noindex and security headers on the Cloud Run mirror.
      Object.assign(outHeaders, baseHeaders());
      res.writeHead(status, outHeaders);
      if (req.method === "HEAD") {
        up.resume();
        res.end();
        return;
      }
      up.pipe(res);
      up.on("end", () => {
        bodyEnded = true;
        upstream.setTimeout(0);
      });
      up.on("aborted", () => {
        if (!bodyEnded) upstream.destroy();
      });
    },
  );

  upstream.setTimeout(CONNECT_TIMEOUT_MS, () => {
    if (!headersArrived) {
      upstream.destroy(new Error("upstream connect timeout"));
      if (!res.headersSent) sendText(req, res, 504, "Upstream timeout\n");
    } else {
      upstream.destroy();
      res.destroy();
    }
  });

  upstream.on("error", () => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (req.socket.destroyed) {
      res.destroy();
      return;
    }
    sendText(req, res, 502, "Upstream unavailable\n");
  });

  res.on("close", () => {
    if (!res.writableEnded) upstream.destroy();
  });

  upstream.end();
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(req, res, 405, "Method Not Allowed\n", { Allow: "GET, HEAD" });
    return;
  }

  const rawUrl = req.url || "/";
  if (rawUrl.includes("\0") || rawUrl.includes("\\") || rawUrl.includes("%00") || /%5c/i.test(rawUrl)) {
    sendText(req, res, 400, "Bad Request\n");
    return;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl, "http://localhost");
  } catch {
    sendText(req, res, 400, "Bad Request\n");
    return;
  }

  const pathname = parsed.pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(req, res, 400, "Bad Request\n");
    return;
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.split("/").includes("..")) {
    sendText(req, res, 400, "Bad Request\n");
    return;
  }

  if (pathname === "/healthz" || pathname === "/_health" || pathname === "/geohot/_health") {
    sendText(req, res, 200, "ok\n");
    return;
  }

  if (pathname === "/robots.txt" || pathname === "/geohot/robots.txt") {
    sendText(req, res, 200, "User-agent: *\nDisallow: /\n");
    return;
  }

  const redirectTarget = SHORT_REDIRECTS.get(pathname);
  if (redirectTarget && redirectTarget.startsWith("/")) {
    res.writeHead(302, {
      ...baseHeaders(),
      Location: redirectTarget,
      "Cache-Control": "no-store",
      "Content-Length": 0,
    });
    res.end();
    return;
  }

  const promoEntry = PROMO_MAP.get(pathname);
  if (promoEntry) {
    sendPromoFile(req, res, promoEntry);
    return;
  }

  if (isBlockedPath(decoded)) {
    sendText(req, res, 404, "Not Found\n");
    return;
  }

  if (pathname.startsWith("/geohot/")) {
    const upstreamPath = `${pathname}${parsed.search}`;
    proxyReadOnly(req, res, upstreamPath);
    return;
  }

  sendText(req, res, 404, "Not Found\n");
});

server.listen(PORT, HOST, () => {
  console.log(`GeoHot Cloud Run mirror listening at http://localhost:${PORT}`);
});

const shutdown = () => server.close(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
