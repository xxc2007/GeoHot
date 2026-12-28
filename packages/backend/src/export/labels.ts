// Bilingual template copy for the PDF/DOCX exports. Content (titles, summaries, body, section
// labels, citation names) is data from the read layer; everything the exporter itself prints lives
// here in both languages, so the two templates cannot drift apart on one language only.
import { CATEGORY_LABELS } from "@aihot/contracts/taxonomy";
import type { CategoryKey } from "@aihot/contracts/taxonomy";
import type { ReportKind, SiteLang } from "@aihot/contracts/site";

const CATEGORY_EN: Record<CategoryKey, string> = {
  physical: "Physical Geography",
  human: "Human Geography",
  regional: "Regional Geography",
  geopolitics: "Political Geography",
  histgeo: "Historical Geography",
  frontier: "Frontier Geography",
  geotech: "Geographic Information Systems",
};

const KIND_ZH: Record<ReportKind, string> = { daily: "地理日报", weekly: "地理周报", monthly: "地理月报" };
const KIND_EN: Record<ReportKind, string> = { daily: "Daily Brief", weekly: "Weekly Review", monthly: "Monthly Roundup" };
const KIND_FILE_EN: Record<ReportKind, string> = { daily: "daily", weekly: "weekly", monthly: "monthly" };

export interface MetricParts { prefix: string; value: string; suffix: string }

const zh = {
  htmlLang: "zh-CN",
  siteName: "GEOHOT",
  brandHeader: "GEOHOT  ·  地理热点",
  footerLeft: "GEOHOT 地理热点  ·  值得关注的地理动态  ·  ",
  itemHeaderRight: (category: string) => [category, "条目"].filter(Boolean).join("  ·  "),
  reportHeaderRight: (kind: ReportKind, issueNo: number | null, key: string) => [KIND_ZH[kind], issueNo != null ? `第 ${issueNo} 期` : "", key].filter(Boolean).join("  ·  "),
  kindName: (kind: ReportKind) => KIND_ZH[kind],
  kindFile: (kind: ReportKind) => KIND_ZH[kind],
  kindKicker: (kind: ReportKind) => ({ daily: "每日要闻  ·  DAILY BRIEF", weekly: "每周综述  ·  WEEKLY REVIEW", monthly: "每月盘点  ·  MONTHLY ROUNDUP" })[kind],
  mastheadSub: "G E O H O T   ·   值 得 关 注 的 地 理 动 态",
  category: (key: CategoryKey | null) => (key ? CATEGORY_LABELS[key] : ""),
  issueNo: (n: number) => `第 ${n} 期`,
  originalTitle: "原标题",
  beijingSuffix: "（北京时间）",
  selectedBadge: "精选",
  aiScore: "AI 评分",
  aiDigest: "AI 导读",
  whyMatters: "推荐理由",
  bodyLabel: "正文",
  endMark: "—  全 文 完  —",
  noteLabel: "说明",
  fallbackSection: "分类",
  sourceOriginalLabel: "来源与原文",
  sourceLabel: "来源",
  originalLabel: "原文",
  siteReadLabel: "站内",
  qrArticleCaption: "扫码阅读在线版",
  qrIssueCaption: "扫码阅读本期",
  summaryOnlyNotice: "摘要版：该来源仅授权本站发布标题与摘要，未提供全文。完整内容请访问原文链接。",
  truncatedNotice: (shown: number, total: number) => `节选：正文较长，本页展示前 ${shown} 字，原文约 ${total} 字；完整内容请见原文链接。`,
  itemFallbackNotice: "",
  reportFallbackNotice: "",
  colophonItemNote: (generatedAt: string) => `本文件由 GEOHOT 地理热点导出。AI 导读与推荐理由为站内编辑内容；正文版权归原来源所有，引用请以原文为准。生成时间：${generatedAt}（北京时间）。`,
  leadKicker: "头条  ·  LEAD STORY",
  highlightsKicker: (kind: ReportKind) => ({ daily: "今日看点", weekly: "本周看点", monthly: "本月看点" })[kind],
  highlightsEn: "HIGHLIGHTS",
  sectionEn: "SECTION",
  flashesKicker: "简讯",
  flashesEn: "IN BRIEF",
  colophonLabel: "关于本期  ·  COLOPHON",
  onlineLabel: "在线版",
  originalLink: "原文",
  siteReadLink: "站内阅读",
  reportColophonNote: (s: { events: number; flashes: number; sources: number; generatedAt: string }) => `本期共收录 ${s.events} 件大事、${s.flashes} 条简讯，来源 ${s.sources} 家。各条摘要为 GEOHOT 编辑内容，引用请以原文与站内页面为准。本文件由 GEOHOT 地理热点导出，生成时间 ${s.generatedAt}（北京时间）。`,
  omittedUnavailable: (n: number) => `另有 ${n} 条引用已不可用，未收录。`,
  metrics: {
    events: (n: number): MetricParts => ({ prefix: "", value: String(n), suffix: "件大事" }),
    sources: (n: number): MetricParts => ({ prefix: "", value: String(n), suffix: "个来源" }),
    firstParty: (n: number): MetricParts => ({ prefix: "", value: String(n), suffix: "件一手发布" }),
    reading: (n: number): MetricParts => ({ prefix: "约 ", value: String(n), suffix: "分钟读完" }),
  },
  footerPage: { prefix: "第 ", middle: " / ", suffix: " 页" },
  footerTitleJoiner: "  ·  ",
  footerSummaryTitle: "地理热点",
};

export type ExportLabels = typeof zh;

const en: ExportLabels = {
  htmlLang: "en",
  siteName: "GEOHOT",
  brandHeader: "GEOHOT  ·  Geography",
  footerLeft: "GEOHOT  ·  Geography news worth watching  ·  ",
  itemHeaderRight: (category: string) => [category, "Article"].filter(Boolean).join("  ·  "),
  reportHeaderRight: (kind: ReportKind, issueNo: number | null, key: string) => [KIND_EN[kind], issueNo != null ? `Issue ${issueNo}` : "", key].filter(Boolean).join("  ·  "),
  kindName: (kind: ReportKind) => KIND_EN[kind],
  kindFile: (kind: ReportKind) => KIND_FILE_EN[kind],
  kindKicker: (kind: ReportKind) => ({ daily: "DAILY BRIEF", weekly: "WEEKLY REVIEW", monthly: "MONTHLY ROUNDUP" })[kind],
  mastheadSub: "G E O H O T   ·   G E O G R A P H Y   N E W S   W O R T H   W A T C H I N G",
  category: (key: CategoryKey | null) => (key ? CATEGORY_EN[key] : ""),
  issueNo: (n: number) => `Issue ${n}`,
  originalTitle: "Original title",
  beijingSuffix: " (Beijing time)",
  selectedBadge: "Selected",
  aiScore: "AI score",
  aiDigest: "AI digest",
  whyMatters: "Why it matters",
  bodyLabel: "Article",
  endMark: "—  End  —",
  noteLabel: "Note",
  fallbackSection: "Section",
  sourceOriginalLabel: "Source & original",
  sourceLabel: "Source",
  originalLabel: "Original",
  siteReadLabel: "On GEOHOT",
  qrArticleCaption: "Scan for the online article",
  qrIssueCaption: "Scan for this issue",
  summaryOnlyNotice: "Summary edition: this source licenses the headline and summary only; the full text is not republished here. Read the original via the link above.",
  truncatedNotice: (shown: number, total: number) => `Excerpt: the full text is long; this export shows the first ${shown} characters of about ${total}. Read the complete text via the original link.`,
  itemFallbackNotice: "This item is not yet available in English; the text below is the Chinese original.",
  reportFallbackNotice: "This issue is not yet available in English; the text below is the Chinese original.",
  colophonItemNote: (generatedAt: string) => `Exported by GEOHOT. The AI digest and “Why it matters” are GEOHOT editorial notes; the article remains the property of its original source — cite the original. Generated ${generatedAt} (Beijing time).`,
  leadKicker: "LEAD STORY",
  highlightsKicker: (kind: ReportKind) => ({ daily: "Today's highlights", weekly: "This week's highlights", monthly: "This month's highlights" })[kind],
  highlightsEn: "HIGHLIGHTS",
  sectionEn: "SECTION",
  flashesKicker: "Briefs",
  flashesEn: "IN BRIEF",
  colophonLabel: "ABOUT THIS ISSUE  ·  COLOPHON",
  onlineLabel: "Online",
  originalLink: "Original",
  siteReadLink: "Read on GEOHOT",
  reportColophonNote: (s: { events: number; flashes: number; sources: number; generatedAt: string }) => `This issue collects ${s.events} stories and ${s.flashes} briefs from ${s.sources} sources. Summaries are GEOHOT editorial notes; cite the originals and the online pages. Exported by GEOHOT; generated ${s.generatedAt} (Beijing time).`,
  omittedUnavailable: (n: number) => `${n} cited item(s) were no longer available and are omitted.`,
  metrics: {
    events: (n: number): MetricParts => ({ prefix: "", value: String(n), suffix: "stories" }),
    sources: (n: number): MetricParts => ({ prefix: "", value: String(n), suffix: "sources" }),
    firstParty: (n: number): MetricParts => ({ prefix: "", value: String(n), suffix: "first-party" }),
    reading: (n: number): MetricParts => ({ prefix: "", value: String(n), suffix: "min read" }),
  },
  footerPage: { prefix: "Page ", middle: " of ", suffix: "" },
  footerTitleJoiner: "  ·  ",
  footerSummaryTitle: "GEOHOT",
};

export function labelsFor(lang: SiteLang): ExportLabels {
  return lang === "en" ? en : zh;
}
