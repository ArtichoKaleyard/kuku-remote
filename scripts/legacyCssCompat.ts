import type { Plugin } from "vite";

function formatAlpha(alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  return Number(clamped.toFixed(4)).toString();
}

function linearToSrgbByte(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  const gamma = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(gamma * 255)));
}

/**
 * Converts a CSS Color 4 `oklch(...)` color literal to an sRGB `rgb(...)` or `rgba(...)` literal
 * for Chromium 87–110 and Safari 14–15 WebViews. Dynamic `oklch(from ...)` or `var(...)` inputs
 * are returned untouched.
 */
export function oklchToSrgb(raw: string): string {
  const m = raw
    .trim()
    .match(
      /^oklch\(\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s+([+-]?(?:\d+\.?\d*|\.\d+))\s+(none|[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?)(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?))?\s*\)$/i
    );
  if (!m) {
    return raw;
  }

  const lVal = Number.parseFloat(m[1]);
  const l = m[2] === "%" ? lVal / 100 : lVal;
  const c = Math.max(0, Number.parseFloat(m[3]));

  let hRad = 0;
  const hRaw = m[4].toLowerCase();
  if (hRaw !== "none") {
    const num = Number.parseFloat(hRaw);
    if (hRaw.endsWith("rad")) {
      hRad = num;
    } else if (hRaw.endsWith("grad")) {
      hRad = (num * Math.PI) / 200;
    } else if (hRaw.endsWith("turn")) {
      hRad = num * 2 * Math.PI;
    } else {
      hRad = (num * Math.PI) / 180;
    }
  }

  let alpha = 1;
  if (m[5] !== undefined) {
    const aNum = Number.parseFloat(m[5]);
    alpha = m[6] === "%" ? aNum / 100 : aNum;
  }

  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const linR = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const linG = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const linB = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  const r = linearToSrgbByte(linR);
  const g = linearToSrgbByte(linG);
  const bCh = linearToSrgbByte(linB);

  const clampedAlpha = Math.max(0, Math.min(1, alpha));
  if (clampedAlpha >= 0.9999) {
    return `rgb(${r},${g},${bCh})`;
  }
  return `rgba(${r},${g},${bCh},${formatAlpha(clampedAlpha)})`;
}

export function replaceOklchColors(css: string): string {
  return css.replace(/oklch\([^()]*\)/gi, (match) => oklchToSrgb(match));
}

function skipComment(css: string, pos: number): number {
  const end = css.indexOf("*/", pos + 2);
  return end === -1 ? css.length : end + 2;
}

function skipString(css: string, pos: number): number {
  const quote = css[pos];
  let i = pos + 1;
  while (i < css.length) {
    if (css[i] === "\\") {
      i += 2;
      continue;
    }
    if (css[i] === quote) {
      return i + 1;
    }
    i += 1;
  }
  return css.length;
}

function findMatchingBrace(css: string, openBracePos: number): number {
  let depth = 1;
  let i = openBracePos + 1;
  while (i < css.length && depth > 0) {
    const ch = css[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipString(css, i);
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

/**
 * Unwraps CSS `@layer name { ... }` blocks in place and strips standalone `@layer a, b;`
 * declarations so Chromium < 99 Android System WebViews parse all rules instead of dropping whole
 * stylesheets. Preserves exact source ordering (`properties -> theme -> base -> utilities -> app`).
 */
export function unwrapCssLayers(css: string): string {
  let out = "";
  let lastEmit = 0;
  let i = 0;
  let parenDepth = 0;

  while (i < css.length) {
    const ch = css[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipString(css, i);
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth -= 1;
      i += 1;
      continue;
    }

    if (
      parenDepth === 0 &&
      ch === "@" &&
      css.startsWith("@layer", i) &&
      i + 6 < css.length &&
      /[\s{;]/.test(css[i + 6])
    ) {
      out += css.slice(lastEmit, i);
      let j = i + 6;
      let innerParen = 0;
      let kind: ";" | "{" | null = null;
      while (j < css.length) {
        const cj = css[j];
        if (cj === "\\") {
          j += 2;
          continue;
        }
        if (cj === "/" && css[j + 1] === "*") {
          j = skipComment(css, j);
          continue;
        }
        if (cj === '"' || cj === "'") {
          j = skipString(css, j);
          continue;
        }
        if (cj === "(") {
          innerParen += 1;
        } else if (cj === ")") {
          if (innerParen > 0) innerParen -= 1;
        } else if (innerParen === 0 && cj === ";") {
          kind = ";";
          break;
        } else if (innerParen === 0 && cj === "{") {
          kind = "{";
          break;
        }
        j += 1;
      }

      if (kind === ";") {
        i = j + 1;
        lastEmit = i;
        continue;
      }
      if (kind === "{") {
        const closeBrace = findMatchingBrace(css, j);
        if (closeBrace !== -1) {
          const inner = css.slice(j + 1, closeBrace);
          out += unwrapCssLayers(inner);
          i = closeBrace + 1;
          lastEmit = i;
          continue;
        }
      }
    }

    i += 1;
  }

  out += css.slice(lastEmit);
  return out;
}

function splitCssArgs(value: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    if (depth === 0 && /\s/.test(ch)) {
      if (cur) {
        parts.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

function splitDeclarations(body: string): string[] {
  const decls: string[] = [];
  let cur = "";
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === "\\") {
      cur += body.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const next = skipString(body, i);
      cur += body.slice(i, next);
      i = next;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    if (depth === 0 && ch === ";") {
      if (cur.trim()) decls.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
    i += 1;
  }
  if (cur.trim()) decls.push(cur.trim());
  return decls;
}

function buildLegacyTransformDecl(body: string): string | null {
  const decls = splitDeclarations(body);
  const ops: string[] = [];
  let sawNoneOnly = false;
  let hasNonNone = false;

  for (const decl of decls) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!val) continue;

    if (prop === "translate") {
      if (val === "none") {
        sawNoneOnly = true;
      } else {
        hasNonNone = true;
        const normalized = val
          .replace(/var\(--tw-translate-x\)/g, "var(--tw-translate-x,0)")
          .replace(/var\(--tw-translate-y\)/g, "var(--tw-translate-y,0)");
        const parts = splitCssArgs(normalized);
        if (parts.length === 1) {
          ops.push(`translateX(${parts[0]})`);
        } else if (parts.length >= 2) {
          ops.push(`translate(${parts[0]},${parts[1]})`);
        }
      }
    } else if (prop === "rotate") {
      if (val === "none") {
        sawNoneOnly = true;
      } else {
        hasNonNone = true;
        ops.push(`rotate(${val})`);
      }
    } else if (prop === "scale") {
      if (val === "none") {
        sawNoneOnly = true;
      } else {
        hasNonNone = true;
        const parts = splitCssArgs(val);
        if (parts.length === 1) {
          ops.push(`scale(${parts[0]})`);
        } else if (parts.length >= 2) {
          ops.push(`scale(${parts[0]},${parts[1]})`);
        }
      }
    }
  }

  if (ops.length > 0) {
    return `transform:${ops.join(" ")}`;
  }
  if (sawNoneOnly && !hasNonNone) {
    return "transform:none";
  }
  return null;
}

function collectLegacyTransformRules(css: string, mediaPrefix: string | null, out: string[]): void {
  let i = 0;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i += 1;
    if (i >= css.length) break;
    if (css[i] === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }

    let j = i;
    while (j < css.length) {
      const ch = css[j];
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "/" && css[j + 1] === "*") {
        j = skipComment(css, j);
        continue;
      }
      if (ch === '"' || ch === "'") {
        j = skipString(css, j);
        continue;
      }
      if (ch === "{" || ch === ";") {
        break;
      }
      j += 1;
    }

    if (j >= css.length) break;
    if (css[j] === ";") {
      i = j + 1;
      continue;
    }

    const header = css.slice(i, j).trim();
    const closeBrace = findMatchingBrace(css, j);
    if (closeBrace === -1) break;
    const body = css.slice(j + 1, closeBrace);

    if (header.startsWith("@media")) {
      const nested: string[] = [];
      collectLegacyTransformRules(body, header, nested);
      if (nested.length > 0) {
        out.push(`${header}{${nested.join("")}}`);
      }
    } else if (!header.startsWith("@")) {
      const decl = buildLegacyTransformDecl(body);
      if (decl && header) {
        const rule = `${header}{${decl}}`;
        out.push(mediaPrefix ? rule : rule);
      }
    }

    i = closeBrace + 1;
  }
}

/**
 * Emits a fallback `@supports not (translate:0)` block mapping Tailwind v4's individual
 * `translate` / `rotate` / `scale` properties to classic `transform:` for Chromium 87–103 WebViews,
 * without double-transforming modern Chromium >= 104 / Safari >= 14.1 browsers.
 */
export function appendLegacyTransformFallbacks(css: string): string {
  const rules: string[] = [];
  collectLegacyTransformRules(css, null, rules);
  if (rules.length === 0) {
    return css;
  }
  return `${css}\n@supports not (translate:0){${rules.join("")}}`;
}

export function transformCssForLegacyWebView(css: string): string {
  const unlayered = unwrapCssLayers(css);
  const srgb = replaceOklchColors(unlayered);
  return appendLegacyTransformFallbacks(srgb);
}

/**
 * Vite post-bundle plugin making Tailwind CSS v4 builds compatible with Chromium 87–110
 * (legacy Android 10–12 system WebViews) while leaving modern WebViews pixel-identical.
 */
export function kukuLegacyCssCompatPlugin(): Plugin {
  return {
    name: "kuku-legacy-css-compat",
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === "asset" && fileName.endsWith(".css") && typeof item.source === "string") {
          item.source = transformCssForLegacyWebView(item.source);
        }
      }
    },
  };
}
