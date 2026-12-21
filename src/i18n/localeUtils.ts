export type TextDirection = "ltr" | "rtl";

export interface LocaleMeta {
  code: string;
  name: string;
  nativeName: string;
  androidLocale: string;
  dir: TextDirection;
  fallback?: string;
}

export const ROOT_FALLBACK_LANGUAGE = "en";

export const CANONICAL_LOCALE_CODES = [
  "en",
  "zh-CN",
  "zh-TW",
  "ja",
  "es",
  "de",
  "pt-BR",
  "ru",
  "ko",
  "fr",
] as const;

export const AVAILABLE_LOCALES: LocaleMeta[] = [
  { code: "en", name: "English", nativeName: "English", androidLocale: "en-US", dir: "ltr" },
  {
    code: "zh-CN",
    name: "Chinese (Simplified)",
    nativeName: "简体中文",
    androidLocale: "zh-CN",
    dir: "ltr",
  },
  {
    code: "zh-TW",
    name: "Chinese (Traditional)",
    nativeName: "繁體中文",
    androidLocale: "zh-TW",
    dir: "ltr",
    fallback: "en",
  },
  {
    code: "ja",
    name: "Japanese",
    nativeName: "日本語",
    androidLocale: "ja-JP",
    dir: "ltr",
    fallback: "en",
  },
  {
    code: "es",
    name: "Spanish",
    nativeName: "Español",
    androidLocale: "es-ES",
    dir: "ltr",
    fallback: "en",
  },
  {
    code: "de",
    name: "German",
    nativeName: "Deutsch",
    androidLocale: "de-DE",
    dir: "ltr",
    fallback: "en",
  },
  {
    code: "pt-BR",
    name: "Portuguese (Brazil)",
    nativeName: "Português (Brasil)",
    androidLocale: "pt-BR",
    dir: "ltr",
    fallback: "en",
  },
  {
    code: "ru",
    name: "Russian",
    nativeName: "Русский",
    androidLocale: "ru-RU",
    dir: "ltr",
    fallback: "en",
  },
  {
    code: "ko",
    name: "Korean",
    nativeName: "한국어",
    androidLocale: "ko-KR",
    dir: "ltr",
    fallback: "en",
  },
  {
    code: "fr",
    name: "French",
    nativeName: "Français",
    androidLocale: "fr-FR",
    dir: "ltr",
    fallback: "en",
  },
];

/**
 * Matches a BCP-47 / legacy locale string against the canonical 10 supported locales.
 * Returns `null` when the input is empty or unsupported.
 */
export function matchSupportedLocale(raw?: string | null): string | null {
  const lower = (raw ?? "").trim().replace(/_/g, "-").toLowerCase();
  if (!lower) return null;

  if (
    lower === "zh-tw" ||
    lower.startsWith("zh-tw-") ||
    lower === "zh-hk" ||
    lower.startsWith("zh-hk-") ||
    lower === "zh-mo" ||
    lower.startsWith("zh-mo-") ||
    lower === "zh-hant" ||
    lower.startsWith("zh-hant-")
  ) {
    return "zh-TW";
  }

  if (
    lower === "zh" ||
    lower === "cn" ||
    lower === "zh-cn" ||
    lower.startsWith("zh-cn-") ||
    lower === "zh-sg" ||
    lower.startsWith("zh-sg-") ||
    lower === "zh-hans" ||
    lower.startsWith("zh-hans-")
  ) {
    return "zh-CN";
  }

  if (lower === "ja" || lower.startsWith("ja-")) return "ja";
  if (lower === "es" || lower.startsWith("es-")) return "es";
  if (lower === "de" || lower.startsWith("de-")) return "de";
  if (lower === "pt" || lower.startsWith("pt-")) return "pt-BR";
  if (lower === "ru" || lower.startsWith("ru-")) return "ru";
  if (lower === "ko" || lower.startsWith("ko-")) return "ko";
  if (lower === "fr" || lower.startsWith("fr-")) return "fr";
  if (lower === "en" || lower.startsWith("en-")) return "en";

  return null;
}

/**
 * Normalizes any locale string into one of the canonical 10 supported codes,
 * strictly falling back to `"en"` for unsupported/unknown/empty values.
 */
export function normalizeLocaleCode(raw?: string | null): string {
  return matchSupportedLocale(raw) ?? ROOT_FALLBACK_LANGUAGE;
}

/**
 * Iterates ALL browser language candidates in priority order and returns the first
 * supported canonical locale code, or `"en"` if none match.
 */
export function resolveBrowserLocale(
  candidates?: ReadonlyArray<string | null | undefined>,
  fallbackLanguage?: string | null
): string {
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      const matched = matchSupportedLocale(candidate);
      if (matched) return matched;
    }
  }
  const matchedFallback = matchSupportedLocale(fallbackLanguage);
  return matchedFallback ?? ROOT_FALLBACK_LANGUAGE;
}

export function detectHostSystemLocale(): string {
  if (typeof navigator === "undefined") return ROOT_FALLBACK_LANGUAGE;
  return resolveBrowserLocale(
    Array.isArray(navigator.languages) ? navigator.languages : undefined,
    navigator.language
  );
}
