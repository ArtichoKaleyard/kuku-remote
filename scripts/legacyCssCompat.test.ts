import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appendLegacyTransformFallbacks,
  oklchToSrgb,
  transformCssForLegacyWebView,
  unwrapCssLayers,
} from "./legacyCssCompat.ts";

describe("legacyCssCompat", () => {
  it("unwraps @layer blocks in order and strips @layer statement lists while preserving comments/strings", () => {
    const input = [
      "/*! header */",
      "@layer properties, theme, base, utilities;",
      "@layer theme{:root{--a:1;--note:\"@layer fake{x}\"}}",
      "@layer base{*{margin:0}@supports (color:red){body{color:red}}}",
      "@layer utilities{.p-4{padding:1rem}@media(min-width:40rem){.sm\\:p-6{padding:1.5rem}}}",
      ".after{color:blue}",
    ].join("");

    const out = unwrapCssLayers(input);
    assert.equal(out.includes("@layer properties"), false);
    assert.equal(out.includes("@layer theme"), false);
    assert.equal(out.includes("@layer base"), false);
    assert.equal(out.includes("@layer utilities"), false);
    assert.ok(out.includes('--note:"@layer fake{x}"'), "must keep quoted @layer text");
    assert.ok(out.indexOf(":root{--a:1") < out.indexOf("*{margin:0}"), "preserves theme < base order");
    assert.ok(out.indexOf("*{margin:0}") < out.indexOf(".p-4{padding:1rem}"), "preserves base < utilities order");
    assert.ok(out.indexOf(".p-4{padding:1rem}") < out.indexOf(".after{color:blue}"), "preserves utilities < unlayered");
    assert.ok(out.includes("@media(min-width:40rem){.sm\\:p-6{padding:1.5rem}}"));
  });

  it("converts oklch() neutrals, chromatics, none hue, and alpha accurately to rgb/rgba", () => {
    assert.equal(oklchToSrgb("oklch(1 0 0)"), "rgb(255,255,255)");
    assert.equal(oklchToSrgb("oklch(100% 0 0)"), "rgb(255,255,255)");
    assert.equal(oklchToSrgb("oklch(0.145 0 0)"), "rgb(10,10,10)");
    assert.equal(oklchToSrgb("oklch(14.5% 0 none)"), "rgb(10,10,10)");
    assert.equal(oklchToSrgb("oklch(1 0 0 / 10%)"), "rgba(255,255,255,0.1)");
    assert.equal(oklchToSrgb("oklch(100% 0 0/.15)"), "rgba(255,255,255,0.15)");

    // Blue accent / destructive red should map into valid vivid sRGB triples.
    const destructive = oklchToSrgb("oklch(0.577 0.245 27.325)");
    assert.match(destructive, /^rgb\(\d+,\d+,\d+\)$/);
    assert.equal(oklchToSrgb("oklch(from var(--bg) l c h)"), "oklch(from var(--bg) l c h)");
  });

  it("emits @supports not (translate:0) fallbacks for Tailwind v4 individual transforms", () => {
    const css = [
      ".\\-translate-x-1\\/2{--tw-translate-x:-50%;translate:var(--tw-translate-x) var(--tw-translate-y)}",
      ".rotate-180{rotate:180deg}",
      ".translate-none{translate:none}",
      "@media(min-width:48rem){.md\\:rotate-45{rotate:45deg}}",
    ].join("");

    const out = appendLegacyTransformFallbacks(css);
    assert.ok(out.includes("@supports not (translate:0){"));
    assert.ok(
      out.includes(".\\-translate-x-1\\/2{transform:translate(var(--tw-translate-x,0),var(--tw-translate-y,0))}")
    );
    assert.ok(out.includes(".rotate-180{transform:rotate(180deg)}"));
    assert.ok(out.includes(".translate-none{transform:none}"));
    assert.ok(out.includes("@media(min-width:48rem){.md\\:rotate-45{transform:rotate(45deg)}}"));
  });

  it("keeps braces balanced on end-to-end transform including escaped selector quotes", () => {
    const css =
      "@layer properties,base;@layer base{:root{--bg:oklch(0.985 0 0);}}@layer utilities{.[&_svg:not([class*='size-'])]:size-3 svg{width:12px}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-3 svg:not([class*=size-]){width:12px}.c{color:oklch(0.205 0 0);rotate:-90deg}}";
    const out = transformCssForLegacyWebView(css);
    assert.equal(out.includes("@layer "), false);
    assert.equal(out.includes("oklch("), false);
    assert.ok(out.includes("@supports not (translate:0){.c{transform:rotate(-90deg)}}"));
  });
});
