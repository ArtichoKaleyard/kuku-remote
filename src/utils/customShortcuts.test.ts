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
  canonicalizeCustomShortcut,
  captureCustomShortcutFromEvent,
  DEFAULT_CUSTOM_STAGE_SHORTCUTS,
  findCustomShortcutConflict,
  formatCustomShortcutForDisplay,
  hasCustomStageShortcutChanges,
  matchCustomStageShortcutAction,
  matchesCustomStageShortcut,
  normalizeCustomStageShortcuts,
  parseCustomShortcut,
} from "./customShortcuts.ts";

void describe("customShortcuts parse, canonicalization, and formatting", () => {
  void it("canonicalizes modifier aliases and permits F1-F12 without modifiers", () => {
    assert.equal(canonicalizeCustomShortcut("option+control+f"), "Ctrl+Alt+F");
    assert.equal(canonicalizeCustomShortcut("Cmd+Shift+m"), "Shift+Meta+M");
    assert.equal(canonicalizeCustomShortcut("f11"), "F11");
    assert.equal(canonicalizeCustomShortcut("  F  "), "");
    assert.equal(canonicalizeCustomShortcut("Ctrl+Alt+Delete"), "");
    assert.deepEqual(parseCustomShortcut("Win+Alt+Enter"), {
      ctrl: false,
      alt: true,
      shift: false,
      meta: true,
      key: "Enter",
    });
  });

  void it("preserves explicit empty strings when normalizing persisted custom shortcuts", () => {
    const normalized = normalizeCustomStageShortcuts({
      toggleFullscreen: "",
      cycleMonitor: "f12",
      toggleMouseLock: "Alt+Shift+L",
    });
    assert.equal(normalized.toggleFullscreen, "");
    assert.equal(normalized.toggleTopBarLock, DEFAULT_CUSTOM_STAGE_SHORTCUTS.toggleTopBarLock);
    assert.equal(normalized.cycleMonitor, "F12");
    assert.equal(normalized.toggleMouseLock, "Alt+Shift+L");
    assert.equal(normalized.exitStage, "");
    assert.equal(hasCustomStageShortcutChanges(DEFAULT_CUSTOM_STAGE_SHORTCUTS), false);
    assert.equal(hasCustomStageShortcutChanges(normalized), true);
  });

  void it("formats Meta as Cmd on macOS and Win on Windows/Linux", () => {
    assert.equal(formatCustomShortcutForDisplay("Ctrl+Meta+F", true), "Ctrl+Cmd+F");
    assert.equal(formatCustomShortcutForDisplay("Ctrl+Meta+F", false), "Ctrl+Win+F");
    assert.equal(formatCustomShortcutForDisplay("F11", false), "F11");
    assert.equal(formatCustomShortcutForDisplay("", true), "");
  });
});

void describe("customShortcuts event capture, matching, and conflict detection", () => {
  void it("handles modifier-only keys, Esc cancel, Backspace clear, and invalid inputs", () => {
    assert.deepEqual(
      captureCustomShortcutFromEvent({
        code: "ControlLeft",
        key: "Control",
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
      { status: "ignore" }
    );
    assert.deepEqual(
      captureCustomShortcutFromEvent({
        code: "Escape",
        key: "Escape",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
      { status: "cancel" }
    );
    assert.deepEqual(
      captureCustomShortcutFromEvent({
        code: "Backspace",
        key: "Backspace",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
      { status: "clear" }
    );
    assert.deepEqual(
      captureCustomShortcutFromEvent({
        code: "KeyF",
        key: "f",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
      { status: "error", code: "requires_modifier" }
    );
    assert.deepEqual(
      captureCustomShortcutFromEvent({
        code: "Delete",
        key: "Delete",
        ctrlKey: true,
        altKey: true,
        shiftKey: false,
        metaKey: false,
      }),
      { status: "error", code: "reserved_os_shortcut" }
    );
    assert.deepEqual(
      captureCustomShortcutFromEvent({
        code: "F11",
        key: "F11",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
      { status: "ok", shortcut: "F11" }
    );
    assert.deepEqual(
      captureCustomShortcutFromEvent({
        code: "Enter",
        key: "Enter",
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
        metaKey: false,
      }),
      { status: "ok", shortcut: "Alt+Enter" }
    );
  });

  void it("matches both DOM KeyboardEvent shapes and native hardware hook codes", () => {
    const shortcuts = {
      ...DEFAULT_CUSTOM_STAGE_SHORTCUTS,
      toggleFullscreen: "F11",
      toggleMouseLock: "Alt+Shift+L",
    };

    assert.equal(
      matchesCustomStageShortcut("Ctrl+Alt+F", {
        code: "KeyF",
        key: "f",
        ctrl: true,
        alt: true,
        shift: false,
        meta: false,
      }),
      true
    );
    assert.equal(
      matchCustomStageShortcutAction(shortcuts, {
        code: "F11",
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
      }),
      "toggleFullscreen"
    );
    assert.equal(
      matchCustomStageShortcutAction(shortcuts, {
        code: "KeyH",
        ctrl: true,
        alt: true,
        shift: true,
        meta: false,
      }),
      "toggleTopBarLock"
    );
    assert.equal(
      matchCustomStageShortcutAction(shortcuts, {
        code: "KeyL",
        ctrl: false,
        alt: true,
        shift: true,
        meta: false,
      }),
      "toggleMouseLock"
    );
    assert.equal(
      matchCustomStageShortcutAction(shortcuts, {
        code: "KeyF",
        ctrl: true,
        alt: true,
        shift: false,
        meta: false,
      }),
      null
    );
  });

  void it("detects conflicts with sibling actions and Boss Key including Cmd/Meta aliases", () => {
    assert.deepEqual(
      findCustomShortcutConflict(
        "toggleFullscreen",
        "Ctrl+Alt+M",
        DEFAULT_CUSTOM_STAGE_SHORTCUTS,
        "Ctrl+Shift+B"
      ),
      { kind: "action", action: "cycleMonitor" }
    );
    assert.deepEqual(
      findCustomShortcutConflict(
        "toggleFullscreen",
        "Meta+Shift+B",
        DEFAULT_CUSTOM_STAGE_SHORTCUTS,
        "Cmd+Shift+B"
      ),
      { kind: "boss_key" }
    );
    assert.equal(
      findCustomShortcutConflict(
        "toggleFullscreen",
        "Ctrl+Alt+F",
        DEFAULT_CUSTOM_STAGE_SHORTCUTS,
        "Ctrl+Shift+B"
      ),
      null
    );
  });
});
