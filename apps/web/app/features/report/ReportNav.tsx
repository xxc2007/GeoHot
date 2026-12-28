// Moving between reports: the archive column on desktop, a tab row and recent-issue chips on phones.
// 页签、往期栏与手机 chip 的说法随页面语言走（lib/i18n/report.ts）；期次标题是动态内容，保持原样。
import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { ReportNavigationEntry, ReportKind } from "@aihot/contracts/site";
import { PillTabs } from "../../components/ui/Tabs";
import { IconChevronRight } from "../../components/icons";
import { publicPath } from "../../lib/public-path";
import { localeAppPath, localePath, useLocale } from "../../lib/i18n";
import { copy } from "../../lib/i18n/report";
import { KINDS, KIND_PATH, archiveGroups, archiveMark, chipLabel, reportPath } from "./format";

/** 日报 / 周报 / 月报 as the site's pill switch, spread across the column. 页签去处随页面语言带前缀。 */
function KindSwitch({ kind }: { kind: ReportKind }) {
  const locale = useLocale();
  const c = copy[locale];
  // 不用 fill：这一列只有 ~200px，三个英文标签（Daily/Weekly/Monthly brief）均分放不下，
  // 而 PillTabs 的选项是 whitespace-nowrap + shrink-0，会溢出盖住相邻标签（2026-11-25 线上实测）。
  // 不 fill 时容器是 inline-flex w-max + overflow-x-auto，放不下就横向滚动，不会重叠。
  return <PillTabs layoutId="report-kind" label={c.switchAria} active={kind} items={KINDS.map((k) => ({ key: k, label: c.kind[k], to: localeAppPath(KIND_PATH[k], locale) }))} />;
}

/** Desktop archive column: every issue of this kind, grouped, the current one highlighted. */
export function ReportArchive({ kind, index, current }: { kind: ReportKind; index: ReportNavigationEntry[]; current: string | null }) {
  const locale = useLocale();
  const c = copy[locale];
  const groups = archiveGroups(kind, index, locale);
  const openId = groups.find((g) => g.entries.some((e) => e.key === current))?.id ?? groups[0]?.id;
  return (
    // xl, not lg: 280px of rail on a 1024px laptop left a 484px single-column paper (ReportLayout). Below
    // xl the issue switcher is `ReportPhoneNav`'s row above the page instead. `data-print="hide"` because
    // a printed paper does not need a list of the other 400 issues — and on A4 landscape it took 280px of
    // the 794 the page has.
    <aside data-print="hide" className="sticky top-0 hidden h-dvh w-[280px] shrink-0 flex-col border-r border-line bg-[color-mix(in_srgb,var(--sidebar)_50%,var(--surface))] pl-5 pr-3 xl:flex dark:bg-[color-mix(in_srgb,var(--sidebar)_50%,var(--bg))]">
      <div className="pb-4 pt-8">
        <KindSwitch kind={kind} />
      </div>
      <div className="border-b border-line-strong pb-2 pl-1 text-[11.5px] font-semibold tracking-[0.3em] text-ink">{c.pastIssues}</div>
      <nav aria-label={c.historyAria(kind)} className="scrollbar-thin -mr-3 flex-1 overflow-y-auto pb-6 pr-3">
        {groups.map((g) => (
          <ArchiveGroup key={g.id} g={g} kind={kind} current={current} initiallyOpen={g.id === openId} />
        ))}
      </nav>
      {kind === "daily" && (
        <Link to={localeAppPath("/daily/archive", locale)} className="flex h-12 shrink-0 items-center justify-between border-t border-line pl-1 pr-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:text-accent">
          {c.boundLink} <IconChevronRight size={14} />
        </Link>
      )}
    </aside>
  );
}

/** Closed daily months keep only keys; titles load when opened, and the full archive is SSR. */
function ArchiveGroup({ g, kind, current, initiallyOpen }: {
  g: ReturnType<typeof archiveGroups>[number]; kind: ReportKind; current: string | null; initiallyOpen: boolean;
}) {
  const locale = useLocale();
  const c = copy[locale];
  const [open, setOpen] = useState(initiallyOpen);
  useEffect(() => setOpen(initiallyOpen), [initiallyOpen]);
  const [loaded, setLoaded] = useState<ReportNavigationEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || loaded || kind !== "daily" || !g.entries.some((e) => e.title === undefined)) return;
    const controller = new AbortController();
    setFailed(false);
    fetch(publicPath(`/api/site/reports/daily/months/${g.id}${locale === "en" ? "?lang=en" : ""}`), { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { items: ReportNavigationEntry[] }) => { if (!controller.signal.aborted) setLoaded(data.items); })
      // A month that will not load used to be swallowed (`.catch(() => {})`), and the column carried on
      // printing the key where a title belongs — 「日报 2026-09-28」 in a list that should read 台风. Say it
      // failed and give the reader the same 点此重试 the feed's expansions use.
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [open, kind, g.id, loaded, attempt]);
  const entries = loaded ?? g.entries;
  const mark = (key: string) => archiveMark(kind, key, locale);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="disclosure group/month border-b border-line">
      <summary className="flex h-11 items-center gap-1.5 pl-1 pr-1.5 text-ui text-ink transition-colors hover:text-accent">
        <IconChevronRight size={14} className="text-ink-4 transition-transform duration-200 group-open/month:rotate-90" />
        <span className="flex-1 font-semibold">{g.label}</span>
        <span className="num text-[11.5px] text-ink-4">{g.entries.length}</span>
      </summary>
      {kind !== "daily" || open ? (
        failed ? (
          // Without this the failure is completely silent to a screen reader: the list simply is not
          // there and nothing says why. The live region is the wrapper, not the button — `role="alert"`
          // on the button itself would replace its `button` role and cost the retry affordance.
          <div role="alert">
            <button type="button" onClick={() => setAttempt((a) => a + 1)} className="mb-2 ml-2.5 py-2 text-meta text-hot-ink hover:underline">
              {c.navRetryFailed}
            </button>
          </div>
        ) : (
          <ul className="space-y-0.5 pb-3">
            {entries.map((e) => {
              const on = e.key === current;
              return (
                <li key={e.key}>
                  <Link
                    to={reportPath(kind, e.key, locale)}
                    aria-current={on ? "page" : undefined}
                    title={e.title ?? undefined}
                    prefetch="intent"
                    className={`group flex gap-3 rounded-tile py-2.5 pl-2.5 pr-2 transition-colors ${on ? "bg-accent-soft" : "hover:bg-bg-sunk"}`}
                  >
                    <span className="flex w-8 shrink-0 flex-col items-center">
                      <span className={`num text-title font-black leading-none tracking-[-0.03em] ${on ? "text-accent" : "text-ink"}`}>{mark(e.key).big}</span>
                      {mark(e.key).small && <span className="mt-1 whitespace-nowrap text-micro leading-none text-ink-4">{mark(e.key).small}</span>}
                    </span>
                    <span className={`line-clamp-2 min-w-0 text-meta leading-[18px] transition-colors ${on ? "font-semibold text-ink" : "text-ink-2 group-hover:text-ink"}`}>{e.title ?? c.entryFallback(kind, e.key)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )
      ) : null}
      {kind === "daily" && !open && <noscript><a href={localePath("/daily/archive", locale)}>{c.viewArchive}</a></noscript>}
    </details>
  );
}

/** Issue switcher above the page: kind tabs, then the three latest issues and a way further back. */
export function ReportPhoneNav({ kind, index, current, today, now }: { kind: ReportKind; index: ReportNavigationEntry[]; current: string | null; today: string; now?: number }) {
  const locale = useLocale();
  const c = copy[locale];
  const recent = index.slice(0, 3);
  const earlier = kind === "daily" ? localeAppPath("/daily/archive", locale) : "#report-history";
  const chip = "inline-flex h-9 shrink-0 items-center rounded-full border px-4 text-ui transition-colors";
  return (
    // To xl now, not to lg: with the archive column starting at xl, a 961–1279px window needs this row as
    // its only way between issues. `lg:max-w-[560px]` keeps the `fill` track from spreading three pills
    // across a whole broadsheet column.
    <div data-print="hide" className="pt-3 xl:hidden lg:max-w-[560px]">
      <PillTabs layoutId="report-kind-phone" label={c.switchAria} active={kind} items={KINDS.map((k) => ({ key: k, label: c.kind[k], to: localeAppPath(KIND_PATH[k], locale) }))} />
      {recent.length > 0 && (
        <div className="scrollbar-none -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1">
          {recent.map((e) => {
            const on = e.key === current;
            return (
              <Link key={e.key} to={reportPath(kind, e.key, locale)} aria-current={on ? "page" : undefined} className={`${chip} ${on ? "border-ink bg-ink font-semibold text-bg" : "border-line-strong bg-surface text-ink-2 active:bg-bg-sunk"}`}>
                {chipLabel(kind, e.key, index, today, now, locale)}
              </Link>
            );
          })}
          {index.length > 3 && (
            <Link to={earlier} className={`${chip} border-line-strong bg-surface text-ink-2 active:bg-bg-sunk`}>
              {c.earlier}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
