import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/stories";
import { loadOr404, withLang } from "../lib/api.server";

interface StoryArchiveItem {
  publicId: string; title: string; summary: string | null; latestAt: string; firstReportAt: string | null;
  reportCount: number; sourceCount: number; status: "active" | "watching" | "settled";
}
interface StoryArchivePage { page: number; pageSize: number; pageCount: number; total: number; items: StoryArchiveItem[]; lang: "zh" | "en"; }
import { collectionPageLd, pageMeta } from "../lib/seo";
import { localeAppPath, localeFromPath, useLocale } from "../lib/i18n";
import { copy } from "../lib/i18n/pages/stories";
import { EmptyState, MoreLink } from "../components/ui/Page";
import { beijingDate } from "../lib/format";

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const locale = localeFromPath(url.pathname);
  const raw = url.searchParams.get("page");
  const page = raw && /^\d+$/.test(raw) ? Math.min(Math.max(Number(raw), 1), 400) : 1;
  // The archive counts every story behind the release gate; on a cold database that read measured
  // 4.4 s against the 3.5 s default (2026-12-27, /en/stories 503). Its own 5-minute cache serves the
  // last answer while refreshing, so only the first read after a restart pays, and it gets 10 s.
  const data = await loadOr404<StoryArchivePage>(withLang(`/api/site/stories-archive?page=${page}`, locale), { signal: request.signal, budgetMs: 10_000 });
  return { data };
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeFromPath(location.pathname);
  const c = copy[locale];
  if (!loaderData) return pageMeta({ title: c.metaTitle, description: c.metaDescription, path: "/stories", image: "/og/pages/hot.png", locale });
  const { data } = loaderData;
  const path = data.page > 1 ? `/stories?page=${data.page}` : "/stories";
  return pageMeta({
    title: data.page > 1 ? `${c.metaTitle} · ${c.pageInfo(String(data.page), String(data.pageCount))}` : c.metaTitle,
    description: c.metaDescription,
    path,
    image: "/og/pages/hot.png",
    locale,
    jsonLd: collectionPageLd({
      name: c.metaTitle,
      description: c.metaDescription,
      path,
      locale,
      items: data.items.map((it) => ({ name: it.title, path: `/story/${it.publicId}` })),
    }),
  });
}

export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=120" };
}

export default function StoriesPage() {
  const { data } = useLoaderData<typeof loader>();
  const locale = useLocale();
  const c = copy[locale];
  const base = localeAppPath("/stories", locale);
  const href = (p: number) => (p <= 1 ? base : `${base}?page=${p}`);
  const tone: Record<string, string> = { active: "text-hot", watching: "text-accent", settled: "text-ink-4" };
  return (
    <div className="pb-10">
      <header className="pb-2 pt-5 lg:pt-1">
        <p className="text-[12px] font-semibold tracking-[0.14em] text-accent">{c.kicker}</p>
        <h1 className="mt-1.5 text-[24px] font-bold leading-[1.3] tracking-[-0.01em] text-ink lg:text-[26px]">{c.headline}</h1>
        <p className="mt-1.5 max-w-[640px] text-[13px] leading-relaxed text-ink-3">{c.lead(data.total.toLocaleString(locale === "en" ? "en-US" : "zh-CN"))}</p>
        <p className="mt-1 text-[12px] text-ink-4">{c.pageInfo(String(data.page), String(data.pageCount))}</p>
      </header>

      {data.items.length === 0 ? (
        <div className="mt-4">
          <EmptyState title={c.emptyTitle} action={<MoreLink to={localeAppPath("/hot", locale)}>{c.backHot}</MoreLink>}>
            {c.emptyBody}
          </EmptyState>
        </div>
      ) : (
        <ol className="mt-4 space-y-3">
          {data.items.map((it) => (
            <li key={it.publicId} className="card p-4 lg:p-5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-4">
                <span className={`font-medium ${tone[it.status] ?? "text-ink-4"}`}>{c.status[it.status]}</span>
                <span>{c.updated(beijingDate(it.latestAt))}</span>
              </div>
              <h2 className="mt-1.5 text-[17px] font-bold leading-[1.45] text-ink">
                <Link to={localeAppPath(`/story/${it.publicId}`, locale)} className="transition-colors hover:text-accent">{it.title}</Link>
              </h2>
              {it.summary && <p className="mt-1.5 line-clamp-2 text-[13px] leading-[1.75] text-ink-3">{it.summary}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-4">
                <span>{c.reports(String(it.reportCount))}</span>
                <span>{c.sources(String(it.sourceCount))}</span>
                <Link to={localeAppPath(`/story/${it.publicId}`, locale)} className="ml-auto text-accent hover:underline">→</Link>
              </div>
            </li>
          ))}
        </ol>
      )}

      {(data.page > 1 || data.page < data.pageCount) && (
        <nav className="mt-6 flex items-center justify-between text-[13px]" aria-label="pagination">
          {data.page > 1 ? <Link to={href(data.page - 1)} className="text-accent hover:underline">← {c.prev}</Link> : <span />}
          {data.page < data.pageCount ? <Link to={href(data.page + 1)} className="text-accent hover:underline">{c.next} →</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
