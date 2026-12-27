import { createReadStream, lstatSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1";
const PUBLIC_DIR = path.resolve(import.meta.dirname, "public");
const PUBLIC_REAL = realpathSync(PUBLIC_DIR);

const ROBOTS_TXT = "User-agent: *\nDisallow: /\n";
const HEALTH_BODY = "ok\n";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function setCommonHeaders(res) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
}

function sendPlain(req, res, status, body, extraHeaders = {}) {
  setCommonHeaders(res);
  const buf = Buffer.from(body, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": buf.byteLength,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(buf);
}

/**
 * Parse a single HTTP byte-range header per RFC 9110.
 * Returns null if no Range header, "invalid" if malformed/unsatisfiable, or { start, end }.
 */
function parseRange(headerValue, size) {
  if (!headerValue) return null;
  if (!headerValue.startsWith("bytes=")) return "invalid";
  const spec = headerValue.slice("bytes=".length).trim();
  if (!spec || spec.includes(",")) return "invalid";
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";
  if (size === 0) return "invalid";

  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return "invalid";
  if (rawEnd === "") {
    return { start, end: size - 1 };
  }
  const end = Number(rawEnd);
  if (!Number.isSafeInteger(end) || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Validate request pathname and resolve to a safe, non-symlink regular file under PUBLIC_REAL.
 */
function resolveSafeFile(rawPathname) {
  if (rawPathname.includes("\0") || rawPathname.includes("\\")) {
    return { error: 400 };
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return { error: 400 };
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    return { error: 400 };
  }
  if (!decoded.startsWith("/")) {
    return { error: 400 };
  }

  const normalizedPath = decoded === "/" ? "/index.html" : decoded;
  const segments = normalizedPath.split("/").slice(1);
  if (segments.some((seg) => seg === "" || seg === "." || seg === ".." || seg.startsWith("."))) {
    return { error: normalizedPath.includes("..") ? 400 : 404 };
  }

  const candidate = path.join(PUBLIC_REAL, ...segments);
  const rel = path.relative(PUBLIC_REAL, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { error: 400 };
  }

  let lstat;
  try {
    lstat = lstatSync(candidate);
  } catch {
    return { error: 404 };
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    return { error: 404 };
  }

  let realFile;
  try {
    realFile = realpathSync(candidate);
  } catch {
    return { error: 404 };
  }
  const realRel = path.relative(PUBLIC_REAL, realFile);
  if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
    return { error: 404 };
  }

  return { filePath: realFile, size: lstat.size };
}

const server = createServer((req, res) => {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendPlain(req, res, 405, "Method Not Allowed\n", { Allow: "GET, HEAD" });
      return;
    }

    const rawUrl = req.url ?? "/";
    const qi = rawUrl.indexOf("?");
    const rawPathname = qi >= 0 ? rawUrl.slice(0, qi) : rawUrl;

    if (rawPathname === "/healthz") {
      sendPlain(req, res, 200, HEALTH_BODY);
      return;
    }

    if (rawPathname === "/robots.txt") {
      sendPlain(req, res, 200, ROBOTS_TXT, { "Cache-Control": "no-cache" });
      return;
    }

    const resolved = resolveSafeFile(rawPathname);
    if ("error" in resolved) {
      const status = resolved.error;
      sendPlain(req, res, status, status === 400 ? "Bad Request\n" : "Not Found\n");
      return;
    }

    const { filePath, size } = resolved;
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    const cacheControl = ext === ".html" ? "no-cache" : "public, max-age=86400";

    const rangeResult = parseRange(req.headers.range, size);
    if (rangeResult === "invalid") {
      setCommonHeaders(res);
      res.writeHead(416, {
        "Content-Range": `bytes */${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    setCommonHeaders(res);
    if (rangeResult) {
      const { start, end } = rangeResult;
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheControl,
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = createReadStream(filePath, { start, end });
      res.on("close", () => stream.destroy());
      stream.on("error", () => res.destroy());
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": size,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    res.on("close", () => stream.destroy());
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  } catch {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendPlain(req, res, 500, "Internal Server Error\n");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`http://localhost:${PORT}`);
});

const shutdown = () => server.close(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
