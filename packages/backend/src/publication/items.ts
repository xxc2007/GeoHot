// Public read layer, item level. Every exit (site API, v1, RSS, MCP, sitemap) reads
// items through these functions; visibility, release gate and body licences are applied here.
import type { CategoryKey, ChannelKey } from "@aihot/contracts/taxonomy";
import { CJK_COPY_PATTERN, LABEL_ONLY_COPY_PATTERN, hasChineseCopy, isLabelOnlyCopy } from "@aihot/contracts/copy";
import type { FeedItemSummary, ItemSummary, MediaView, SiteLang, SourceKind, XPostView } from "@aihot/contracts/site";
import { sql } from "../db.ts";
import { proxiedImage, proxiedImageSet } from "../media/imgproxy.ts";
import { workflowReadyCondition } from "./readiness.ts";
import { englishReadyBaseCondition, englishReadyCondition } from "./readiness-en.ts";
import { englishPolicy, englishTextMode, tagLabelEn, textLocaleOf } from "./english-policy.ts";
import { displayTags } from "./rules.ts";
import { sourceNameFor } from "./source-name.ts";

export interface ItemRow {
  id: string;
  revision: number;
  title: string;
  original_title: string | null;
  summary: string | null;
  reason: string | null;
  category: string | null;
  tags: string[];
  score: number | null;
  selected: boolean;
  channel: "news" | "x";
  url: string;
  published_at: Date | null;
  discovered_at: Date;
  timeline_at: Date;
  /** Reading-group anchor for a selected item (timeline_at otherwise). */
  sort_at: Date;
  first_party: boolean;
  visibility: string;
  body_mode: "full" | "summary";
  syndicate: boolean;
  indexable: boolean;
  visible_after: Date | null;
  fact_id: number | null;
  story_id: number | null;
  source_id: string;
  source_name: string;
  source_kind: SourceKind;
  /** Participation mode of the source now (editorial, hot_signal, isolated). */
  source_mode: string;
  source_icon: string | null;
  x_post: Record<string, any> | null;
  author: string | null;
  language: string | null;
  /** SQL-bounded media slice (see `ITEM_COLUMNS`): the card's video stills, never the whole JSONB column. */
  media: unknown;
  story_public_id: string | null;
  story_title: string | null;
  /** 事件标题的英文版；`lang=en` 时优先。 */
  story_title_en: string | null;
  /** 英文读取层（迁移 0128）：这些列可空，缺英文时由 `lang` 投影决定是否回退中文。 */
  title_en: string | null;
  summary_en: string | null;
  reason_en: string | null;
  source_name_en: string | null;
  english_source_revision: number | null;
  en_body_html: string | null;
  en_body_text: string | null;
  en_body_complete: boolean | null;
  en_body_revision: number | null;
  zh_text: string | null;
  /** Chinese translation of the post an X post quotes. */
  quoted_zh: string | null;
  /** English translation of the quoted post (0128 `quote_translations_en`); `/en` reads this first. */
  quoted_en: string | null;
}

/**
 * Columns every item listing selects. Internal judgement details never leave this layer.
 *
 * `media` is bounded on the SQL side: only the video stills a card may borrow (at most three
 * `kind: "video"` entries that carry a poster), sliced out of `articles.media` — a listing row never
 * drags the whole JSONB column, whose full body only the detail read selects. Whether a poster is
 * proxyable is a JS-side question; `cardMedia` re-checks what SQL cannot sign.
 */
export const ITEM_COLUMNS = sql`
  p.article_id AS id, p.revision, p.title, p.original_title, p.summary, p.reason, p.category, p.tags, p.score,
  p.selected, p.channel, p.url, p.published_at, p.discovered_at, p.timeline_at, p.sort_at, p.first_party, p.visibility,
  p.body_mode, p.syndicate, p.indexable, p.visible_after, p.fact_id, p.story_id,
  s.id AS source_id, s.name AS source_name, s.kind AS source_kind, s.participation_mode AS source_mode, s.icon_url AS source_icon,
  a.x_post, a.author, a.language,
  (SELECT jsonb_agg(m ORDER BY ord) FROM (
    SELECT m, ord FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.media) = 'array' THEN a.media END) WITH ORDINALITY AS t(m, ord)
    WHERE m->>'kind' = 'video' AND m->>'poster' IS NOT NULL
    ORDER BY ord LIMIT 3
  ) slice) AS media,
  st.public_id::text AS story_public_id, st.title AS story_title, st.title_en AS story_title_en,
  p.title_en, p.summary_en, p.reason_en, p.english_source_revision, s.name_en AS source_name_en,
  tr_en.body_html AS en_body_html, tr_en.body_text AS en_body_text, tr_en.complete AS en_body_complete,
  tr_en.revision AS en_body_revision,
  CASE WHEN p.channel = 'x' THEN tr.body_text END AS zh_text, qt.text_zh AS quoted_zh, qte.text_en AS quoted_en`;

/** Public API listings never render article bodies, X media or story metadata. */
export type ApiItemRow = Pick<ItemRow, "id" | "title" | "original_title" | "summary" | "source_name" | "url" | "published_at" | "discovered_at" | "category" | "score" | "selected" | "reason">
  & Partial<Pick<ItemRow, "revision" | "title_en" | "summary_en" | "reason_en" | "source_name_en" | "english_source_revision">>;
export const API_ITEM_COLUMNS = sql`
  p.article_id AS id, p.title, p.original_title, p.summary, s.name AS source_name, s.name_en AS source_name_en, p.url,
  p.published_at, p.discovered_at, p.category, p.score, p.selected, p.reason,
  p.revision, p.title_en, p.summary_en, p.reason_en, p.english_source_revision`;
export const API_ITEM_FROM = sql`FROM publications p JOIN sources s ON s.id = p.source_id`;

/** A translation of an older revision is left out: the original changed after it (the worker translates it again). */
/**
 * The joins every item listing adds on top of `publications p`. Kept separately from {@link ITEM_FROM}
 * so a caller that already computed a page of ids (the topic page) can put that page first —
 * `FROM page JOIN publications p … ${ITEM_JOINS}` — instead of `WHERE p.article_id IN (page)`, which
 * lets the planner hash the whole 133k-row table and only then ask which 20 ids it needed.
 */
export const ITEM_JOINS = sql`
  JOIN sources s ON s.id = p.source_id
  JOIN articles a ON a.id = p.article_id
  LEFT JOIN stories st ON st.id = p.story_id AND st.merged_into IS NULL
  LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh' AND tr.revision >= a.revision
  LEFT JOIN translations tr_en ON tr_en.article_id = p.article_id AND tr_en.lang = 'en' AND tr_en.revision >= a.revision
  LEFT JOIN quote_translations qt ON p.channel = 'x' AND qt.tweet_id = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)')
  LEFT JOIN quote_translations_en qte ON p.channel = 'x' AND qte.tweet_id = substring(a.x_post->'quoted'->>'url' from '/status/([0-9]+)')`;

export const ITEM_FROM = sql`FROM publications p ${ITEM_JOINS}`;

/**
 * The Chinese-copy gate, written once (2026-10-02: 351 legacy rows built by an echoing brain stub showed
 * up in /all exactly that way). A title without a single CJK character means no Chinese copy exists for
 * that item yet, and a Chinese site cannot hand readers a card whose title and summary are the English
 * source text. The item keeps its page and its row; it simply waits in the back office until someone
 * writes the Chinese, then it lists itself.
 *
 * The character class lives in `@aihot/contracts/copy` (`CJK_COPY_PATTERN`, and `hasChineseCopy` for a
 * row already in memory): the web route that says "还没有中文稿" and the operator scripts ask the same
 * question, and this file was one of six places that spelled the class out by hand.
 */
export function chineseCopyCondition() {
  // 一个汉字都没有的标题不算中文稿；整行只有 `summary_zh:` 这类标签的也不算 —— 后者以前能进列表、
  // RSS、搜索与站点地图，点进详情页却是 404（同一个问题，四处各答一次）。
  return sql`p.title ~ ${CJK_COPY_PATTERN}
    AND btrim(p.title) !~ ${LABEL_ONLY_COPY_PATTERN}
    AND (p.summary IS NULL OR btrim(p.summary) !~ ${LABEL_ONLY_COPY_PATTERN})`;
}

/**
 * 英文文案的采用条件，与 {@link chineseCopyCondition} 并列但**互不替代**：
 * 英文标题、英文摘要都非空，且英文是在当前 `publications.revision` 上写的。
 * `english_at` 只审计，不参与判断（迁移 0128 的注释）。中文门的每一处调用都原样保留。
 */
export function englishCopyCondition() {
  return sql`nullif(btrim(p.title_en), '') IS NOT NULL
    AND nullif(btrim(p.summary_en), '') IS NOT NULL
    AND p.english_source_revision = p.revision`;
}
/**
 * The release gate, spelled once: a selected item reaches the public only once `visible_after` has
 * passed (~180 s after it met the selection conditions, so a grouping decision can settle first).
 * `visible_after IS NULL` never releases a selected row — the same three-valued logic the SQL has
 * always had. The row-level twin is `rules.isReleased`, used where a page reads one item instead of
 * a list. `releasedCondition` is the list exit (release + workflow readiness together); the detail
 * page's lighter gate reuses this fragment without the readiness half (a restricted page may open
 * while verification is still running).
 */
export function releaseGateCondition(now: Date) {
  return sql`(NOT p.selected OR p.visible_after <= ${now})`;
}
/**
 * 精选语境里的放行条件：调用处已经要求 `p.selected`，`NOT p.selected OR visible_after <= now`
 * 因此等价于 `visible_after <= now`。分开写不是为了另一种语义，是为了让**部分索引的谓词可证明**：
 * `publications_selected_gate_idx`（0131）的谓词带 `selected`，规划器只有在查询里看到
 * `selected AND visible_after <= $1` 时才认得出这条索引；带着 OR 的写法会退回旧索引逐行回表。
 * 2026-11-23：/topics/<slug> 的 16–27 秒里，前半段正是这条 OR 让门扫回表 1.6 万行。
 */
export function selectedReleaseGateCondition(now: Date) {
  return sql`p.visible_after <= ${now}`;
}
/**
 * @param selected 已经由调用处要求 `p.selected` 时传 true，放行条件用等价的化简式（见上）。
 * @param perRowProbe 分页读传 true：readiness 探针逐行执行，配合索引顺序让 LIMIT 提前收工
 *   （见 `workflowReadyCondition` 的说明）；整表计数/导出必须留在 false，否则哈希连接才是对的。
 */
export function releasedCondition(now: Date, selected = false, perRowProbe = false) {
  return sql`${selected ? selectedReleaseGateCondition(now) : releaseGateCondition(now)} AND ${workflowReadyCondition(perRowProbe)}`;
}

/**
 * 英文成员门的两种语义，只由环境变量决定（`english-policy.ts`）：
 *  · `fallback`：不追加任何门，/en 与今天同一批（有中文回退）；
 *  · `strict + parity`：与中文名单同集，再要求英文文案当前（只换文字、不换成员）；
 *  · `strict + english`：/en 单独服务英文源条目——公开、已放行、英文正文就绪，
 *    **不要求中文译文**（`readiness-en.ts` 的第二条成员门）。
 * zh 分支永远是原来的 chineseCopyCondition + workflowReadyCondition，一个字符不变。
 */
function englishListGate(now: Date, selected: boolean, perRowProbe = false) {
  if (englishTextMode() !== "strict") return null;
  const selectedClause = selected ? sql`p.selected AND` : sql``;
  const release = selected ? selectedReleaseGateCondition(now) : releaseGateCondition(now);
  const { membership } = englishPolicy();
  if (membership === "english") {
    return sql`p.visibility = 'public' AND ${selectedClause} ${release} AND ${englishReadyCondition(now, selected)}`;
  }
  return sql`p.visibility = 'public' AND ${selectedClause} ${releasedCondition(now, selected, perRowProbe)} AND ${chineseCopyCondition()} AND ${englishCopyCondition()}`;
}

/**
 * Listed items: public, released, and with a Chinese title. See {@link chineseCopyCondition} and
 * {@link releasedCondition}. `lang='en'` applies the deploy-time English membership policy above.
 *
 * `perRowProbe` 只给「按 timeline 顺序翻页」的调用（/api/site/pool 的 page CTE）传 true：它把
 * readiness 探针钉成逐行，规划器才能沿 0132 的 covering 索引走、取满 40 条就停；计数与全量导出
 * 仍用默认的哈希连接。
 */
export function listedCondition(now: Date, lang: SiteLang = "zh", perRowProbe = false) {
  const english = lang === "en" ? englishListGate(now, false, perRowProbe) : null;
  if (english) return english;
  return sql`p.visibility = 'public' AND ${releasedCondition(now, false, perRowProbe)} AND ${chineseCopyCondition()}`;
}

/**
 * Selected set as shown on the home timeline, v1 selected mode and RSS. The Chinese-copy gate is part of
 * it, not only of /all: an English card on the front page is the same defect the pool was fixed for
 * (2026-10-02 left 11 released selected items with no CJK character listing on the home timeline while
 * /all hid them).
 */
export function selectedCondition(now: Date, lang: SiteLang = "zh") {
  // 精选与首页只放「走完全流程」的那一条：适用采集、筛选、当前版分析、完整正文、适用译文与媒体
  // 准备都落定。2026-11-05 我曾为了让「精选」当天不为空，在这里给「来源不提供全文」的摘要条目开了
  // 一个口子；站长当天指出这违反 AGENTS.md 的「完整读者内容强制规则」——读者面看到的每一条都必须
  // 经过完整工作流。口子已收回，空着就空着：那是链路还没追上，不是门该放宽。
  const english = lang === "en" ? englishListGate(now, true) : null;
  if (english) return english;
  return sql`p.visibility = 'public' AND p.selected AND ${selectedReleaseGateCondition(now)} AND ${chineseCopyCondition()} AND ${workflowReadyCondition()}`;
}

/**
 * 还在发布门后面的行，将来过闸时要满足的成员条件（不含 visible_after 判定本身）。
 * 时间线/主题计数用它回答「下一批什么时候出现」，必须与 `lang` 下真正的名单门同口径，
 * 否则页面会为一个永远不会如期出现的数字刷新。
 */
export function pendingReadyCondition(lang: SiteLang = "zh") {
  if (lang === "en" && englishTextMode() === "strict") {
    if (englishPolicy().membership === "english") return englishReadyBaseCondition();
    return sql`${workflowReadyCondition()} AND ${chineseCopyCondition()} AND ${englishCopyCondition()}`;
  }
  return sql`${workflowReadyCondition()} AND ${chineseCopyCondition()}`;
}

export function channelCondition(channel: ChannelKey | null | undefined) {
  if (!channel || channel === "all") return sql``;
  return sql`AND p.channel = ${channel}`;
}

/**
 * One category, exactly one column value. Until 2026-10-03 the public API and RSS published `comment` as
 * `fieldwork` (the two shared a section and one public bucket); both keys were removed from the vocabulary
 * by the owner's request, so the special case is gone with them.
 */
export function categoryCondition(category: CategoryKey | null | undefined) {
  if (!category) return sql``;
  return sql`AND p.category = ${category}`;
}

export function tagCondition(tag: string | null | undefined) {
  if (!tag) return sql``;
  return sql`AND p.tags @> ${[tag]}::text[]`;
}

/**
 * A topic filter. `null`/`undefined` is "no topic asked for"; an empty list is "this topic has no tags",
 * which must show nothing — it used to show everything, so a tag-less topic answered its list page with
 * the whole pool while the topic page itself (`topics.ts`) answered zero.
 */
export function topicCondition(topicTags: string[] | null | undefined) {
  if (topicTags === null || topicTags === undefined) return sql``;
  if (topicTags.length === 0) return sql`AND false`;
  return sql`AND p.tags && ${topicTags}::text[]`;
}

function mediaView(m: Record<string, any>, mode: "card" | "thumb" | "full" = "thumb", responsive = false): MediaView | null {
  const url = proxiedImage(m.url, mode);
  if (!url) return null;
  return {
    kind: m.kind === "video" ? "video" : "image",
    url,
    ...(responsive && mode !== "full" ? { fullUrl: proxiedImage(m.url, "full")! } : {}),
    ...(responsive && proxiedImageSet(m.poster ?? m.url, mode === "full" ? "body" : "card") ? { srcSet: proxiedImageSet(m.poster ?? m.url, mode === "full" ? "body" : "card")! } : {}),
    width: typeof m.width === "number" ? m.width : null,
    height: typeof m.height === "number" ? m.height : null,
    alt: m.alt ?? null,
    poster: m.poster ? proxiedImage(m.poster, mode === "card" ? "card" : "thumb") : null,
  };
}

/**
 * The one picture a video source lends: the still the platform itself uses for that video. Only a
 * `kind: "video"` entry with a poster qualifies — the watch address is not an image, and a text source's
 * photographs stay where they are, because this site republishes summaries rather than pictures.
 */
export function videoMedia(media: unknown): MediaView[] {
  const out: MediaView[] = [];
  for (const raw of Array.isArray(media) ? media : []) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    if (m.kind !== "video" || typeof m.poster !== "string" || typeof m.url !== "string") continue;
    const poster = proxiedImage(m.poster, "full");
    if (!poster) continue;
    const set = proxiedImageSet(m.poster, "body");
    out.push({
      kind: "video",
      url: m.url,
      poster,
      ...(set ? { srcSet: set } : {}),
      width: typeof m.width === "number" ? m.width : null,
      height: typeof m.height === "number" ? m.height : null,
      alt: typeof m.alt === "string" ? m.alt : null,
    });
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * The card-tier twin of {@link videoMedia}: the same licence — only a video source's own still, at most
 * three — but sized for a list row, with a thumb poster and srcSet plus the full frame for a lightbox.
 * The row arrives as the SQL-side slice, so what is re-checked here is what SQL cannot know: that the
 * poster is proxyable at all. `url` is the still, not the watch address — that is not an image, and a
 * lightbox (or the pre-read warm-up) pointed at it would 502.
 */
export function cardMedia(media: unknown): MediaView[] {
  const out: MediaView[] = [];
  for (const raw of Array.isArray(media) ? media : []) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    if (m.kind !== "video" || typeof m.poster !== "string") continue;
    // mediaView mints every signed URL from `url`; handing it the poster keeps the whole view an image.
    const view = mediaView({ ...m, url: m.poster }, "thumb", true);
    if (!view) continue;
    out.push(view);
    if (out.length >= 3) break;
  }
  return out;
}

export function xView(row: Pick<ItemRow, "x_post" | "zh_text"> & Partial<Pick<ItemRow, "quoted_zh" | "quoted_en">>, compact = false, responsive = compact, lang: SiteLang = "zh"): XPostView | null {
  const x = row.x_post;
  if (!x) return null;
  // 引用译文与正文译文同样是读取投影：/en 先读 quote_translations_en（迁移 0128 的英文层），
  // 只有在允许回退的模式（ENGLISH_TEXT=fallback）才借用中文译文，并用 translationLocale 标出这是回退；
  // strict 下不把中文译文当作英文页的引用译文。
  const quotedRaw = x.quoted && typeof x.quoted === "object" ? x.quoted : null;
  // 英文页只拿英文引用译文，中文原文/中文译文都不落在英文响应里；原文本身带中文且没有英文译文时整段引用不出现。
  const quotedOriginalRaw = String(quotedRaw?.text ?? "");
  const quotedOriginal = lang === "en" && hasChineseCopy(quotedOriginalRaw) ? "" : quotedOriginalRaw;
  const quotedEn = row.quoted_en?.trim() && !hasChineseCopy(row.quoted_en) ? row.quoted_en : null;
  const quotedTranslation = quotedRaw
    ? (lang === "en" ? (quotedEn ?? null) : row.quoted_zh)
    : null;
  const quotedShown = quotedTranslation && quotedTranslation.trim() !== quotedOriginal.trim() ? quotedTranslation : null;
  const quoted = quotedRaw && (lang !== "en" || quotedOriginal || quotedShown)
    ? {
      authorName: String(quotedRaw.authorName ?? ""), handle: String(quotedRaw.handle ?? ""), text: quotedOriginal, url: String(quotedRaw.url ?? ""),
      translation: quotedShown,
      ...(lang === "en" && quotedShown ? { translationLocale: "en" as const } : {}),
    }
    : null;
  const media = ((x.media ?? []) as Array<Record<string, any>>)
    .map((raw) => ({ raw, view: mediaView(raw, compact || !responsive ? "thumb" : "full", responsive) }))
    .filter((entry): entry is { raw: Record<string, any>; view: MediaView } => entry.view !== null);
  const textRaw = String(x.text ?? "");
  // 英文页不把中文帖子正文/中文译文当英文内容发；英文内容由详情页 body.en 提供。
  const text = lang === "en" && hasChineseCopy(textRaw) ? "" : textRaw;
  return {
    authorName: String(x.authorName ?? x.handle ?? ""),
    handle: String(x.handle ?? ""),
    avatarUrl: proxiedImage(x.avatarUrl, "avatar"),
    ...(responsive && proxiedImageSet(x.avatarUrl, "avatar") ? { avatarSrcSet: proxiedImageSet(x.avatarUrl, "avatar")! } : {}),
    text,
    translation: lang === "en" ? null : (row.zh_text && row.zh_text.trim() !== textRaw.trim() ? row.zh_text : null),
    quoted,
    // A multi-image list grid is 112 CSS px wide; one image can be 240 px. Keep 3x pixels for both.
    // Detail retains full media for the lightbox; srcSet bounds the displayed image.
    media: media.map(({ raw, view }) => compact && media.length > 1 ? mediaView(raw, "card", responsive)! : view),
  };
}

export function toItemSummary(row: ItemRow, lang: SiteLang = "zh"): ItemSummary {
  const x = row.channel === "x" ? xView(row, true, true, lang) : null;
  // 英文投影：标题/摘要优先英文列，缺英文时回退原文/中文（`fallback` 模式的行为，与今天 /en 一致）；
  // 推荐理由不回退中文（英文页不夹中文理由）；标签与信源名同理，未知标签原样保留。
  const en = lang === "en";
  const englishFresh = row.english_source_revision === row.revision;
  const englishTitle = en && englishFresh && row.title_en?.trim() && !isLabelOnlyCopy(row.title_en) && !hasChineseCopy(row.title_en) ? row.title_en.trim() : null;
  const englishOriginalTitle = en && row.original_title?.trim() && !hasChineseCopy(row.original_title) ? row.original_title.trim() : null;
  const zhTitle = isLabelOnlyCopy(row.title) ? (row.original_title ?? row.title) : row.title;
  // 英文投影严格不落到中文：有英文稿用英文稿，其次用本身为英文的信源原题，否则留空（由详情页/列表门过滤）。
  const title = en ? (englishTitle ?? englishOriginalTitle ?? "") : zhTitle;
  const englishSummary = en && englishFresh && row.summary_en?.trim() && !isLabelOnlyCopy(row.summary_en) && !hasChineseCopy(row.summary_en) ? row.summary_en.trim() : null;
  const zhSummary = isLabelOnlyCopy(row.summary) ? null : row.summary;
  const summary = en ? englishSummary : zhSummary;
  const sourceName = sourceNameFor(lang, row.source_name, row.source_name_en, row.url);
  const tags = en ? displayTags(row.tags).map(tagLabelEn).filter((t) => !hasChineseCopy(t)) : displayTags(row.tags);
  return {
    id: row.id,
    revision: row.revision,
    // A row written before the 10-03 guard (`editorial/writing.ts`, which refuses such answers now) can
    // carry the machine's own label as its headline: `title_zh:` with nothing after it — 446 rows of them
    // in the dev corpus. The item page says "以下标题与提要是原文" when there is no Chinese draft, so print
    // the source's own title rather than the label, and no phantom 摘要 either.
    title,
    originalTitle: en ? englishOriginalTitle : row.original_title,
    summary,
    reason: en ? (row.selected && englishFresh && row.reason_en?.trim() && !hasChineseCopy(row.reason_en) ? row.reason_en.trim() : null) : (row.selected ? row.reason : null),
    source: {
      id: row.source_id,
      name: sourceName,
      kind: row.source_kind,
      firstParty: row.first_party,
      iconUrl: proxiedImage(row.source_icon, "avatar"),
      ...(proxiedImageSet(row.source_icon, "avatar") ? { iconSrcSet: proxiedImageSet(row.source_icon, "avatar")! } : {}),
      nameLocale: lang === "en" ? "en" : "zh",
    },
    links: { aihot: `/items/${row.id}`, original: row.url },
    publishedAt: row.published_at?.toISOString() ?? null,
    discoveredAt: row.discovered_at.toISOString(),
    timelineAt: row.timeline_at.toISOString(),
    category: (row.category as CategoryKey | null) ?? null,
    tags,
    score: row.score === null ? null : Math.round(Number(row.score)),
    selected: row.selected,
    channel: row.channel,
    story: row.story_public_id && (en ? !!(row.story_title_en?.trim() && !hasChineseCopy(row.story_title_en)) : true)
      ? {
        publicId: row.story_public_id,
        title: (en ? row.story_title_en!.trim() : row.story_title) ?? "",
      }
      : null,
    x,
    textLocale: textLocaleOf(title, summary),
  };
}

/**
 * Project the shared public article into the exact fields a site card renders. `originalTitle` rides
 * along (toItemSummary already read it from the same row): English list cards prefer the source's own
 * headline, and no extra query is needed to hand it to them.
 */
export function toFeedItemSummary(row: ItemRow, lang: SiteLang = "zh"): FeedItemSummary {
  const item = toItemSummary(row, lang);
  return {
    id: item.id, title: item.title, originalTitle: item.originalTitle, summary: item.summary, reason: item.reason,
    source: { name: item.source.name, ...(item.source.nameLocale ? { nameLocale: item.source.nameLocale } : {}) },
    publishedAt: item.publishedAt, timelineAt: item.timelineAt,
    category: item.category, tags: item.tags, score: item.score, selected: item.selected, channel: item.channel,
    textLocale: item.textLocale,
    // Only a news row lends stills here; an X post's media already sits in x.media and would render twice.
    ...(row.channel === "x" ? null : { media: cardMedia(row.media) }),
    x: item.x ? {
      authorName: item.x.authorName, handle: item.x.handle, avatarUrl: item.x.avatarUrl,
      ...(item.x.avatarSrcSet ? { avatarSrcSet: item.x.avatarSrcSet } : {}), media: item.x.media,
      quoted: item.x.quoted ? { authorName: item.x.quoted.authorName, handle: item.x.quoted.handle, text: item.x.quoted.text, translation: item.x.quoted.translation, ...(item.x.quoted.translationLocale ? { translationLocale: item.x.quoted.translationLocale } : {}) } : null,
    } : null,
  };
}
