import { Check, Monitor, Moon, Palette, RotateCcw, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  BASE_COLORS, BASE_RAMPS, DEFAULT_STYLE, LOCAL_STYLE_KEY, MAX_RADIUS,
  loadLocalStyle, saveLocalStyle, type LocalStyle,
} from "./shadcnPresets";
import {
  applyThemePreferencesToDom,
  BUILTIN_THEME_PRESETS,
  normalizeHexColor,
  resetThemeAppearance,
  resolveEffectiveThemeMode,
  type DesktopHomeLayoutMode,
  type ThemeAppearanceMode,
  type ThemeButtonStyle,
  type ThemePreferencesV2,
} from "./themeEngine";

interface ThemePaletteControlsProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  prefs: ThemePreferencesV2;
  onChangePrefs: (next: ThemePreferencesV2) => void;
  showLayoutSwitch?: boolean;
}

export function ThemePaletteControls({
  t,
  prefs,
  onChangePrefs,
  showLayoutSwitch = true,
}: ThemePaletteControlsProps) {
  const [style, setStyle] = useState(loadLocalStyle);
  const [hexDraft, setHexDraft] = useState(prefs.customAccentHex);
  const custom = prefs.presetId === "custom";
  const dark = resolveEffectiveThemeMode(prefs.mode) === "dark";
  const validHex = normalizeHexColor(hexDraft, "");
  const baseLabels = {
    neutral: t("theme.base.neutral"),
    zinc: t("theme.base.zinc"),
    slate: t("theme.base.slate"),
    gray: t("theme.base.gray"),
    stone: t("theme.base.stone"),
  };

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (!event.key || event.key === LOCAL_STYLE_KEY) setStyle(loadLocalStyle());
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);

  useEffect(() => {
    setHexDraft(prefs.customAccentHex);
  }, [prefs.customAccentHex, custom]);

  function updateLocal(patch: Partial<LocalStyle>) {
    setStyle(saveLocalStyle({ ...style, ...patch }));
    applyThemePreferencesToDom(prefs);
  }

  function update(patch: Partial<ThemePreferencesV2>) {
    onChangePrefs({ ...prefs, ...patch, updatedAtMs: Date.now() });
  }

  function applyColor(raw: string) {
    const hex = normalizeHexColor(raw, "");
    if (!hex) return;
    setHexDraft(hex);
    if (hex !== prefs.customAccentHex) update({ presetId: "custom", customAccentHex: hex });
  }

  return (
    <div className="ku-style-controls">
      <div className="ku-style-row ku-mode-row">
        <span>{t("theme.appearanceModeLabel")}</span>
        <ToggleGroup type="single" value={prefs.mode} aria-label={t("theme.appearanceModeLabel")}
          onValueChange={(v) => v && update({ mode: v as ThemeAppearanceMode })}>
          <ToggleGroupItem value="light"><Sun />{t("theme.modeLight")}</ToggleGroupItem>
          <ToggleGroupItem value="dark"><Moon />{t("theme.modeDark")}</ToggleGroupItem>
          <ToggleGroupItem value="system"><Monitor />{t("theme.modeSystem")}</ToggleGroupItem>
        </ToggleGroup>
        <Button type="button" variant="ghost" size="sm" className="ku-style-reset"
          onClick={() => {
            setStyle(saveLocalStyle(DEFAULT_STYLE));
            onChangePrefs(resetThemeAppearance(prefs));
          }}>
          <RotateCcw />{t("theme.resetDefaultBtn")}
        </Button>
      </div>

      <div className="ku-style-row">
        <span>{t("theme.baseColor")}</span>
        <div className="ku-base-picker" role="group" aria-label={t("theme.baseColor")}>
          {BASE_COLORS.map((id) => {
            const ramp = BASE_RAMPS[id];
            const selected = id === style.baseColor;
            return (
              <Button key={id} type="button" variant="ghost" data-base={id}
                aria-pressed={selected} onClick={() => updateLocal({ baseColor: id })}>
                <span className="ku-base-sample" aria-hidden="true"
                  style={{ background: dark ? ramp[900] : ramp[100], borderColor: dark ? ramp[600] : ramp[200] }}>
                  <span style={{ background: dark ? ramp[400] : ramp[600] }} />
                  <span style={{ background: dark ? ramp[600] : ramp[400] }} />
                  <span style={{ backgroundColor: prefs.presetId === "obsidian-mono"
                    ? dark ? ramp[200] : ramp[900] : "var(--primary)" }} />
                  {selected && <Check />}
                </span>
                {baseLabels[id]}
              </Button>
            );
          })}
        </div>
      </div>

      <div className="ku-style-row">
        <span>{t("theme.presetPaletteLabel")}</span>
        <div className="ku-accent-picker" role="group" aria-label={t("theme.presetPaletteLabel")}>
          {BUILTIN_THEME_PRESETS.map((p) => (
            <Button key={p.id} type="button" variant="ghost" size="icon" data-accent={p.id}
              aria-pressed={prefs.presetId === p.id} aria-label={t(p.labelKey)} title={t(p.labelKey)}
              onClick={() => update({ presetId: p.id })}>
              <span aria-hidden="true" style={{ background: p.isLegacy
                ? "linear-gradient(135deg, #a855f7, #6366f1, #06b6d4)" : p.swatchHex }}>
                {prefs.presetId === p.id && <Check />}
              </span>
            </Button>
          ))}
          <Button type="button" variant="ghost" size="icon" data-accent="custom"
            aria-pressed={custom} title={t("theme.customColorLabel")} aria-label={t("theme.customColorLabel")}
            onClick={() => update({ presetId: "custom" })}>
            <span aria-hidden="true"><Palette /></span>
          </Button>
        </div>
        {custom && (
          <div className="ku-custom-color">
            <label title={t("theme.pickCustomColorTitle")} style={{ background: prefs.customAccentHex }}>
              <input type="color" aria-label={t("theme.pickCustomColorTitle")}
                value={prefs.customAccentHex} onChange={(e) => applyColor(e.target.value)} />
            </label>
            <Input value={hexDraft} maxLength={7} placeholder="#2563eb" aria-label={t("theme.customColorLabel")}
              aria-invalid={!validHex} className="font-mono"
              onChange={(e) => {
                const text = e.target.value;
                setHexDraft(text);
                if (/^#?[0-9a-f]{6}$/i.test(text)) applyColor(text);
              }}
              onBlur={() => {
                if (validHex) applyColor(validHex);
                else setHexDraft(prefs.customAccentHex);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyColor(hexDraft);
                if (e.key === "Escape") setHexDraft(prefs.customAccentHex);
              }} />
            <Button type="button" variant="outline" disabled={!validHex} onClick={() => applyColor(hexDraft)}>
              {t("theme.applyCustomBtn")}
            </Button>
          </div>
        )}
      </div>

      <div className="ku-style-row">
        <span>{t("theme.cornerRadius")}</span>
        <div className="ku-radius-control">
          <Slider min={0} max={MAX_RADIUS} step={1} value={[style.radius]}
            aria-label={t("theme.cornerRadius")} aria-valuetext={style.radius + " px"}
            onValueChange={([radius]) => updateLocal({ radius })} />
          <output>{style.radius} px</output>
        </div>
      </div>
      <div className="ku-style-row">
        <span>{t("theme.buttonStyleLabel")}</span>
        <ToggleGroup type="single" value={prefs.buttonStyle} aria-label={t("theme.buttonStyleLabel")}
          onValueChange={(v) => v && update({ buttonStyle: v as ThemeButtonStyle })}>
          <ToggleGroupItem value="solid">{t("theme.buttonSolid")}</ToggleGroupItem>
          <ToggleGroupItem value="subtle-gradient">{t("theme.buttonSubtleGrad")}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {showLayoutSwitch && (
        <div className="ku-style-row">
          <span>{t("theme.homeLayoutLabel")}</span>
          <ToggleGroup type="single" value={prefs.homeLayout} aria-label={t("theme.homeLayoutLabel")}
            onValueChange={(v) => v && update({ homeLayout: v as DesktopHomeLayoutMode })}>
            <ToggleGroupItem value="bento">{t("theme.layoutBento")}</ToggleGroupItem>
            <ToggleGroupItem value="classic">{t("theme.layoutClassic")}</ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}
    </div>
  );
}
