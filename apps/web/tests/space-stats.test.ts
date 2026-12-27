// Personal-space calculations: duration labels, streak/today/weekly aggregation, category totals and
// day grouping. Pure module, no browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSpaceStats, dayHeading, durationLabel, groupHistoryByDay, weekdayShort } from "../app/lib/space-stats.ts";
import type { LocalHistoryItem } from "../app/lib/local-state.ts";

const NOW = Date.parse("2026-12-28T04:00:00Z"); // 2026-12-28 12:00 Beijing

function entry(id: string, overrides: Partial<LocalHistoryItem> = {}): LocalHistoryItem {
  return {
    id,
    title: "Title " + id,
    sourceName: "Source",
    category: "physical",
    score: 80,
    aiSelected: true,
    firstOpenedAt: NOW - 3600_000,
    lastOpenedAt: NOW - 3600_000,
    activeSeconds: 0,
    visits: 1,
    days: {},
    ...overrides,
  };
}

test("duration labels stay readable in both languages", () => {
  assert.equal(durationLabel(0, "zh"), "0 分钟");
  assert.equal(durationLabel(0, "en"), "0 min");
  assert.equal(durationLabel(25, "zh"), "不足 1 分钟");
  assert.equal(durationLabel(25, "en"), "<1 min");
  assert.equal(durationLabel(125, "zh"), "2 分钟");
  assert.equal(durationLabel(125, "en"), "2 min");
  assert.equal(durationLabel(3900, "zh"), "1 小时 5 分");
  assert.equal(durationLabel(3900, "en"), "1 hr 5 min");
});

test("totals, today, streak, weekly bars and category totals come from history days", () => {
  const history: LocalHistoryItem[] = [
    entry("a", {
      lastOpenedAt: NOW - 3600_000, // today
      activeSeconds: 1300,
      days: { "2026-12-28": 300, "2026-12-27": 500, "2026-12-25": 500 },
      category: "physical",
    }),
    entry("b", {
      lastOpenedAt: NOW - 26 * 3600_000, // yesterday
      activeSeconds: 700,
      days: { "2026-12-27": 400, "2026-12-26": 300 },
      category: "human",
    }),
    entry("c", {
      lastOpenedAt: NOW - 5 * 86400_000,
      activeSeconds: 0,
      days: {},
      category: null,
    }),
  ];
  const stats = buildSpaceStats(history, NOW);
  assert.equal(stats.totalSeconds, 2000);
  assert.equal(stats.todaySeconds, 300);
  assert.equal(stats.todayCount, 1);
  assert.equal(stats.streakDays, 4, "today, yesterday, 26th and 25th form a 4-day streak");
  assert.equal(stats.weekly.length, 7);
  assert.equal(stats.weekly[6]!.date, "2026-12-28");
  assert.equal(stats.weekly[6]!.isToday, true);
  assert.equal(stats.weekly[5]!.seconds, 900);
  assert.equal(stats.weekly[3]!.seconds, 500);
  assert.deepEqual(stats.categories.map((c) => c.key), ["physical", "human", null]);
  assert.equal(stats.categories[0]!.seconds, 1300);
});

test("day headings and grouping follow Beijing calendar days", () => {
  const history: LocalHistoryItem[] = [
    entry("a", { lastOpenedAt: NOW - 3600_000 }),
    entry("b", { lastOpenedAt: NOW - 7200_000 }),
    entry("c", { lastOpenedAt: NOW - 26 * 3600_000 }),
    entry("d", { lastOpenedAt: Date.parse("2026-12-20T04:00:00Z") }),
  ];
  const groups = groupHistoryByDay(history);
  assert.deepEqual(groups.map((g) => g.date), ["2026-12-28", "2026-12-27", "2026-12-20"]);
  assert.deepEqual(groups[0]!.items.map((i) => i.id), ["a", "b"]);
  assert.equal(dayHeading("2026-12-28", "2026-12-28", "zh"), "今天");
  assert.equal(dayHeading("2026-12-27", "2026-12-28", "zh"), "昨天");
  assert.equal(dayHeading("2026-12-20", "2026-12-28", "zh"), "12月20日 周日");
  assert.equal(dayHeading("2026-12-20", "2026-12-28", "en"), "Dec 20");
  assert.equal(weekdayShort("2026-12-28", "zh"), "一");
  assert.equal(weekdayShort("2026-12-28", "en"), "Mon");
});
