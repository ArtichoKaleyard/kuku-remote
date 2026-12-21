import {
  CUSTOM_REMOTE_COMBO_PRESETS,
  MAX_CUSTOM_REMOTE_COMBOS,
  MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN,
  buildRemoteComboString,
  deleteCustomRemoteCombo,
  formatRemoteComboForDisplay,
  normalizeCustomRemoteCombos,
  parseRemoteComboString,
  reorderCustomRemoteCombos,
  upsertCustomRemoteCombo,
} from "./customRemoteCombos.ts";

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it } = (await import(NODE_TEST_SPEC)) as {
  describe: (name: string, fn: () => void | Promise<void>) => void;
  it: (name: string, fn: () => void | Promise<void>) => void;
};
const assert = ((await import(NODE_ASSERT_SPEC)) as {
  default: {
    equal: (a: unknown, b: unknown, msg?: string) => void;
    deepEqual: (a: unknown, b: unknown, msg?: string) => void;
    ok: (v: unknown, msg?: string) => void;
  };
}).default;

describe("customRemoteCombos", () => {
  it("builds canonical combo strings aligned with kuku_proto::parse_key_chord", () => {
    assert.equal(
      buildRemoteComboString({ ctrl: true, alt: true, shift: false, meta: false }, "Delete"),
      "ctrl_alt_del"
    );
    assert.equal(
      buildRemoteComboString({ ctrl: true, alt: true, shift: false, meta: false }, "del"),
      "ctrl_alt_del"
    );
    assert.equal(
      buildRemoteComboString({ ctrl: true, alt: true, shift: true, meta: false }, "Delete"),
      "ctrl+alt+shift+delete"
    );
    assert.equal(
      buildRemoteComboString({ ctrl: true, alt: false, shift: true, meta: false }, null),
      "ctrl+shift"
    );
    assert.equal(
      buildRemoteComboString({ ctrl: false, alt: false, shift: false, meta: true }, null),
      "meta"
    );
    assert.equal(
      buildRemoteComboString({ ctrl: false, alt: false, shift: false, meta: false }, "F5"),
      "f5"
    );
    assert.equal(
      buildRemoteComboString({ ctrl: false, alt: false, shift: false, meta: false }, "PrintScreen"),
      "print_screen"
    );
    assert.equal(
      buildRemoteComboString({ ctrl: false, alt: false, shift: false, meta: false }, null),
      null
    );
    assert.equal(
      buildRemoteComboString({ ctrl: true, alt: false, shift: false, meta: false }, "banana"),
      null
    );
  });

  it("parses presets, aliases, modifier-only chords, and prefix-delimited strings", () => {
    for (const preset of CUSTOM_REMOTE_COMBO_PRESETS) {
      const parsed = parseRemoteComboString(preset.combo);
      assert.ok(parsed !== null, `preset ${preset.combo} must parse`);
    }

    assert.deepEqual(parseRemoteComboString("Ctrl+Alt+Delete"), {
      mods: { ctrl: true, alt: true, shift: false, meta: false },
      mainKey: "delete",
      canonical: "ctrl_alt_del",
      isSystemMacro: true,
    });
    assert.deepEqual(parseRemoteComboString("ctrl_alt_del"), {
      mods: { ctrl: true, alt: true, shift: false, meta: false },
      mainKey: "delete",
      canonical: "ctrl_alt_del",
      isSystemMacro: true,
    });
    assert.deepEqual(parseRemoteComboString("ctrl+shift"), {
      mods: { ctrl: true, alt: false, shift: true, meta: false },
      mainKey: null,
      canonical: "ctrl+shift",
    });
    assert.deepEqual(parseRemoteComboString("Win"), {
      mods: { ctrl: false, alt: false, shift: false, meta: true },
      mainKey: null,
      canonical: "meta",
    });
    assert.deepEqual(parseRemoteComboString("ctrl_shift_page_up"), {
      mods: { ctrl: true, alt: false, shift: true, meta: false },
      mainKey: "page_up",
      canonical: "ctrl+shift+page_up",
    });
    assert.deepEqual(parseRemoteComboString("Cmd+Shift+4"), {
      mods: { ctrl: false, alt: false, shift: true, meta: true },
      mainKey: "4",
      canonical: "shift+meta+4",
    });
    assert.deepEqual(parseRemoteComboString("alt-f4"), {
      mods: { ctrl: false, alt: true, shift: false, meta: false },
      mainKey: "f4",
      canonical: "alt+f4",
    });

    assert.equal(parseRemoteComboString(""), null);
    assert.equal(parseRemoteComboString("invalid_key_xyz"), null);
    assert.equal(parseRemoteComboString("ctrl+a+b"), null);
  });

  it("formats combos differently for macOS vs Windows/Linux targets", () => {
    assert.equal(formatRemoteComboForDisplay("ctrl_alt_del", false), "Ctrl+Alt+Del");
    assert.equal(formatRemoteComboForDisplay("ctrl+shift+escape", false), "Ctrl+Shift+Esc");
    assert.equal(formatRemoteComboForDisplay("meta+shift+s", false), "Win+Shift+S");
    assert.equal(formatRemoteComboForDisplay("meta+shift+4", true), "\u2318+Shift+4");
    assert.equal(formatRemoteComboForDisplay("alt+f4", false), "Alt+F4");
    assert.equal(formatRemoteComboForDisplay("alt+f4", true), "Opt+F4");
    assert.equal(formatRemoteComboForDisplay("ctrl+shift", false), "Ctrl+Shift");
    assert.equal(formatRemoteComboForDisplay("print_screen", false), "PrtSc");
    assert.equal(formatRemoteComboForDisplay("ctrl+equal", false), "Ctrl+=");
  });

  it("normalizes corrupt entries, dedupes ids, clamps labels, and enforces max length", () => {
    assert.deepEqual(normalizeCustomRemoteCombos(null), []);
    assert.deepEqual(normalizeCustomRemoteCombos("not-array"), []);

    const overlong = "A".repeat(MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN + 12);
    const input = [
      null,
      { id: "", label: "Missing ID", combo: "f5" },
      { id: "bad", label: "Bad Combo", combo: "not_a_real_key" },
      { id: "cad", label: `  ${overlong}  `, combo: "Ctrl+Alt+Delete" },
      { id: "cad", label: "Dup", combo: "f11" },
      ...Array.from({ length: MAX_CUSTOM_REMOTE_COMBOS + 5 }, (_, i) => ({
        id: `id-${i}`,
        label: `Label ${i}`,
        combo: `f${(i % 12) + 1}`,
      })),
    ];

    const normalized = normalizeCustomRemoteCombos(input);
    assert.equal(normalized.length, MAX_CUSTOM_REMOTE_COMBOS);
    assert.deepEqual(normalized[0], {
      id: "cad",
      label: "A".repeat(MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN),
      combo: "ctrl_alt_del",
    });
    assert.equal(normalized[1]?.id, "id-0");
  });

  it("supports upsert, delete, and reorder without mutating input arrays", () => {
    const start = [
      { id: "a", label: "SAS", combo: "ctrl_alt_del" },
      { id: "b", label: "Refresh", combo: "f5" },
      { id: "c", label: "", combo: "ctrl+shift" },
    ];

    // Insert
    const inserted = upsertCustomRemoteCombo(start, {
      id: "d",
      label: "  Close  ",
      combo: "Alt+F4",
    });
    assert.equal(start.length, 3);
    assert.equal(inserted.length, 4);
    assert.deepEqual(inserted[3], { id: "d", label: "Close", combo: "alt+f4" });

    // Update existing in place
    const updated = upsertCustomRemoteCombo(inserted, {
      id: "b",
      label: "Fullscreen",
      combo: "F11",
    });
    assert.equal(updated.length, 4);
    assert.deepEqual(updated[1], { id: "b", label: "Fullscreen", combo: "f11" });

    // Invalid combo leaves list untouched
    assert.equal(upsertCustomRemoteCombo(updated, { label: "Bad", combo: "zzz" }), updated);

    // Reorder
    const moved = reorderCustomRemoteCombos(updated, 3, 1);
    assert.deepEqual(
      moved.map((item) => item.id),
      ["a", "d", "b", "c"]
    );
    assert.equal(reorderCustomRemoteCombos(moved, -1, 1), moved);
    assert.equal(reorderCustomRemoteCombos(moved, 1, 99), moved);
    assert.equal(reorderCustomRemoteCombos(moved, 2, 2), moved);

    // Delete
    const deleted = deleteCustomRemoteCombo(moved, "b");
    assert.deepEqual(
      deleted.map((item) => item.id),
      ["a", "d", "c"]
    );
    assert.equal(deleteCustomRemoteCombo(deleted, "missing"), deleted);
  });

  it("caps upserts at MAX_CUSTOM_REMOTE_COMBOS while still allowing edits", () => {
    const full = Array.from({ length: MAX_CUSTOM_REMOTE_COMBOS }, (_, i) => ({
      id: `k-${i}`,
      label: `K${i}`,
      combo: "f5",
    }));
    const blocked = upsertCustomRemoteCombo(full, { label: "Overflow", combo: "f11" });
    assert.equal(blocked.length, MAX_CUSTOM_REMOTE_COMBOS);

    const edited = upsertCustomRemoteCombo(full, {
      id: "k-0",
      label: "Updated",
      combo: "f12",
    });
    assert.equal(edited.length, MAX_CUSTOM_REMOTE_COMBOS);
    assert.deepEqual(edited[0], { id: "k-0", label: "Updated", combo: "f12" });
  });
});
