// Canonical snapshots the PDF/DOCX renderers draw from. A snapshot depends only on what the reader's
// page shows (projected by the read layer for that language), so its hash can key the disk cache and
// ETag: a correction or withdrawal changes the snapshot, a rotated image-proxy signature does not.
import type { CategoryKey } from "@aihot/contracts/taxonomy";
import type { ReportKind, SiteLang, TextLocale } from "@aihot/contracts/site";

export type ExportFormat = "pdf" | "docx";
export type ExportKind = "item" | "report";

/** One inline span of a body block. Links are http(s) only (the read layer already sanitises HTML). */
export interface ExportRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  link?: string;
}

export type ExportBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; runs: ExportRun[] }
  | { kind: "listItem"; ordered: boolean; index: number; runs: ExportRun[] }
  | { kind: "quote"; text: string }
  | { kind: "code"; text: string }
  | { kind: "image"; url: string; alt: string | null; caption: string | null }
  | { kind: "divider" };

export interface ItemExportData {
  type: "item";
  lang: SiteLang;
  id: string;
  revision: number;
  title: string;
  originalTitle: string | null;
  summary: string | null;
  reason: string | null;
  score: number | null;
  selected: boolean;
  category: CategoryKey | null;
  tags: string[];
  sourceName: string;
  sourceFirstParty: boolean;
  author: string | null;
  publishedAt: string | null;
  readingMode: "full" | "summary-licence";
  bodyLanguage: "zh" | "en" | "original";
  textLocale?: TextLocale;
  markdownAvailable: boolean;
  /** Parsed from the body HTML for the page's reading language; images carry original URLs (not signed proxies). */
  blocks: ExportBlock[];
  /** Whether the summary-only notice applies (no body is rendered). */
  summaryOnly: boolean;
  truncated: boolean;
  shownChars: number | null;
  totalChars: number | null;
  originalUrl: string | null;
  pageUrl: string;
  filenameBase: string;
  asciiBase: string;
}

export interface ReportCitationExport {
  itemId: string | null;
  title: string;
  summary: string | null;
  sourceName: string;
  sourceUrl: string | null;
  publishedAt: string | null;
}

export interface ReportSectionExport {
  label: string;
  summary: string | null;
  items: ReportCitationExport[];
}

export interface ReportExportData {
  type: "report";
  lang: SiteLang;
  kind: ReportKind;
  key: string;
  issueNo: number | null;
  title: string;
  textLocale?: TextLocale;
  windowStart: string;
  windowEnd: string;
  generatedAt: string;
  revision: number;
  lead: { title: string; leadParagraph: string } | null;
  overview: string | null;
  highlights: ReportCitationExport[];
  sections: ReportSectionExport[];
  flashes: ReportCitationExport[];
  metrics: {
    totalEvents: number | null;
    sourcesCount: number | null;
    firstPartyEvents: number | null;
    readingMinutes: number | null;
  };
  /** Cited items that were withdrawn/unavailable and therefore left out of the export. */
  omittedUnavailable: number;
  pageUrl: string;
  filenameBase: string;
  asciiBase: string;
}

export type ExportData = ItemExportData | ReportExportData;
