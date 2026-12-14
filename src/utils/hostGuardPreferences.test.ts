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
  HOST_GUARD_HIDE_PAUSE_BTN_STORAGE_KEY,
  parseHideGuardPauseHostBtn,
  readHideGuardPauseHostBtn,
  writeHideGuardPauseHostBtn,
} from "./hostGuardPreferences.ts";

await describe("hostGuardPreferences hide Turn Off Host button", async () => {
  await it("defaults to hidden (true) unless explicitly set to 0 or false", () => {
    assert.equal(parseHideGuardPauseHostBtn(null), true);
    assert.equal(parseHideGuardPauseHostBtn(undefined), true);
    assert.equal(parseHideGuardPauseHostBtn(""), true);
    assert.equal(parseHideGuardPauseHostBtn("1"), true);
    assert.equal(parseHideGuardPauseHostBtn("true"), true);
    assert.equal(parseHideGuardPauseHostBtn("unexpected"), true);

    assert.equal(parseHideGuardPauseHostBtn("0"), false);
    assert.equal(parseHideGuardPauseHostBtn("false"), false);
    assert.equal(parseHideGuardPauseHostBtn(" FALSE "), false);
  });

  await it("round-trips through Storage defaulting to true", () => {
    const map = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };

    assert.equal(readHideGuardPauseHostBtn(mockStorage), true);

    writeHideGuardPauseHostBtn(false, mockStorage);
    assert.equal(map.get(HOST_GUARD_HIDE_PAUSE_BTN_STORAGE_KEY), "0");
    assert.equal(readHideGuardPauseHostBtn(mockStorage), false);

    writeHideGuardPauseHostBtn(true, mockStorage);
    assert.equal(map.get(HOST_GUARD_HIDE_PAUSE_BTN_STORAGE_KEY), "1");
    assert.equal(readHideGuardPauseHostBtn(mockStorage), true);
  });
});
