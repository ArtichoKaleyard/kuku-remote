interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  isChinaCountryCode,
  isChineseLocale,
  requiresMobileAntiFraudQuiz,
} from "./mobileAntiFraudPolicy.ts";

describe("mobileAntiFraudPolicy locale & country scoping", () => {
  it("recognizes Simplified and Traditional Chinese locales", () => {
    for (const loc of [
      "zh",
      "zh-CN",
      "zh_CN",
      "zh-Hans",
      "zh-SG",
      "zh-TW",
      "zh_TW",
      "zh-HK",
      "zh-MO",
      "zh-Hant",
      "zh-Hant-TW",
    ]) {
      assert.equal(isChineseLocale(loc), true, `expected true for ${loc}`);
      assert.equal(requiresMobileAntiFraudQuiz(loc, "US"), true, `expected quiz for ${loc}+US`);
    }
  });

  it("recognizes China IP country codes (CN/HK/MO/TW) regardless of UI language", () => {
    for (const cc of ["CN", "cn", "HK", "hk", "MO", "TW"]) {
      assert.equal(isChinaCountryCode(cc), true, `expected China IP for ${cc}`);
      assert.equal(requiresMobileAntiFraudQuiz("en-US", cc), true, `expected quiz for en-US+${cc}`);
      assert.equal(requiresMobileAntiFraudQuiz("ja-JP", cc), true, `expected quiz for ja-JP+${cc}`);
    }
  });

  it("exempts non-Chinese users outside China IP", () => {
    assert.equal(isChineseLocale("en-US"), false);
    assert.equal(isChineseLocale("ja-JP"), false);
    assert.equal(isChineseLocale(null), false);
    assert.equal(isChineseLocale(""), false);

    assert.equal(isChinaCountryCode("US"), false);
    assert.equal(isChinaCountryCode("JP"), false);
    assert.equal(isChinaCountryCode("SG"), false);
    assert.equal(isChinaCountryCode(null), false);
    assert.equal(isChinaCountryCode(""), false);

    assert.equal(requiresMobileAntiFraudQuiz("en-US", "US"), false);
    assert.equal(requiresMobileAntiFraudQuiz("ja-JP", "JP"), false);
    assert.equal(requiresMobileAntiFraudQuiz("en-US", null), false);
    assert.equal(requiresMobileAntiFraudQuiz(undefined, undefined), false);
  });
});
