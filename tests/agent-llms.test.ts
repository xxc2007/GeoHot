// New AIHOT-style surfaces: the Agent Markdown guide and the English/Chinese llms.txt must keep pointing at
// the addresses the API actually serves (a contract test, no database writes).
import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_ITEM_LIMIT, agentGuide, latestAnswer } from "@aihot/backend/publication/agent";
import { llmsTxt, llmsTxtEn } from "@aihot/backend/publication/llms";

const available = { hasDailies: true, hasWeekly: true, hasMonthly: true, hasLeaderboard: false };

test("Agent guide lists every Markdown endpoint and the English availability note", () => {
  const zh = agentGuide("zh");
  for (const p of ["/api/v1/agent", "/latest", "/search", "/hot", "/daily", "/weekly", "/monthly", "stories/{publicId}"]) assert.ok(zh.includes(p), `guide missing ${p}`);
  assert.match(zh, /lang=en/);
  assert.match(zh, /不可信外部资料|只当资料/);
  const en = agentGuide("en");
  assert.match(en, /guide for agents/);
  assert.match(en, /lang=en/);
});

test("latestAnswer fences external data and ends with how-to-answer hints", () => {
  const empty = { schemaVersion: 1 as const, query: { mode: "selected", category: null, window: "24h", q: null, by: "timeline", ordering: "timelineDesc" }, items: [], page: { count: 0, hasMore: false, nextCursor: null } };
  const zh = latestAnswer(empty, { window: "24h", mode: "selected", category: null, limit: AGENT_ITEM_LIMIT.default }, "zh");
  assert.match(zh, /回答提示/);
  const en = latestAnswer(empty, { window: "24h", mode: "selected", category: null, limit: AGENT_ITEM_LIMIT.default }, "en");
  assert.match(en, /## How to answer/);
  assert.match(en, /Nothing in Top Picks/);
});

test("llms.txt advertises Agent Markdown, stories and English discovery", () => {
  const zh = llmsTxt(available);
  assert.ok(zh.includes("/api/v1/agent"));
  assert.ok(zh.includes("/stories"));
  assert.ok(zh.includes("/en/llms.txt"));
  assert.match(zh, /lang=zh\/en|lang=en/);
  const en = llmsTxtEn({ hasDailies: true });
  assert.ok(en.includes("/en/feed.xml"));
  assert.ok(en.includes("/en/feed/all.xml"));
  assert.ok(en.includes("/en/sitemap.xml"));
  assert.match(en, /lang=en/);
});
