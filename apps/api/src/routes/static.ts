// Discovery and static files: sitemap, llms.txt, robots, security.txt, the web manifest, the OpenAPI
// document, icons, the IndexNow key, leaderboard logos and the about page's contact codes.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SITE } from "@aihot/industry/site";
import { FEATURES } from "@aihot/industry/features";
import { CATEGORY_KEYS } from "@aihot/contracts/taxonomy";
import { deployBase } from "@aihot/contracts/http-policy";
import { REPO_ROOT, config } from "@aihot/backend/config";
import { applyPublicHeaders, etagMatches, sendTextWithEtag } from "../http/respond.ts";
import { enSitemapXml, sitemapShardXml, sitemapXml } from "@aihot/backend/publication/sitemap";
import { cachedLlmsAvailability, llmsTxt, llmsTxtEn } from "@aihot/backend/publication/llms";

const REF = path.join(REPO_ROOT, "reference");
const ASSETS = path.join(REPO_ROOT, "assets");
const BRAND = path.join(REPO_ROOT, "industry/brand");

const TYPES: Record<string, string> = {
  ".json": "application/json; charset=UTF-8",
  ".txt": "text/plain; charset=UTF-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const fileCache = new Map<string, { body: Buffer; etag: string; mtime: number }>();

async function loadFile(file: string) {
  const s = await stat(file);
  const cached = fileCache.get(file);
  if (cached && cached.mtime === s.mtimeMs) return cached;
  const body = await readFile(file);
  const entry = { body, etag: `W/"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`, mtime: s.mtimeMs };
  fileCache.set(file, entry);
  return entry;
}

async function sendFile(req: FastifyRequest, reply: FastifyReply, file: string, opts: { type?: string; cacheControl: string }) {
  let entry;
  try {
    entry = await loadFile(file);
  } catch {
    return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
  }
  reply.header("Content-Type", opts.type ?? TYPES[path.extname(file)] ?? "application/octet-stream");
  reply.header("Cache-Control", opts.cacheControl);
  reply.header("ETag", entry.etag);
  if (etagMatches(req.headers["if-none-match"], entry.etag)) return reply.code(304).send();
  return reply.send(entry.body);
}

function robotsTxt(): string {
  // 站点级 robots.txt（/geohot/robots.txt）。爬虫真正读取的是域名根 robots.txt；本文件与
  // deploy/geohot/robots.root.proposed.txt 保持同一套区分口径，供根文件同步与审计。
  // 口径对齐 AIHOT：搜索 / AI 检索 / AI 训练分开处理，公开内容与只读接口开放，后台与写入口不抓；
  // 商业 SEO 工具不提供读者价值，整站拒绝。
  const prefix = new URL(config.siteUrl).pathname.replace(/\/+$/, "");
  const at = (path: string) => `${prefix}${path}`;
  const reader = [
    `Allow: ${at("/api/v1/")}`,
    `Allow: ${at("/api/mcp")}`,
    `Disallow: ${at("/api/")}`,
    `Disallow: ${at("/admin/")}`,
    `Disallow: ${at("/starred")}`,
    `Disallow: ${at("/feedback")}`,
  ];
  const seoBots = ["SemrushBot", "AhrefsBot", "MJ12bot", "DotBot", "BLEXBot", "DataForSeoBot", "MegaIndex", "serpstatbot", "MauiBot", "ZoominfoBot", "Mail.RU_Bot", "SeekportBot"];
  return [
    "# GEOHOT robots.txt — 地理热点（xxc2007.me/geohot/）",
    "# 爬虫只读取域名根 /robots.txt；本文件与根文件应保持同一套口径。",
    `Sitemap: ${config.siteUrl}/sitemap.xml`,
    "",
    "# AI 检索 / 回答型爬虫：可读公开页面、公开 API v1 与 MCP；不进入后台与个人页",
    ...["OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Perplexity-User"].map((b) => `User-agent: ${b}`),
    ...reader,
    "",
    "# AI 训练类爬虫：公开内容可读；只开放只读公开接口，不开放其余 /api/ 与后台",
    ...["GPTBot", "ClaudeBot", "anthropic-ai", "CCBot", "Amazonbot", "meta-externalagent", "Bytespider", "KimiBot"].map((b) => `User-agent: ${b}`),
    ...reader,
    "",
    "# 搜索引擎：Google / 必应 / 百度 / 神马 / 360",
    ...["Googlebot", "Bingbot", "Baiduspider", "YisouSpider", "360Spider"].map((b) => `User-agent: ${b}`),
    ...reader,
    "",
    "# 默认爬虫",
    "User-agent: *",
    ...reader,
    "",
    "# 商业 SEO 爬虫：不提供公开内容",
    ...seoBots.map((b) => `User-agent: ${b}`),
    "Disallow: /",
    "",
  ].join("\n");
}

function manifest() {
  // Where a installed manifest sends the browser: this deployment's own root, which for a site served
  // under a prefix is that prefix. At the domain root the prefix is empty and these stay "/".
  const base = deployBase(config.siteUrl);
  return {
    name: `${SITE.name} — ${SITE.tagline}`,
    short_name: SITE.name,
    description: SITE.description,
    lang: SITE.locale,
    start_url: `${base}/`,
    scope: `${base}/`,
    display: "standalone",
    // The install/splash colours are the page's own light background (`app.css`'s `:root { --bg }`, which
    // `root.tsx`'s light `<meta name="theme-color">` repeats), not its ink. `#202a30` is `--ink`
    // (app.css:106): a near-black splash for a warm-white paper site, and the comment here claimed the
    // manifest named the light background. The dark value belongs only in the dark-theme `<meta>`.
    background_color: "#faf9f6",
    theme_color: "#faf9f6",
    icons: [
      { src: `${base}/icon-192.png`, sizes: "192x192", type: "image/png" },
      { src: `${base}/icon.png`, sizes: "512x512", type: "image/png" },
    ],
  };
}


/** Agent Markdown endpoints. Added to the served OpenAPI document so the contract stays in step with routes/agent.ts. */
function agentOpenApiPaths() {
  const md = { "200": { description: "Markdown answer for agents (untrusted-source fence + how-to-answer hints at the end).", content: { "text/markdown": { schema: { type: "string" } } } }, "400": { description: "Invalid query parameter (Problem JSON)." }, "404": { description: "No such report or story." } };
  const q = (name: string, description: string) => ({ name, in: "query", required: false, schema: { type: "string" }, description });
  const limit = (max: number, def: number) => ({ name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: max, default: def } });
  const categories = [...CATEGORY_KEYS];
  const lang = q("lang", "Answer language: zh (default) or en. en is available on the guide, latest and search; hot, story and report answers remain Chinese.");
  const itemQuery = [q("window", "24h (default) or 7d"), { name: "category", in: "query", required: false, schema: { type: "string", enum: categories } }, limit(30, 10), lang];
  return {
    "/api/v1/agent": { get: { summary: "Agent guide (Markdown)", description: "Which /api/v1/agent address answers which question. Supports lang=zh|en.", parameters: [lang], responses: md } },
    "/api/v1/agent/latest": { get: { summary: "Latest items as Markdown", parameters: [...itemQuery, q("mode", "selected (default) or all")], responses: md } },
    "/api/v1/agent/search": { get: { summary: "Search items as Markdown", parameters: [q("q", "Keywords, 2–200 characters"), ...itemQuery], responses: md } },
    "/api/v1/agent/hot": { get: { summary: "Trending stories as Markdown", parameters: [limit(10, 10), lang], responses: md } },
    "/api/v1/agent/stories/{publicId}": { get: { summary: "Story timeline as Markdown", parameters: [{ name: "publicId", in: "path", required: true, schema: { type: "string" } }, { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } }, lang], responses: md } },
    "/api/v1/agent/daily": { get: { summary: "Latest daily report as Markdown", parameters: [lang], responses: md } },
    "/api/v1/agent/daily/{date}": { get: { summary: "Daily report by date as Markdown", parameters: [{ name: "date", in: "path", required: true, schema: { type: "string" }, description: "YYYY-MM-DD" }, lang], responses: md } },
    "/api/v1/agent/weekly": { get: { summary: "Latest weekly report as Markdown", parameters: [lang], responses: md } },
    "/api/v1/agent/weekly/{week}": { get: { summary: "Weekly report by ISO week as Markdown", parameters: [{ name: "week", in: "path", required: true, schema: { type: "string" }, description: "YYYY-Www, e.g. 2026-W39" }, lang], responses: md } },
    "/api/v1/agent/monthly": { get: { summary: "Latest monthly report as Markdown", parameters: [lang], responses: md } },
    "/api/v1/agent/monthly/{month}": { get: { summary: "Monthly report by month as Markdown", parameters: [{ name: "month", in: "path", required: true, schema: { type: "string" }, description: "YYYY-MM, e.g. 2026-09" }, lang], responses: md } },
  };
}

/** The OpenAPI document with this deployment's name, address and categories. */
let openApi: string | null = null;
async function openApiJson(): Promise<string> {
  if (openApi) return openApi;
  const raw = (await readFile(path.join(REF, "public-v1.openapi.json"), "utf8"))
    .replaceAll("{{siteName}}", SITE.name)
    .replaceAll("{{siteUrl}}", config.siteUrl)
    .replaceAll("{{categoryList}}", CATEGORY_KEYS.join(", "));
  const doc = JSON.parse(raw) as { paths: Record<string, unknown>; components?: { parameters?: Record<string, { schema?: { enum?: string[] } }> } };
  // Categories follow the industry pack.
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    for (const key of ["enum", "examples"]) if (Array.isArray(o[key]) && (o[key] as unknown[]).includes("{{categories}}")) o[key] = [...CATEGORY_KEYS];
    for (const v of Object.values(o)) walk(v);
  };
  walk(doc);
  // 本站自己加的那一个查询参数：回填之后日报约 300 期、一页最多给 180 条，没有 `before` 就翻不到早期。
  // 补在这里而不是改 `reference/public-v1.openapi.json`——那份是上游随附的文档，改了它下次同步会打架；
  // 但服务出去的文档必须说得出这个参数，否则契约与代码各说一套，agent 照着契约就永远只用最新那一页。
  for (const [p, fmt] of [["/api/v1/dailies", "YYYY-MM-DD"], ["/api/v1/weeklies", "YYYY-Www"], ["/api/v1/monthlies", "YYYY-MM"]] as const) {
    const get = (doc.paths[p] as { get?: { parameters?: Record<string, unknown>[] } } | undefined)?.get;
    if (!Array.isArray(get?.parameters) || get!.parameters!.some((x) => x?.name === "before")) continue;
    get!.parameters!.push({
      name: "before", in: "query", required: false, schema: { type: "string" },
      description: `Exclusive cursor — return only issues older than this period key, formatted ${fmt}.`,
    });
  }
  if (!FEATURES.codexResetMonitor) {
    for (const p of Object.keys(doc.paths)) if (p.startsWith("/api/v1/codex-resets")) delete doc.paths[p];
    // Deleting the paths alone left the response schema behind: the document advertised a shape for an
    // endpoint that does not exist, which a code generator happily emits a client for.
    const referenced = new Set<string>();
    (function collect(n: unknown): void {
      if (Array.isArray(n)) return n.forEach(collect);
      if (n && typeof n === "object") for (const [k, v] of Object.entries(n)) {
        if (k === "$ref" && typeof v === "string") referenced.add(v.split("/").pop()!);
        else collect(v);
      }
    })(doc);
    const schemas = (doc.components as Record<string, unknown> | undefined)?.schemas as Record<string, unknown> | undefined;
    // To a fixed point: dropping CodexResetsResponse orphaned the shapes only it referenced, so a single
    // pass left two more unreferenced schemas behind.
    if (schemas) {
      for (let removed = 0; ; ) {
        referenced.clear();
        (function collect(n: unknown): void {
          if (Array.isArray(n)) return n.forEach(collect);
          if (n && typeof n === "object") for (const [k, v] of Object.entries(n)) {
            if (k === "$ref" && typeof v === "string") referenced.add(v.split("/").pop()!);
            else collect(v);
          }
        })(doc);
        removed = 0;
        for (const name of Object.keys(schemas)) if (!referenced.has(name)) { delete schemas[name]; removed += 1; }
        if (!removed) break;
      }
    }
  }
  // Agent Markdown routes (apps/api/src/routes/agent.ts): injected here, so the served contract lists them.
  Object.assign(doc.paths, agentOpenApiPaths());
  openApi = JSON.stringify(doc, null, 2);
  return openApi;
}

export function registerStatic(app: FastifyInstance) {
  const sitemapHeaders = { cacheControl: "public, max-age=300, s-maxage=600, stale-while-revalidate=86400", contentType: "application/xml" };
  const sitemapFailed = (req: FastifyRequest, reply: FastifyReply, error: unknown) => {
    req.log.error({ err: error }, "sitemap unavailable");
    return reply.code(503).header("Retry-After", "300").header("Cache-Control", "no-store").send("Sitemap temporarily unavailable");
  };

  app.get("/sitemap.xml", async (req, reply) => {
    try {
      return sendTextWithEtag(req, reply, await sitemapXml(), { etagPrefix: "sitemap", ...sitemapHeaders });
    } catch (error) {
      return sitemapFailed(req, reply, error);
    }
  });

  // Sitemap shards: /sitemaps/<name>.xml (pages, topics, stories, reports, items-YYYY-MM, en-*.xml, news).
  app.get("/sitemaps/:file", async (req, reply) => {
    const file = (req.params as { file: string }).file;
    if (!file.endsWith(".xml")) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    try {
      const xml = await sitemapShardXml(file.slice(0, -4));
      if (!xml) return reply.code(404).header("Cache-Control", "public, max-age=60").type("text/plain; charset=utf-8").send("Not found");
      return sendTextWithEtag(req, reply, xml, { etagPrefix: `sitemap-${file.slice(0, -4)}`, ...sitemapHeaders });
    } catch (error) {
      return sitemapFailed(req, reply, error);
    }
  });

  app.get("/en/sitemap.xml", async (req, reply) => {
    try {
      return sendTextWithEtag(req, reply, await enSitemapXml(), { etagPrefix: "sitemap-en", ...sitemapHeaders });
    } catch (error) {
      return sitemapFailed(req, reply, error);
    }
  });

  app.get("/llms.txt", async (req, reply) => {
    const text = llmsTxt(await cachedLlmsAvailability());
    applyPublicHeaders(reply, { cors: false });
    return sendTextWithEtag(req, reply, text, { etagPrefix: "llms", cacheControl: "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400", contentType: "text/plain; charset=utf-8" });
  });

  // English discovery file: only what genuinely exists in English (see the coverage note inside).
  app.get("/en/llms.txt", async (req, reply) => {
    const availability = await cachedLlmsAvailability();
    const text = llmsTxtEn({ hasDailies: availability.hasDailies });
    applyPublicHeaders(reply, { cors: false });
    return sendTextWithEtag(req, reply, text, { etagPrefix: "llms-en", cacheControl: "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400", contentType: "text/plain; charset=utf-8" });
  });

  app.get("/robots.txt", (req, reply) => sendTextWithEtag(req, reply, robotsTxt(), { etagPrefix: "robots", cacheControl: "public, max-age=3600", contentType: "text/plain; charset=utf-8" }));

  app.get("/.well-known/security.txt", (req, reply) => {
    if (!SITE.contactEmail) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    const expires = new Date(Date.now() + 180 * 86400_000).toISOString();
    const text = `Contact: mailto:${SITE.contactEmail}\nExpires: ${expires}\nPreferred-Languages: zh, en\nCanonical: ${config.siteUrl}/.well-known/security.txt\n`;
    return sendTextWithEtag(req, reply, text, { etagPrefix: "security", cacheControl: "public, max-age=86400", contentType: "text/plain; charset=utf-8" });
  });

  app.get("/manifest.webmanifest", (req, reply) =>
    sendTextWithEtag(req, reply, JSON.stringify(manifest()), { etagPrefix: "manifest", cacheControl: "public, max-age=86400", contentType: "application/manifest+json" }));

  app.get("/openapi-v1.json", async (req, reply) => {
    applyPublicHeaders(reply);
    return sendTextWithEtag(req, reply, await openApiJson(), { etagPrefix: "openapi", cacheControl: "public, max-age=300, stale-while-revalidate=3600", contentType: "application/json; charset=utf-8" });
  });

  // IndexNow proves the key by a file at the site root named after it (INDEXNOW_KEY).
  if (config.indexNowKey) {
    app.get(`/${config.indexNowKey}.txt`, (req, reply) => sendTextWithEtag(req, reply, config.indexNowKey!, { etagPrefix: "indexnow", cacheControl: "public, max-age=3600", contentType: "text/plain; charset=utf-8" }));
  }

  // Icons from the industry pack (industry/brand/).
  for (const icon of ["favicon.ico", "icon.png", "icon-192.png", "apple-icon.png", "logo.svg"]) {
    app.get(`/${icon}`, (req, reply) => sendFile(req, reply, path.join(BRAND, icon), { cacheControl: "public, max-age=86400, stale-while-revalidate=604800" }));
  }

  if (FEATURES.leaderboard) {
    for (const dir of ["model-providers", "leaderboard-sources"]) {
      app.get(`/${dir}/:file`, (req, reply) => {
        const file = (req.params as { file: string }).file;
        if (!/^[a-z0-9-]+\.(svg|png)$/.test(file)) return reply.code(404).send();
        return sendFile(req, reply, path.join(ASSETS, dir, file), { cacheControl: "public, max-age=604800" });
      });
    }
  }

  // Contact codes on the about page: uploaded in the admin (content-hashed names), or shipped in the pack.
  app.get("/contact/:file", async (req, reply) => {
    const file = (req.params as { file: string }).file;
    if (!/^[\w.-]+\.(png|jpg|jpeg|webp)$/.test(file)) return reply.code(404).send();
    const hashed = /-[0-9a-f]{8}\./.test(file);
    const cacheControl = hashed ? "public, max-age=31536000, immutable" : "public, max-age=3600";
    const uploaded = path.join(config.dataDir, "uploads", file);
    const target = (await stat(uploaded).then(() => true, () => false)) ? uploaded : path.join(BRAND, "contact", file);
    return sendFile(req, reply, target, { cacheControl });
  });
}
