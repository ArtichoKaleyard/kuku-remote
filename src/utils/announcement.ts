import type { ClientAnnouncementItem } from "../types/remote";

// These values come from the public feed. In particular, never pass arbitrary
// schemes to the native URL opener or render the accompanying HTML.
function webLink(raw: string): string {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    // The plain-text notice is still useful without a link.
  }
  return "";
}

export function getAnnouncementContent(item: ClientAnnouncementItem, language: string) {
  const zh = language.toLowerCase().startsWith("zh");
  const title = zh ? item.title_zh || item.title_en : item.title_en || item.title_zh;
  const body = zh
    ? item.body_text_zh || item.summary_zh || item.body_text_en || item.summary_en
    : item.body_text_en || item.summary_en || item.body_text_zh || item.summary_zh;
  const published = new Date(item.published_at_ms);
  const date = item.published_date ||
    (item.published_at_ms > 0 && Number.isFinite(published.getTime()) ? published.toISOString().slice(0, 10) : "");
  return {
    title, body, date,
    webUrl: webLink(item.target_url) || webLink(item.canonical_web_url),
    posterUrl: webLink(item.poster_image_url),
  };
}
