import {
  BUILTIN_THEME_PRESETS,
  THEME_V2_STORAGE_KEY,
  computeRelativeLuminance,
  createDefaultThemePreferences,
  deriveThemeCssTokens,
  loadThemePreferences,
  resetThemeAppearance,
  sanitizeThemePreferences,
  saveThemePreferences,
} from "./themeEngine.ts";
import {
  BASE_COLORS,
  DEFAULT_STYLE,
  LOCAL_STYLE_KEY,
  loadLocalStyle,
  sanitizeLocalStyle,
  saveLocalStyle,
  type LocalStyle,
} from "./shadcnPresets.ts";

const NODE_TEST: string = "node:test";
const NODE_ASSERT: string = "node:assert/strict";
const { test } = await import(NODE_TEST);
const { default: assert } = await import(NODE_ASSERT);

function contrast(a: string, b: string) {
  const x = computeRelativeLuminance(a);
  const y = computeRelativeLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

await test("brand presets and custom colors work on every light and dark base", () => {
  const defaults = createDefaultThemePreferences();
  const colors = [
    ...BUILTIN_THEME_PRESETS.map(({ id }) => ({ ...defaults, presetId: id })),
    ...["#000000", "#ffffff", "#337777", "#ffdd00", "#777777", "#6366f1"].map(
      (hex) => ({ ...defaults, presetId: "custom" as const, customAccentHex: hex })
    ),
  ];
  const signature = new Set<string>();
  const keys = Object.keys(deriveThemeCssTokens(defaults, "light")).sort();
  for (const baseColor of BASE_COLORS) {
    for (const mode of ["light", "dark"] as const) {
      const style = { baseColor, radius: 0 };
      const base = deriveThemeCssTokens(defaults, mode, style);
      signature.add([base["--background"], base["--foreground"], base["--muted"]].join("/"));
      for (const prefs of colors) {
        const tokens = deriveThemeCssTokens(prefs, mode, style);
        assert.deepEqual(Object.keys(tokens).sort(), keys);
        assert.equal(tokens["--radius"], "0rem");
        assert.equal(tokens["--ku-primary-fill"], "none");
        assert.equal(tokens["--foreground"], base["--foreground"]);
        for (const [fg, bg] of [
          ["foreground", "background"], ["card-foreground", "card"],
          ["popover-foreground", "popover"], ["secondary-foreground", "secondary"],
          ["muted-foreground", "muted"], ["accent-foreground", "ui-accent"],
          ["primary-foreground", "primary"], ["primary-foreground", "ku-primary-hover"],
          ["sidebar-foreground", "sidebar"], ["sidebar-primary-foreground", "sidebar-primary"],
          ["destructive", "card"],
        ]) {
          assert.ok(contrast(tokens["--" + fg], tokens["--" + bg]) >= 4.5,
            [baseColor, mode, prefs.presetId, prefs.customAccentHex, fg, bg].join(" "));
        }
      }
    }
  }
  assert.equal(signature.size, BASE_COLORS.length * 2);
});

await test("unknown local values never reach CSS; zero and upper bound are real choices", () => {
  for (const radius of [-1, 0.5, 17, Infinity, NaN, "8px", null, {}]) {
    const bad = { baseColor: "__proto__", radius } as unknown as LocalStyle;
    assert.deepEqual(sanitizeLocalStyle(bad), DEFAULT_STYLE);
  }
  for (const radius of [0, 4, 10, 16]) {
    const style = sanitizeLocalStyle({ baseColor: "stone", radius });
    assert.equal(style.radius, radius);
    const tokens = deriveThemeCssTokens(createDefaultThemePreferences(), "dark", style);
    assert.equal(tokens["--radius"], radius / 16 + "rem");
  }
});

await test("an older synced v2 client may rewrite the theme but not this device's shape or base", () => {
  const storage = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { search: "" },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    },
  });
  try {
    const local: LocalStyle = { baseColor: "slate", radius: 6 };
    const legacy = {
      version: 2, mode: "light", presetId: "custom", customAccentHex: "#a27834",
      buttonStyle: "subtle-gradient", homeLayout: "classic", updatedAtMs: 24,
    } as const;
    storage.set(THEME_V2_STORAGE_KEY, JSON.stringify(legacy));
    assert.deepEqual(loadThemePreferences(), legacy);
    assert.deepEqual(loadLocalStyle(), DEFAULT_STYLE);
    saveLocalStyle(local);
    assert.deepEqual(loadThemePreferences(), legacy);
    const cloud = { ...legacy, mode: "dark", updatedAtMs: 45 } as const;
    saveThemePreferences(sanitizeThemePreferences(cloud), { silentEvent: true });
    assert.deepEqual(loadThemePreferences(), cloud);
    assert.deepEqual(loadLocalStyle(), local);
    const css = deriveThemeCssTokens(loadThemePreferences(), "dark", loadLocalStyle());
    assert.equal(css["--radius"], "0.375rem");
    assert.match(css["--ku-primary-fill"], /^linear-gradient/);
    const reset = resetThemeAppearance(loadThemePreferences());
    saveLocalStyle(DEFAULT_STYLE);
    assert.equal(reset.presetId, "obsidian-mono");
    assert.equal(reset.mode, "dark");
    assert.equal(reset.homeLayout, "classic");
    assert.equal(reset.customAccentHex, "#a27834");
    assert.equal(reset.buttonStyle, "solid");
    assert.deepEqual(loadLocalStyle(), DEFAULT_STYLE);
    storage.set(LOCAL_STYLE_KEY, "{bad json");
    assert.deepEqual(loadLocalStyle(), DEFAULT_STYLE);
    assert.deepEqual(loadThemePreferences(), cloud);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
