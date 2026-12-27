// Pure calculations behind the reader's personal space (no React, no storage) so the weekly chart,
// totals, streaks and day grouping can be unit-tested without a browser.
import { addDays, beijingDate } from "@aihot/contracts/time";
import type { LocalHistoryItem } from "./local-state.ts";

export interface WeeklyPoint {
  date: string;
  seconds: number;
  isToday: boolean;
}

export interface CategoryStat {
  key: string | null;
  seconds: number;
  count: number;
}

export interface SpaceStats {
  totalSeconds: number;
  todaySeconds: number;
  todayCount: number;
  streakDays: number;
  weekly: WeeklyPoint[];
  categories: CategoryStat[];
}

/** Human duration: "不足 1 分钟" / "12 分钟" / "1 小时 5 分"; English mirrors it. */
export function durationLabel(seconds: number, locale: "zh" | "en"): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s === 0) return locale === "en" ? "0 min" : "0 分钟";
  if (s < 60) return locale === "en" ? "<1 min" : "不足 1 分钟";
  const minutes = Math.round(s / 60);
  if (minutes < 60) return locale === "en" ? `${minutes} min` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (locale === "en") return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** "今天" / "昨天" / "12月28日 周一"; English uses Today / Yesterday / "Dec 28". */
export function dayHeading(date: string, today: string, locale: "zh" | "en"): string {
  if (date === today) return locale === "en" ? "Today" : "今天";
  if (date === addDays(today, -1)) return locale === "en" ? "Yesterday" : "昨天";
  if (locale === "en") {
    const d = new Date(`${date}T00:00:00Z`);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
  }
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${ZH_WEEKDAYS[d.getUTCDay()]}`;
}

/** Short weekday label for chart axes: "一"…"日" or Mon…Sun. */
export function weekdayShort(date: string, locale: "zh" | "en"): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (locale === "zh") return ["日", "一", "二", "三", "四", "五", "六"][d.getUTCDay()]!;
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]!;
}

export function buildSpaceStats(history: LocalHistoryItem[], now: number = Date.now()): SpaceStats {
  const today = beijingDate(now);
  let totalSeconds = 0;
  let todaySeconds = 0;
  let todayCount = 0;
  const activeDays = new Set<string>();
  const categoryMap = new Map<string | null, { seconds: number; count: number }>();

  for (const item of history) {
    totalSeconds += Math.max(0, item.activeSeconds);
    todaySeconds += Math.max(0, item.days[today] ?? 0);
    if (beijingDate(item.lastOpenedAt) === today) todayCount += 1;
    for (const [day, seconds] of Object.entries(item.days)) if (seconds > 0) activeDays.add(day);
    activeDays.add(beijingDate(item.lastOpenedAt));
    const cat = categoryMap.get(item.category) ?? { seconds: 0, count: 0 };
    cat.seconds += Math.max(0, item.activeSeconds);
    cat.count += 1;
    categoryMap.set(item.category, cat);
  }

  let streakDays = 0;
  if (activeDays.size > 0) {
    let cursor = activeDays.has(today) ? today : addDays(today, -1);
    while (activeDays.has(cursor)) {
      streakDays += 1;
      cursor = addDays(cursor, -1);
    }
  }

  const weekly: WeeklyPoint[] = [];
  for (let i = 6; i >= 0; i--) {
    const date = addDays(today, -i);
    let seconds = 0;
    for (const item of history) seconds += Math.max(0, item.days[date] ?? 0);
    weekly.push({ date, seconds, isToday: date === today });
  }

  const categories = [...categoryMap.entries()]
    .map(([key, value]) => ({ key, seconds: value.seconds, count: value.count }))
    .sort((a, b) => b.seconds - a.seconds || b.count - a.count || String(a.key ?? "").localeCompare(String(b.key ?? "")));

  return { totalSeconds, todaySeconds, todayCount, streakDays, weekly, categories };
}

/** Group history entries (already newest first) by their last-opened Beijing day. */
export function groupHistoryByDay(history: LocalHistoryItem[]): Array<{ date: string; items: LocalHistoryItem[] }> {
  const groups: Array<{ date: string; items: LocalHistoryItem[] }> = [];
  for (const item of history) {
    const date = beijingDate(item.lastOpenedAt);
    const last = groups[groups.length - 1];
    if (last && last.date === date) last.items.push(item);
    else groups.push({ date, items: [item] });
  }
  return groups;
}
