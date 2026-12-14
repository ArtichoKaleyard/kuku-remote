import { createStageInputGuard, isLocalStageInput } from "../components/stagePanelKeys.ts";

const spec: string = "node:test";
const { it }: { it: (name: string, fn: () => void) => void } = await import(spec);
const assertSpec: string = "node:assert/strict";
const { equal }: { equal: (actual: boolean, expected: boolean, message?: string) => void } =
  await import(assertSpec);

function target(tagName: string, slot?: string, isContentEditable = false, role?: string) {
  return Object.assign(new EventTarget(), {
    tagName,
    isContentEditable,
    getAttribute: (name: string) => name === "data-slot" ? slot : name === "role" ? role : null,
  });
}

it("keeps focus on native and replacement stage controls local", () => {
  for (const tag of ["INPUT", "SELECT", "TEXTAREA"]) {
    equal(isLocalStageInput(target(tag)), true, tag);
  }
  equal(isLocalStageInput(target("DIV", undefined, true)), true);
  equal(isLocalStageInput(target("SPAN", "slider-thumb", false, "slider")), true);
  equal(isLocalStageInput(target("DIV", undefined, false, "slider")), true);
  for (const slot of ["select-trigger", "select-content", "select-item",
    "switch", "checkbox", "radio-group-item", "tabs-trigger"]) {
    equal(isLocalStageInput(target("SPAN", slot)), true, slot);
  }
});

it("leaves ordinary stage targets available to remote input", () => {
  for (const el of [null, new EventTarget(), target("CANVAS"), target("BODY"), target("BUTTON", "button")]) {
    equal(isLocalStageInput(el), false);
  }
});

it("keeps repeats and keyup local when Escape unmounts a slider", () => {
  const keys = createStageInputGuard();
  const slider = target("SPAN", "slider-thumb", false, "slider");
  const canvas = target("CANVAS");
  const code = "Escape";
  equal(keys.down({ target: slider, code, repeat: false }), true);
  equal(keys.down({ target: canvas, code, repeat: true }), true);
  equal(keys.up({ target: canvas, code }), true);
  equal(keys.down({ target: canvas, code, repeat: false }), false);
  equal(keys.up({ target: canvas, code }), false);
});

it("does not keep a stale local key across a new press or window blur", () => {
  const keys = createStageInputGuard();
  const entry = { target: target("DIV", "select-item"), code: "KeyS", repeat: false };
  const remote = { ...entry, target: target("CANVAS") };
  equal(keys.down(entry), true);
  equal(keys.down(remote), false);
  equal(keys.down(entry), true);
  keys.clear();
  equal(keys.up(remote), false);
});
