// Public vocabularies shared by the website, the API and the worker. The categories themselves belong to
// the industry pack (industry/taxonomy.ts); their keys are external identities (URLs, API, RSS).
import { CATEGORIES } from "@aihot/industry/taxonomy";

export type CategoryKey = (typeof CATEGORIES)[number]["key"];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key) as unknown as readonly [CategoryKey, ...CategoryKey[]];

/** Website tab labels. */
export const CATEGORY_LABELS = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label])) as Record<CategoryKey, string>;

/** English tab/feed labels, one per category key. Used by English feeds, share cards and exports. */
export const CATEGORY_LABELS_EN: Record<CategoryKey, string> = {
  physical: "Physical geography",
  human: "Human geography",
  regional: "Regional geography",
  geopolitics: "Political geography",
  histgeo: "Historical geography",
  frontier: "Frontier research",
  geotech: "GIS",
};

export function categoryLabelFor(lang: "zh" | "en", key: CategoryKey | null | undefined): string {
  if (!key) return "";
  return lang === "en" ? CATEGORY_LABELS_EN[key] : CATEGORY_LABELS[key];
}

/** The public API, RSS and MCP use the same categories as the website. */
export const PUBLIC_API_CATEGORY_KEYS = CATEGORY_KEYS;
export type PublicApiCategoryKey = CategoryKey;

export function toPublicApiCategory(category: string | null): PublicApiCategoryKey | null {
  return isCategoryKey(category) ? category : null;
}

export function isCategoryKey(value: unknown): value is CategoryKey {
  return typeof value === "string" && (CATEGORY_KEYS as readonly string[]).includes(value);
}

export const CHANNEL_KEYS = ["all", "news", "x"] as const;
export type ChannelKey = (typeof CHANNEL_KEYS)[number];

// `firstParty` was a channel key until 2026-10-04 晚: the owner asked for the「一手」chip to go ("有点多余了"),
// and the row now renders 全部 + the seven categories only. The key is deliberately *removed* rather than just
// hidden: the filter row derives its chips from this list, and a key nothing offers is a key nothing can be
// tested against. Old links carrying `?channel=firstParty` land on the unfiltered list (the routes coerce an
// unrecognised channel to "all", `isChannelKey` above) — those pages stay reachable, they just stop filtering.
export const CHANNEL_LABELS: Record<ChannelKey, string> = {
  all: "全部",
  news: "资讯",
  x: "X",
};

export function isChannelKey(value: unknown): value is ChannelKey {
  return typeof value === "string" && (CHANNEL_KEYS as readonly string[]).includes(value);
}

export const LEADERBOARD_PUBLIC_BOARDS = ["overall", "coding", "reasoning", "knowledge", "professional"] as const;
export type LeaderboardBoardKey = (typeof LEADERBOARD_PUBLIC_BOARDS)[number];

export const LEADERBOARD_BOARD_LABELS: Record<LeaderboardBoardKey, string> = {
  overall: "综合",
  coding: "编程",
  reasoning: "推理",
  knowledge: "知识",
  professional: "专业办公",
};

/** Article ids. Also the local-data import validation pattern. */
export const ARTICLE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
