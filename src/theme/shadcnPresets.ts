/**
 * Local sRGB equivalents of shadcn's base colors (https://ui.shadcn.com/r/colors/neutral.json
 * and its zinc, slate, gray and stone siblings), mapped to the existing Vega roles.
 * Keep base surfaces independent of KuKu's saved accents. No remote CSS or registry
 * requests at startup, and no OKLCH dependency in older embedded webviews.
 */
export const BASE_COLORS = ["neutral", "zinc", "slate", "gray", "stone"] as const;
export type BaseColor = (typeof BASE_COLORS)[number];
export const DEFAULT_RADIUS = 10;
export const MAX_RADIUS = 16;

type Ramp = Readonly<Record<50 | 100 | 200 | 400 | 500 | 600 | 800 | 900 | 950, string>>;

export const BASE_RAMPS: Record<BaseColor, Ramp> = {
  neutral: {
    50: "#fafafa", 100: "#f5f5f5", 200: "#e5e5e5", 400: "#a1a1a1", 500: "#737373",
    600: "#525252", 800: "#262626", 900: "#171717", 950: "#0a0a0a",
  },
  zinc: {
    50: "#fafafa", 100: "#f4f4f5", 200: "#e4e4e7", 400: "#9f9fa9", 500: "#71717b",
    600: "#52525c", 800: "#27272a", 900: "#18181b", 950: "#09090b",
  },
  slate: {
    50: "#f8fafc", 100: "#f1f5f9", 200: "#e2e8f0", 400: "#90a1b9", 500: "#62748e",
    600: "#45556c", 800: "#1d293d", 900: "#0f172b", 950: "#020618",
  },
  gray: {
    50: "#f9fafb", 100: "#f3f4f6", 200: "#e5e7eb", 400: "#99a1af", 500: "#6a7282",
    600: "#4a5565", 800: "#1e2939", 900: "#101828", 950: "#030712",
  },
  stone: {
    50: "#fafaf9", 100: "#f5f5f4", 200: "#e7e5e4", 400: "#a6a09b", 500: "#79716b",
    600: "#57534d", 800: "#292524", 900: "#1c1917", 950: "#0c0a09",
  },
};

export function baseTokens(base: BaseColor, dark: boolean) {
  const ramp = BASE_RAMPS[base];
  const foreground = dark ? ramp[50] : ramp[950];
  const surface = dark ? ramp[900] : "#ffffff";
  const muted = dark ? ramp[800] : ramp[100];
  const onMuted = dark ? ramp[50] : ramp[900];
  const border = dark ? "rgba(255,255,255,0.1)" : ramp[200];
  const ring = dark ? ramp[400] : ramp[500];

  return {
    "--background": dark ? ramp[950] : "#ffffff",
    "--foreground": foreground,
    "--card": surface,
    "--card-foreground": foreground,
    "--popover": surface,
    "--popover-foreground": foreground,
    "--primary": dark ? ramp[200] : ramp[900],
    "--primary-foreground": dark ? ramp[900] : ramp[50],
    "--secondary": muted,
    "--secondary-foreground": onMuted,
    "--muted": muted,
    // Darken light-mode secondary text one step so it also reads against muted.
    "--muted-foreground": dark ? ramp[400] : ramp[600],
    // --accent is already the legacy brand color; ui.css maps this to bg-accent.
    "--ui-accent": muted,
    "--accent-foreground": onMuted,
    "--destructive": dark ? "#fca5a5" : "#b91c1c",
    "--border": border,
    "--input": dark ? "rgba(255,255,255,0.15)" : ramp[200],
    "--ring": ring,
    "--sidebar": dark ? ramp[900] : ramp[50],
    "--sidebar-foreground": foreground,
    "--sidebar-accent": muted,
    "--sidebar-accent-foreground": onMuted,
    "--sidebar-border": border,
    "--sidebar-ring": ring,
  };
}

// Older clients replace the complete synced v2 theme object. Keep these two device
// preferences separate so that an old client changing dark mode cannot erase them.
export const LOCAL_STYLE_KEY = "kuku-remote-appearance-v1";

export interface LocalStyle {
  baseColor: BaseColor;
  radius: number;
}

export const DEFAULT_STYLE: LocalStyle = { baseColor: "neutral", radius: DEFAULT_RADIUS };

export function sanitizeLocalStyle(raw: Partial<LocalStyle> | null | undefined): LocalStyle {
  return {
    baseColor: raw?.baseColor && BASE_COLORS.includes(raw.baseColor)
      ? raw.baseColor : DEFAULT_STYLE.baseColor,
    radius: typeof raw?.radius === "number" && Number.isInteger(raw.radius) &&
      raw.radius >= 0 && raw.radius <= MAX_RADIUS ? raw.radius : DEFAULT_STYLE.radius,
  };
}

// Keep a session fallback for webviews with unavailable or read-only local storage.
let sessionStyle: LocalStyle | undefined;

export function loadLocalStyle(): LocalStyle {
  if (sessionStyle) return sessionStyle;
  if (typeof window === "undefined") return DEFAULT_STYLE;
  try {
    return sanitizeLocalStyle(JSON.parse(window.localStorage.getItem(LOCAL_STYLE_KEY) ?? "null"));
  } catch {
    return DEFAULT_STYLE;
  }
}

export function saveLocalStyle(style: LocalStyle): LocalStyle {
  const next = sanitizeLocalStyle(style);
  try {
    window.localStorage.setItem(LOCAL_STYLE_KEY, JSON.stringify(next));
    sessionStyle = undefined;
  } catch {
    sessionStyle = next;
  }
  return next;
}
