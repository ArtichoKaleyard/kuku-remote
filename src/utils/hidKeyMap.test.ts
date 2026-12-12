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
  adaptHidForTargetDesktop,
  modifierBitForDomCode,
  normalizeModifiersForKeyUp,
  reconcileStaleHeldModifiers,
} from "./hidKeyMap.ts";

describe("hidKeyMap modifier reconciliation & anti-sticky guards", () => {
  it("evicts stale AltLeft when KeyF arrives with alt=false (Windows -> macOS lost/raced Alt keyup)", () => {
    const held = new Map<string, number>([["AltLeft", 0xe2]]);
    const stale = reconcileStaleHeldModifiers(
      held,
      { ctrl: false, shift: false, alt: false, meta: false },
      { exemptCode: "KeyF" }
    );
    assert.deepEqual(stale, [0xe2]);
    assert.equal(held.size, 0);
  });

  it("evicts adapted remote HID usage for stale ControlLeft on Windows -> macOS smart mapping", () => {
    // On Windows -> macOS with smartMacWinMap=true, physical ControlLeft was sent as macOS MetaLeft (0xE3).
    const held = new Map<string, number>([
      ["ControlLeft", 0xe3],
      ["AltRight", 0xe6],
    ]);
    const stale = reconcileStaleHeldModifiers(
      held,
      { ctrl: false, shift: false, alt: true, meta: false },
      { exemptCode: "KeyF" }
    );
    assert.deepEqual(stale, [0xe3]);
    assert.equal(held.has("ControlLeft"), false);
    assert.equal(held.get("AltRight"), 0xe6);
  });

  it("preserves virtual sticky modifiers and exempts the currently processed key", () => {
    const held = new Map<string, number>([
      ["AltLeft", 0xe2],
      ["ShiftLeft", 0xe1],
    ]);
    const stale = reconcileStaleHeldModifiers(
      held,
      { ctrl: false, shift: false, alt: false, meta: false },
      { exemptCode: "AltLeft", stickyMask: 0x02 }
    );
    assert.deepEqual(stale, []);
    assert.equal(held.get("AltLeft"), 0xe2);
    assert.equal(held.get("ShiftLeft"), 0xe1);
  });

  it("strips stale self-modifier bit on AltLeft keyup unless AltRight or sticky Alt is still active", () => {
    const emptyHeld = new Map<string, number>();
    assert.equal(normalizeModifiersForKeyUp(0x04, "AltLeft", emptyHeld, 0), 0x00);
    assert.equal(normalizeModifiersForKeyUp(0x06, "AltLeft", emptyHeld, 0), 0x02);
    assert.equal(normalizeModifiersForKeyUp(0x04, "AltLeft", emptyHeld, 0x04), 0x04);

    const rightStillHeld = new Map<string, number>([["AltRight", 0xe6]]);
    assert.equal(normalizeModifiersForKeyUp(0x04, "AltLeft", rightStillHeld, 0), 0x04);
  });

  it("identifies modifier DOM codes accurately and preserves Alt across Mac/Win adaptation", () => {
    assert.equal(modifierBitForDomCode("AltLeft"), 0x04);
    assert.equal(modifierBitForDomCode("AltRight"), 0x04);
    assert.equal(modifierBitForDomCode("ControlLeft"), 0x01);
    assert.equal(modifierBitForDomCode("ShiftRight"), 0x02);
    assert.equal(modifierBitForDomCode("MetaLeft"), 0x08);
    assert.equal(modifierBitForDomCode("KeyF"), 0);

    const adaptedAlt = adaptHidForTargetDesktop(0xe2, 0x04, "mac_os_desktop", true);
    assert.deepEqual(adaptedAlt, { usage: 0xe2, modifiers: 0x04 });
  });
});
