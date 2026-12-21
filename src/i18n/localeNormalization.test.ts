interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  AVAILABLE_LOCALES,
  CANONICAL_LOCALE_CODES,
  matchSupportedLocale,
  normalizeLocaleCode,
  resolveBrowserLocale,
} from "./localeUtils.ts";

describe("locale normalization (10-language canonical standard)", () => {
  it("keeps canonical locale list in exact required order", () => {
    const expected = ["en", "zh-CN", "zh-TW", "ja", "es", "de", "pt-BR", "ru", "ko", "fr"];
    assert.deepEqual([...CANONICAL_LOCALE_CODES], expected);
    assert.deepEqual(
      AVAILABLE_LOCALES.map((l) => l.code),
      expected
    );
  });

  it("matches all 10 canonical codes directly", () => {
    for (const code of CANONICAL_LOCALE_CODES) {
      assert.equal(matchSupportedLocale(code), code);
      assert.equal(normalizeLocaleCode(code), code);
    }
  });

  it("normalizes legacy and regional aliases case-insensitively with underscore handling", () => {
    const cases: Array<[string, string]> = [
      ["en-US", "en"],
      ["en-GB", "en"],
      ["en_AU", "en"],
      ["ja-JP", "ja"],
      ["ja_JP", "ja"],
      ["ko-KR", "ko"],
      ["ko_KR", "ko"],
      ["zh", "zh-CN"],
      ["zh-cn", "zh-CN"],
      ["zh-CN-x-test", "zh-CN"],
      ["zh-SG", "zh-CN"],
      ["zh-sg-x", "zh-CN"],
      ["zh-Hans", "zh-CN"],
      ["zh-Hans-CN", "zh-CN"],
      ["zh-Hans-SG", "zh-CN"],
      ["cn", "zh-CN"],
      ["zh-tw", "zh-TW"],
      ["zh-tw-x-test", "zh-TW"],
      ["zh-HK", "zh-TW"],
      ["zh-hk-hant", "zh-TW"],
      ["zh-MO", "zh-TW"],
      ["zh-mo-hant", "zh-TW"],
      ["zh-Hant", "zh-TW"],
      ["zh-Hant-TW", "zh-TW"],
      ["zh_Hant_HK", "zh-TW"],
      ["pt", "pt-BR"],
      ["pt-PT", "pt-BR"],
      ["pt_BR", "pt-BR"],
      ["es-MX", "es"],
      ["es-419", "es"],
      ["es-ES", "es"],
      ["de-AT", "de"],
      ["de-CH", "de"],
      ["fr-CA", "fr"],
      ["fr-BE", "fr"],
      ["ru-BY", "ru"],
      ["ru-RU", "ru"],
    ];
    for (const [input, expected] of cases) {
      assert.equal(matchSupportedLocale(input), expected, `matchSupportedLocale(${input})`);
      assert.equal(normalizeLocaleCode(input), expected, `normalizeLocaleCode(${input})`);
    }
  });

  it("returns null / falls back to en for unsupported or empty locales", () => {
    const unsupported: Array<string | null | undefined> = [
      "it",
      "it-IT",
      "hi",
      "hi-IN",
      "ar",
      "ar-SA",
      "tr",
      "vi",
      "th",
      "",
      "   ",
      null,
      undefined,
    ];
    for (const input of unsupported) {
      assert.equal(matchSupportedLocale(input), null, `matchSupportedLocale(${String(input)})`);
      assert.equal(normalizeLocaleCode(input), "en", `normalizeLocaleCode(${String(input)})`);
    }
  });

  it("resolves multi-candidate browser language lists in order", () => {
    assert.equal(resolveBrowserLocale(["it-IT", "hi-IN"]), "en");
    assert.equal(resolveBrowserLocale(["it-IT", "de-DE", "en"]), "de");
    assert.equal(resolveBrowserLocale(["zh-HK", "zh-CN"]), "zh-TW");
    assert.equal(resolveBrowserLocale(["ar-SA", "tr-TR"], "fr-CA"), "fr");
    assert.equal(resolveBrowserLocale([], "ja-JP"), "ja");
    assert.equal(resolveBrowserLocale(undefined, "pt-PT"), "pt-BR");
    assert.equal(resolveBrowserLocale([], "vi-VN"), "en");
  });
});
