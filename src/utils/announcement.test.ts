import type { ClientAnnouncementItem } from "../types/remote";
import { getAnnouncementContent } from "./announcement.ts";

const testModule: string = "node:test";
const assertModule: string = "node:assert/strict";
const { test }: { test(name: string, fn: () => void): Promise<void> } = await import(testModule);
const { equal }: { equal(actual: unknown, expected: unknown): void } = await import(assertModule);

const notice: ClientAnnouncementItem = {
  id: "one", slug: "", kind: "text", product_scope: "kuku-remote",
  title_zh: "zh-title", title_en: "Notice", summary_zh: "zh-summary", summary_en: "Summary",
  body_text_zh: "zh-body", body_text_en: "", body_html_zh: "", body_html_en: "<b>HTML</b>",
  poster_image_url: "", target_url: "", canonical_web_url: "https://example.com/news",
  popup_on_launch: false, pinned: true, published_date: "", published_at_ms: 1_700_000_000_000,
};

await test("prefer same-language plain text, then another language without rendering HTML", () => {
  equal(getAnnouncementContent(notice, "en-US").body, "Summary");
  equal(getAnnouncementContent(notice, "zh-CN").body, "zh-body");
  const fallback = getAnnouncementContent({ ...notice, summary_en: "", title_en: "" }, "en-US");
  equal(fallback.body, "zh-body");
  equal(fallback.title, "zh-title");
});

await test("preserve the publishing date and tolerate invalid timestamps", () => {
  equal(getAnnouncementContent(notice, "en-US").date, "2023-11-14");
  equal(getAnnouncementContent({ ...notice, published_date: "2026-06-01" }, "en-US").date, "2026-06-01");
  for (const published_at_ms of [0, NaN, 1e18]) {
    equal(getAnnouncementContent({ ...notice, published_at_ms }, "en-US").date, "");
  }
});

await test("use only web links, falling back to canonical details for invalid destinations", () => {
  for (const target_url of ["file:///tmp/example", "javascript:void(0)", "//example.com", "https://user@example.com", " "]) {
    const result = getAnnouncementContent({ ...notice, target_url, poster_image_url: target_url }, "en-US");
    equal(result.webUrl, notice.canonical_web_url);
    equal(result.posterUrl, "");
  }
  const url = "https://example.com/issue?q=4";
  const result = getAnnouncementContent({ ...notice, target_url: url, poster_image_url: url }, "zh-CN");
  equal(result.webUrl, url);
  equal(result.posterUrl, url);
});
