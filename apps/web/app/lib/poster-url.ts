// Address of the full-article long poster on the API. Keeps the deployment prefix in one place and the
// language in the query so /en pages get an English poster (the same `?lang=en` the other OG images use).
import { publicPath } from "./public-path.ts";

export function longPosterPath(id: string, locale: "zh" | "en"): string {
  const base = publicPath(`/og/long-posters/${encodeURIComponent(id)}.png`);
  return locale === "en" ? `${base}?lang=en` : base;
}
