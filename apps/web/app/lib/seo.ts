// Page metadata from one place: title template, canonical address, OG images, robots, hreflang. The
// site's name and wording come from the industry pack (industry/site.ts); its address from SITE_URL.
import type { MetaDescriptor } from "react-router";
import { SITE, SITE_EN, SHARE_CARD_VERSION } from "@aihot/industry/site";
import { basePath } from "./public-path";
import { EN_OG_LOCALE, localeAppPath, type Locale } from "./i18n";

/**
 * The site's address — one value, decided by the server and read back by the browser.
 *
 * The obvious browser answer, `window.location.origin`, is wrong twice over. Behind a prefixing
 * deployment the origin (`xxc2007.me`) is not where this site lives (`xxc2007.me/geohot`), and the bare
 * origin is a **different website**: React Router re-runs every route's `meta()` during hydration, so an
 * origin-only base appended a second `rel=canonical` (plus `og:url`, `og:image` and the JSON-LD
 * addresses) pointing at the neighbour — Lighthouse failed the canonical audit on it, and a JS-rendering
 * crawler saw our pages as canonicalising to someone else's. Second, whenever the page is opened at an
 * address other than `SITE_URL` — a developer's `127.0.0.1:3000`, an alias host — the server and the
 * client disagree on every absolute URL and React reports a hydration mismatch (measured on the home
 * page's JSON-LD, 2026-10-05).
 *
 * So the server writes its own answer into `<html data-site-url>` from the root loader and the browser
 * reads it instead of guessing. `basePath` remains only as the fallback for a document that never got
 * root loader data (an error page).
 */
export function siteUrl(): string {
  if (typeof window === "undefined") return serverSiteUrl();
  return document.documentElement.dataset.siteUrl ?? `${window.location.origin}${basePath}`;
}

/** What the server answers with, and what the browser is handed back. */
export function serverSiteUrl(): string {
  return (process.env.SITE_URL || SITE.defaultUrl).replace(/\/+$/, "");
}

export const HOME_TITLE = SITE.homeTitle;
export const SITE_DESCRIPTION = SITE.description;

export interface PageMetaInput {
  title?: string | null;
  /** Use `title` verbatim as the document title (no " · <site>" suffix). */
  rawTitle?: boolean;
  description?: string | null;
  path: string;
  image?: string | null;
  noindex?: boolean;
  nofollow?: boolean;
  type?: "website" | "article";
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
  /**
   * The language the page was asked for (`localeFromPath(meta args location.pathname)`). Chinese pages
   * may omit it. It decides the title/description fallbacks (`SITE_EN` for English) and writes the
   * `/en` prefix into canonical/og:url; the hreflang group below is emitted for both languages.
   */
  locale?: Locale;
  /**
   * Whether this page's `/en` twin really carries English. False on an item/story/issue that only has a
   * Chinese fallback: that page exists, but a crawler must not be promised an English alternate
   * (`hreflang=en` would point at a page whose content is Chinese). Defaults to true.
   */
  enAvailable?: boolean;
}

/** `ENGLISH_TEXT=fallback` 才允许英文缺失时回退中文；默认 strict（与 `publication/english-policy.ts` 同一口径）。 */
export function strictEnglish(): boolean {
  if (typeof document !== "undefined") return document.documentElement.dataset.englishText !== "fallback";
  return process.env.ENGLISH_TEXT !== "fallback";
}

/**
 * A list page's own address (canonical, og:url) from the filters it applied: tracking and unknown
 * parameters (`?from=timeline`, `utm_*`) never become part of it. The page caches keep one copy across
 * such parameters, so the address in that copy must not depend on them either.
 */
export function listPath(path: string, params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") sp.set(k, String(v));
  const qs = sp.toString();
  return qs ? `${path}?${qs}` : path;
}

/** "Title · Site". */
export function titled(title: string): string {
  return `${title} · ${SITE.name}`;
}

/** /en 页结构化数据里的机构创始人名（与 industry 包的中文署名一一对应，中文页不读它）。 */
const FOUNDER_NAME_EN = "GEOHOT Editorial";

/**
 * Metadata is display, and some of what feeds it comes from material rather than from us: one ingested
 * item's "title" is an entire lead paragraph, and it was going into `<title>`, `og:title` and the share
 * image's alt text verbatim (2026-10-02 sweep). Clamp here — browser tabs and share cards truncate anyway,
 * and a clamped metadata title never changes the page body, which still shows every character.
 */
const clampMeta = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

export function pageMeta(input: PageMetaInput): MetaDescriptor[] {
  const base = siteUrl();
  const locale = input.locale ?? "zh";
  const defaultTitle = locale === "en" ? SITE_EN.homeTitle : HOME_TITLE;
  const defaultDescription = locale === "en" ? SITE_EN.description : SITE_DESCRIPTION;
  const title = input.title ? (input.rawTitle ? clampMeta(input.title, 60) : titled(clampMeta(input.title, 60))) : defaultTitle;
  const description = clampMeta(input.description ?? defaultDescription, 160);
  // The canonical/og:url path carries the language prefix: `/en/hot` on English pages, the given path
  // unchanged on Chinese ones. Pure app path — `siteUrl()` already contains the deployment prefix
  // (`https://host/geohot` on prefix deployments), so adding `basePath` here would double it.
  const path = localeAppPath(input.path, locale);
  const url = `${base}${path}`;
  // Share cards carry a template-version query so a redesign immediately gets a new CDN cache key
  // instead of waiting out the static card's seven-day s-maxage on the old URL.
  const rawImage = input.image ?? "/og/site.png";
  const versionedImage = rawImage.startsWith("/og/")
    ? `${rawImage}${rawImage.includes("?") ? "&" : "?"}v=${SHARE_CARD_VERSION}`
    : rawImage;
  const image = `${versionedImage.startsWith("http") ? versionedImage : `${base}${versionedImage}`}${locale === "en" ? (versionedImage.includes("?") ? "&lang=en" : "?lang=en") : ""}`;
  const tags: MetaDescriptor[] = [
    { title },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    // hreflang 互链：zh-Hans 与 x-default 永远指中文页；`hreflang="en"` 只在这一页真有英文版时输出，
// 否则一个只有中文回退的 /en 地址不该被承诺给爬虫。中文页同样按 `enAvailable` 决定。
    { tagName: "link", rel: "alternate", hrefLang: "zh-Hans", href: `${base}${localeAppPath(input.path, "zh")}` },
    ...(input.enAvailable !== false
      ? [{ tagName: "link" as const, rel: "alternate", hrefLang: "en", href: `${base}${localeAppPath(input.path, "en")}` }]
      : []),
    { tagName: "link", rel: "alternate", hrefLang: "x-default", href: `${base}${localeAppPath(input.path, "zh")}` },
    { property: "og:site_name", content: SITE.name },
    { property: "og:type", content: input.type ?? "website" },
    { property: "og:title", content: clampMeta(input.title ?? defaultTitle, 60) },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    { property: "og:image", content: image },
    { property: "og:image:alt", content: clampMeta(`${input.title ?? defaultTitle} — ${SITE.name}`, 120) },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { property: "og:locale", content: locale === "en" ? EN_OG_LOCALE : SITE.locale.replace("-", "_") },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: input.title ?? defaultTitle },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
  ];
  if (input.noindex) tags.push({ name: "robots", content: input.nofollow ? "noindex, nofollow" : "noindex, follow" });
  if (input.jsonLd) tags.push({ "script:ld+json": input.jsonLd });
  return tags;
}

export function organizationLd(locale: Locale = "zh") {
  const base = siteUrl();
  const founder = SITE.organization.founder;
  // /en 的结构化数据不能出现中文职务名（搜索引擎会把 founder.name 当英文实体读）；
  // 站点尚未署名个人，英文页用机构名，中文页仍是 industry 包里的「地理热点编辑部」，一字不改。
  const founderName = locale === "en" ? FOUNDER_NAME_EN : founder?.name;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE.organization.name,
    url: base,
    logo: `${base}/icon.png`,
    ...(founder ? { founder: { "@type": "Person", name: founderName, ...(founder.description ? { description: founder.description } : {}), ...(founder.url ? { sameAs: [founder.url] } : {}) } } : {}),
  };
}

export function breadcrumbLd(items: Array<{ name: string; path: string }>) {
  const base = siteUrl();
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: `${base}${it.path}` })),
  };
}

function absUrl(path: string): string {
  return path.startsWith("http") ? path : `${siteUrl()}${path}`;
}

/** WebSite：站点实体本身（AI 搜索与知识面板识别站点的入口）。 */
export function websiteLd(locale: Locale = "zh") {
  const base = siteUrl();
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${base}/#website`,
    name: SITE.name,
    alternateName: locale === "en" ? ["GEOHOT", "GEOHOT · Geography Hotspots"] : ["地理热点", "GEOHOT 地理热点"],
    url: base,
    description: locale === "en" ? SITE_EN.description : SITE_DESCRIPTION,
    inLanguage: locale === "en" ? "en" : SITE.locale,
    publisher: { "@id": `${base}/#organization` },
  };
}

/** Dataset：GEOHOT 一直在更新的地理动态数据集，连同它的机器可读分发入口。 */
export function datasetLd(locale: Locale = "zh") {
  const base = siteUrl();
  const en = locale === "en";
  return {
    "@context": "https://schema.org",
    "@type": "Dataset",
    "@id": `${base}/#dataset`,
    name: en ? `${SITE.name} — Geography news dataset` : `${SITE.name} — 地理热点动态数据集`,
    description: en
      ? "Continuously updated Chinese and English records of geography reporting: each item carries a summary, a spatial-significance score and its original source; also available as RSS and a public read-only API."
      : "持续更新的地理资讯聚合数据：每条附中文摘要、空间显著性评分与原文出处，另有每日精选、地理日报，并可通过 RSS 与公开只读 API 获取。",
    url: base,
    inLanguage: en ? "en" : "zh-CN",
    isAccessibleForFree: true,
    temporalCoverage: "2026/..",
    creator: { "@id": `${base}/#organization` },
    publisher: { "@id": `${base}/#organization` },
    distribution: [
      { "@type": "DataDownload", name: en ? "Top Picks RSS" : "精选 RSS", encodingFormat: "application/rss+xml", contentUrl: absUrl("/feed.xml") },
      { "@type": "DataDownload", name: en ? "Public API v1 (OpenAPI)" : "公开 API v1（OpenAPI）", encodingFormat: "application/json", contentUrl: absUrl("/openapi-v1.json") },
      { "@type": "DataDownload", name: en ? "Agent guide (Markdown)" : "Agent 使用说明（Markdown）", encodingFormat: "text/markdown", contentUrl: absUrl("/api/v1/agent") },
    ],
  };
}

/** ItemList：列表页/首页里可见条目的一份有序清单。 */
export function itemListLd(input: { name: string; path: string; locale?: Locale; items: Array<{ name: string; path: string }> }) {
  const base = siteUrl();
  const locale = input.locale ?? "zh";
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: input.name,
    url: `${base}${localeAppPath(input.path, locale)}`,
    numberOfItems: input.items.length,
    itemListElement: input.items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.name,
      url: absUrl(it.path),
    })),
  };
}

/** CollectionPage：列表 / 归档 / 主题 / 事件档案页面的页面对象，可携带主 ItemList。 */
export function collectionPageLd(input: {
  name: string; description?: string | null; path: string; locale?: Locale; items?: Array<{ name: string; path: string }>;
}) {
  const base = siteUrl();
  const locale = input.locale ?? "zh";
  const url = `${base}${localeAppPath(input.path, locale)}`;
  const list = input.items?.length
    ? {
        "@type": "ItemList",
        numberOfItems: input.items.length,
        itemListElement: input.items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, url: absUrl(it.path) })),
      }
    : undefined;
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    url,
    inLanguage: locale === "en" ? "en" : SITE.locale,
    isPartOf: { "@id": `${base}/#website` },
    ...(list ? { mainEntity: list } : {}),
  };
}

/** NewsArticle：单条资讯的阅读页；isBasedOn 指向原文，避免把摘要站当成首发源。 */
export function newsArticleLd(input: {
  title: string; description?: string | null; path: string; locale?: Locale;
  datePublished?: string | null; dateModified?: string | null; originalUrl?: string | null;
  image?: string | null; section?: string | null; authorName?: string | null;
}) {
  const base = siteUrl();
  const locale = input.locale ?? "zh";
  const en = locale === "en";
  return {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: input.title.slice(0, 110),
    ...(input.description ? { description: input.description.slice(0, 200) } : {}),
    url: `${base}${localeAppPath(input.path, locale)}`,
    mainEntityOfPage: { "@type": "WebPage", "@id": `${base}${localeAppPath(input.path, locale)}` },
    ...(input.datePublished ? { datePublished: input.datePublished } : {}),
    ...(input.dateModified ? { dateModified: input.dateModified } : {}),
    ...(input.originalUrl ? { isBasedOn: input.originalUrl } : {}),
    ...(input.image ? { image: [absUrl(input.image)] } : {}),
    ...(input.section ? { articleSection: input.section } : {}),
    inLanguage: en ? "en" : SITE.locale,
    author: input.authorName
      ? { "@type": "Person", name: input.authorName }
      : { "@type": "Organization", name: SITE.organization.name, url: base },
    publisher: { "@id": `${base}/#organization` },
    isAccessibleForFree: true,
  };
}
