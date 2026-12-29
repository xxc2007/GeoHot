// /api/v1/agent: Markdown answers for AI agents, served from the same publication layer as the JSON API
// and MCP tools. Text-only agents read these addresses; errors are the usual v1 Problem JSON.
// Ported from AIHOT 2.0 (`apps/api/src/routes/agent.ts`, MIT) and adapted: GEOHOT has no AI-only reset
// modules, and English copy is supported where the reading layer has it (guide, latest, search).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SiteLang } from "@aihot/contracts/site";
import { isValidDate, isoWeekRange } from "@aihot/contracts/time";
import { PUBLIC_API_CATEGORY_KEYS, type PublicApiCategoryKey } from "@aihot/contracts/taxonomy";
import { isSiteLang } from "@aihot/backend/publication/english-policy";
import { AGENT_ITEM_LIMIT, agentGuide, dailyAnswer, hotAnswer, latestAnswer, periodAnswer, searchAnswer, searchItems, storyAnswer } from "@aihot/backend/publication/agent";
import { v1Items } from "@aihot/backend/publication/v1";
import { resolveStory, v1HotTopics, v1Story } from "@aihot/backend/publication/stories";
import { v1Report, v1ReportEn } from "@aihot/backend/publication/reports";
import { QueryError, sendProblem, sendTextWithEtag, strictQuery } from "../http/respond.ts";
import { enumParam, intParam, publicHandler } from "./v1.ts";

/** Cache-Control for each built-in /api/v1/agent operation, aligned with its JSON twin. */
export const AGENT_OPERATIONS = {
  guide: { path: "/api/v1/agent", queryKeys: ["lang"], cacheControl: "public, max-age=300, must-revalidate" },
  latest: { path: "/api/v1/agent/latest", queryKeys: ["window", "mode", "category", "limit", "lang"], cacheControl: "public, max-age=60, s-maxage=60, stale-while-revalidate=300" },
  search: { path: "/api/v1/agent/search", queryKeys: ["q", "window", "category", "limit", "lang"], cacheControl: "public, max-age=60, s-maxage=60, stale-while-revalidate=300" },
  hot: { path: "/api/v1/agent/hot", queryKeys: ["limit", "lang"], cacheControl: "public, max-age=60, s-maxage=120, stale-while-revalidate=300" },
  storyByPublicId: { path: "/api/v1/agent/stories/{publicId}", queryKeys: ["limit", "lang"], cacheControl: "public, max-age=60, s-maxage=300, stale-while-revalidate=600" },
  latestDaily: { path: "/api/v1/agent/daily", queryKeys: ["lang"], cacheControl: "public, max-age=300, s-maxage=600, stale-while-revalidate=1800" },
  dailyByDate: { path: "/api/v1/agent/daily/{date}", queryKeys: ["lang"], cacheControl: "public, max-age=300, s-maxage=600, stale-while-revalidate=1800" },
  latestWeekly: { path: "/api/v1/agent/weekly", queryKeys: ["lang"], cacheControl: "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600" },
  weeklyByWeek: { path: "/api/v1/agent/weekly/{week}", queryKeys: ["lang"], cacheControl: "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600" },
  latestMonthly: { path: "/api/v1/agent/monthly", queryKeys: ["lang"], cacheControl: "public, max-age=300, s-maxage=3600, stale-while-revalidate=7200" },
  monthlyByMonth: { path: "/api/v1/agent/monthly/{month}", queryKeys: ["lang"], cacheControl: "public, max-age=300, s-maxage=3600, stale-while-revalidate=7200" },
} as const;

const CONTENT_TYPE = "text/markdown; charset=utf-8";

function markdown(req: FastifyRequest, reply: FastifyReply, text: string, etagPrefix: string, cacheControl: string) {
  return sendTextWithEtag(req, reply, text, { etagPrefix, cacheControl, contentType: CONTENT_TYPE });
}

/** `lang=zh|en`; an unknown value is a 400 naming the two accepted values. */
function readLang(q: Record<string, string>): SiteLang {
  const raw = q.lang ?? "zh";
  if (!isSiteLang(raw)) throw new QueryError("lang must be 'zh' or 'en'.");
  return raw;
}

function listParams(q: Record<string, string>) {
  return {
    window: enumParam(q.window, "window", ["24h", "7d"] as const, "24h"),
    category: q.category === undefined ? null : enumParam<PublicApiCategoryKey>(q.category, "category", PUBLIC_API_CATEGORY_KEYS, PUBLIC_API_CATEGORY_KEYS[0]),
    limit: intParam(q.limit, "limit", 1, AGENT_ITEM_LIMIT.max, AGENT_ITEM_LIMIT.default),
  };
}

export function registerAgent(app: FastifyInstance) {
  app.get("/api/v1/agent", publicHandler(async (req, reply) => {
    const q = strictQuery(req, [...AGENT_OPERATIONS.guide.queryKeys]);
    const lang = readLang(q);
    return markdown(req, reply, agentGuide(lang), "agent-guide", AGENT_OPERATIONS.guide.cacheControl);
  }));

  app.get("/api/v1/agent/latest", publicHandler(async (req, reply) => {
    const q = strictQuery(req, [...AGENT_OPERATIONS.latest.queryKeys]);
    const lang = readLang(q);
    const p = { ...listParams(q), mode: enumParam(q.mode, "mode", ["selected", "all"] as const, "selected") };
    const res = await v1Items({ ...p, by: "timeline", q: null, cursor: null, lang });
    return markdown(req, reply, latestAnswer(res, p, lang), "agent-latest", AGENT_OPERATIONS.latest.cacheControl);
  }));

  app.get("/api/v1/agent/search", publicHandler(async (req, reply) => {
    const q = strictQuery(req, [...AGENT_OPERATIONS.search.queryKeys]);
    const lang = readLang(q);
    const text = (q.q ?? "").trim();
    if ([...text].length < 2 || [...text].length > 200) throw new QueryError("q must contain 2 to 200 characters.");
    const p = { ...listParams(q), window: enumParam(q.window, "window", ["24h", "7d"] as const, "7d") };
    const found = await searchItems(text, p.window, p.category, p.limit, lang);
    return markdown(req, reply, searchAnswer(found, { q: text, window: p.window, category: p.category }, lang), "agent-search", AGENT_OPERATIONS.search.cacheControl);
  }));

  app.get("/api/v1/agent/hot", publicHandler(async (req, reply) => {
    const q = strictQuery(req, [...AGENT_OPERATIONS.hot.queryKeys]);
    const lang = readLang(q);
    const limit = intParam(q.limit, "limit", 1, 10, 10);
    const hot = await v1HotTopics(lang);
    return markdown(req, reply, hotAnswer(hot, limit, "http", lang), "agent-hot", AGENT_OPERATIONS.hot.cacheControl);
  }));

  app.get("/api/v1/agent/stories/:publicId", publicHandler(async (req, reply) => {
    const q = strictQuery(req, [...AGENT_OPERATIONS.storyByPublicId.queryKeys]);
    const lang = readLang(q);
    const limit = intParam(q.limit, "limit", 1, 50, 20);
    const publicId = (req.params as { publicId: string }).publicId;
    if (publicId.length > 128) throw new QueryError("publicId must be a short opaque id.");
    let found = await resolveStory(publicId);
    if (found.kind === "merged") found = await resolveStory(found.target);
    const body = found.kind === "found" ? await v1Story(found.storyId, lang) : null;
    if (!body) {
      return sendProblem(req, reply, {
        status: 404, code: "not_found",
        detail: lang === "en" ? "No such public story. Use only publicId values from trending or search results; never guess." : "没有这个公开事件。只使用热点结果或事件页里给出的 publicId，不要猜。",
        cacheControl: "public, max-age=60",
      });
    }
    return markdown(req, reply, storyAnswer(body.story, limit, "http", lang), "agent-story", AGENT_OPERATIONS.storyByPublicId.cacheControl);
  }));

  app.get("/api/v1/agent/daily", publicHandler(async (req, reply) => {
    const q = strictQuery(req, [...AGENT_OPERATIONS.latestDaily.queryKeys]);
    const lang = readLang(q);
    const body = lang === "en" ? await v1ReportEn("daily", "latest") : await v1Report("daily", "latest");
    if (!body) {
      return sendProblem(req, reply, {
        status: 404, code: "not_found",
        detail: lang === "en" ? "No daily edition has been published in English yet." : "还没有发布过日报。",
      });
    }
    return markdown(req, reply, dailyAnswer(body.report, lang), "agent-daily", AGENT_OPERATIONS.latestDaily.cacheControl);
  }));

  app.get("/api/v1/agent/daily/:date", publicHandler(async (req, reply) => {
    const q = strictQuery(req, [...AGENT_OPERATIONS.dailyByDate.queryKeys]);
    const lang = readLang(q);
    const date = (req.params as { date: string }).date;
    if (!isValidDate(date)) throw new QueryError("date must be a real YYYY-MM-DD calendar date.");
    const body = lang === "en" ? await v1ReportEn("daily", date) : await v1Report("daily", date);
    if (!body) {
      return sendProblem(req, reply, {
        status: 404, code: "not_found",
        detail: lang === "en" ? `No English daily for ${date}; do not substitute another day.` : `没有 ${date} 的日报；不要换一天冒充。`,
        cacheControl: "public, max-age=60",
      });
    }
    return markdown(req, reply, dailyAnswer(body.report, lang), "agent-daily", AGENT_OPERATIONS.dailyByDate.cacheControl);
  }));

  const PERIODS = [
    { kind: "weekly", param: "week", sample: "2026-W39", valid: (v: string) => isoWeekRange(v) !== null, detail: "week must be a real ISO week such as 2026-W39." },
    { kind: "monthly", param: "month", sample: "2026-09", valid: (v: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v), detail: "month must be a real month such as 2026-09." },
  ] as const;
  for (const p of PERIODS) {
    const latestOp = p.kind === "weekly" ? AGENT_OPERATIONS.latestWeekly : AGENT_OPERATIONS.latestMonthly;
    const byKeyOp = p.kind === "weekly" ? AGENT_OPERATIONS.weeklyByWeek : AGENT_OPERATIONS.monthlyByMonth;
    app.get(`/api/v1/agent/${p.kind}`, publicHandler(async (req, reply) => {
      const q = strictQuery(req, [...latestOp.queryKeys]);
      const lang = readLang(q);
      const body = lang === "en" ? await v1ReportEn(p.kind, "latest") : await v1Report(p.kind, "latest");
      if (!body) {
        return sendProblem(req, reply, {
          status: 404, code: "not_found",
          detail: lang === "en"
            ? `No ${p.kind} report has been published in English yet.`
            : `还没有发布过${p.kind === "weekly" ? "周报" : "月报"}。`,
        });
      }
      return markdown(req, reply, periodAnswer(body.report, p.kind, "http", lang), `agent-${p.kind}`, latestOp.cacheControl);
    }));
    app.get(`/api/v1/agent/${p.kind}/:${p.param}`, publicHandler(async (req, reply) => {
      const q = strictQuery(req, [...byKeyOp.queryKeys]);
      const lang = readLang(q);
      const key = (req.params as Record<string, string>)[p.param];
      if (!p.valid(key)) throw new QueryError(p.detail);
      const body = lang === "en" ? await v1ReportEn(p.kind, key) : await v1Report(p.kind, key);
      if (!body) {
        return sendProblem(req, reply, {
          status: 404, code: "not_found",
          detail: lang === "en" ? `No English ${p.kind} report for ${key}; do not substitute another issue.` : `没有 ${key} 的${p.kind === "weekly" ? "周报" : "月报"}；不要换一期冒充。`,
          cacheControl: "public, max-age=60",
        });
      }
      return markdown(req, reply, periodAnswer(body.report, p.kind, "http", lang), `agent-${p.kind}`, byKeyOp.cacheControl);
    }));
  }
}
