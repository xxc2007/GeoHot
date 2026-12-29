// 本地快照（浏览记录/收藏/已读）里的标题、摘要与来源是在中文页或旧版本存下的文本。
// 英文界面不把中文快照直接印出来：含中文的字段在 en 下换成中性英文或留空；中文页保持原样。
import { hasChineseCopy } from "@aihot/contracts/copy";
import type { Locale } from "./i18n";

export const SNAPSHOT_CHINESE_TITLE_EN = "Chinese-language item";

export function isChineseSnapshot(value: string | null | undefined, locale: Locale): boolean {
  return locale === "en" && !!value && hasChineseCopy(value);
}

export function snapshotText(value: string | null | undefined, locale: Locale, fallback = ""): string {
  if (!value) return "";
  return isChineseSnapshot(value, locale) ? fallback : value;
}
