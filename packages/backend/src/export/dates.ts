// Date/number formatting for the export templates. Everything is rendered in Beijing time; the
// output is deterministic for a fixed snapshot + generation time so cached files stay stable.
import type { ReportKind, SiteLang } from "@aihot/contracts/site";

const TZ = "Asia/Shanghai";

function parts(date: Date, opts: Intl.DateTimeFormatOptions, locale = "en-US"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat(locale, { timeZone: TZ, ...opts }).formatToParts(date)) {
    if (p.type !== "literal") out[p.type] = p.value;
  }
  return out;
}

/** `2026-12-28 08:00` (zh) / `Dec 28, 2026, 08:00` (en), Beijing time. */
export function fmtDateTime(iso: string, lang: SiteLang): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (lang === "zh") {
    const p = parts(d, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }, "zh-CN");
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  }
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

/** `2026-12-28 18:30` / `Dec 28, 2026, 18:30` — when the file was generated. */
export function fmtGeneratedAt(date: Date, lang: SiteLang): string {
  return fmtDateTime(date.toISOString(), lang);
}

export interface ReportDateParts {
  /** Large figure in the issue box: day-of-month / week number / month number. */
  big: string;
  top: string;
  bottom: string;
  /** Long date line used in running headers and notices. */
  line: string;
}

function beijingYmd(iso: string): { y: string; m: string; d: string } {
  const p = parts(new Date(iso), { year: "numeric", month: "2-digit", day: "2-digit" });
  return { y: p.year, m: p.month, d: p.day };
}

export function reportDateParts(kind: ReportKind, key: string, windowStart: string, windowEnd: string, lang: SiteLang): ReportDateParts {
  const zh = lang === "zh";
  if (kind === "daily" && /^\d{4}-\d{2}-\d{2}$/.test(key)) {
    const d = new Date(key + "T12:00:00+08:00");
    if (zh) {
      const p = parts(d, { year: "numeric", month: "numeric", day: "numeric", weekday: "long" }, "zh-CN");
      return { big: p.day.padStart(2, "0"), top: `${p.year} 年 ${p.month} 月`, bottom: p.weekday, line: `${p.year}年${p.month}月${p.day}日 ${p.weekday}` };
    }
    const p = parts(d, { year: "numeric", month: "long", day: "numeric", weekday: "long" });
    return { big: p.day.padStart(2, "0"), top: `${p.month} ${p.year}`, bottom: p.weekday, line: `${p.weekday}, ${p.month} ${p.day}, ${p.year}` };
  }
  if (kind === "weekly" && /^\d{4}-W\d{2}$/.test(key)) {
    const year = key.slice(0, 4);
    const week = String(Number(key.slice(6, 8)));
    // The window ends at 00:00 Beijing on the Monday after the covered week.
    const end = new Date(Date.parse(windowEnd) - 86_400_000);
    const a = beijingYmd(windowStart);
    const b = beijingYmd(end.toISOString());
    const mShort = (m: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" }).format(new Date(Date.UTC(2020, Number(m) - 1, 1)));
    if (zh) {
      const range = a.m === b.m ? `${Number(a.m)} 月 ${Number(a.d)} 日 — ${Number(b.d)} 日` : `${Number(a.m)} 月 ${Number(a.d)} 日 — ${Number(b.m)} 月 ${Number(b.d)} 日`;
      return { big: week, top: `${year} 年第 ${week} 周`, bottom: range, line: `${year} 年第 ${week} 周（${range}）` };
    }
    return { big: week, top: `${year} · Week ${week}`, bottom: `${mShort(a.m)} ${Number(a.d)} – ${mShort(b.m)} ${Number(b.d)}`, line: `Week ${week}, ${year}` };
  }
  if (kind === "monthly" && /^\d{4}-\d{2}$/.test(key)) {
    const year = key.slice(0, 4);
    const month = Number(key.slice(5, 7));
    if (zh) return { big: String(month), top: `${year} 年`, bottom: `${month} 月`, line: `${year} 年 ${month} 月` };
    const name = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long" }).format(new Date(Date.UTC(2020, month - 1, 1)));
    return { big: String(month), top: year, bottom: name, line: `${name} ${year}` };
  }
  return { big: "", top: "", bottom: "", line: key };
}
