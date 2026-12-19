const CHINA_COUNTRY_CODES = new Set(["CN", "HK", "MO", "TW"]);

function normalizeLocaleTag(locale?: string | null): string {
  return String(locale ?? "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
}

/**
 * Returns `true` for Simplified or Traditional Chinese UI locales (`zh`, `zh-CN`, `zh-TW`,
 * `zh-HK`, `zh-MO`, `zh-Hans`, `zh-Hant`, etc.).
 */
export function isChineseLocale(locale?: string | null): boolean {
  const norm = normalizeLocaleTag(locale);
  return norm === "zh" || norm.startsWith("zh-");
}

/**
 * Returns `true` when the cloud-observed ISO 3166-1 alpha-2 country code belongs to China
 * (`CN`, `HK`, `MO`, `TW`).
 */
export function isChinaCountryCode(countryCode?: string | null): boolean {
  const upper = String(countryCode ?? "").trim().toUpperCase();
  return CHINA_COUNTRY_CODES.has(upper);
}

/**
 * Determines whether the 9-step mobile controlled-side anti-fraud quiz applies:
 * Simplified/Traditional Chinese locale OR cloud-observed China IP (`CN`/`HK`/`MO`/`TW`).
 */
export function requiresMobileAntiFraudQuiz(
  locale?: string | null,
  observedCountryCode?: string | null
): boolean {
  return isChineseLocale(locale) || isChinaCountryCode(observedCountryCode);
}
