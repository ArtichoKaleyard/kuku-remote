import { Check, Monitor, Moon, Palette, Sun } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useState } from "react";
import {
  BUILTIN_THEME_PRESETS,
  normalizeHexColor,
  type DesktopHomeLayoutMode,
  type ThemeAppearanceMode,
  type ThemeButtonStyle,
  type ThemePreferencesV2,
  type ThemePresetId,
} from "./themeEngine";

export interface ThemePaletteControlsProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  prefs: ThemePreferencesV2;
  onChangePrefs: (next: ThemePreferencesV2) => void;
  showLayoutSwitch?: boolean;
  compact?: boolean;
}

export function ThemePaletteControls({
  t,
  prefs,
  onChangePrefs,
  showLayoutSwitch = true,
  compact = false,
}: ThemePaletteControlsProps) {
  const [hexDraft, setHexDraft] = useState(prefs.customAccentHex);

  useEffect(() => {
    setHexDraft(prefs.customAccentHex);
  }, [prefs.customAccentHex]);

  const setMode = (mode: ThemeAppearanceMode) => {
    onChangePrefs({ ...prefs, mode, updatedAtMs: Date.now() });
  };

  const setPreset = (presetId: ThemePresetId) => {
    onChangePrefs({ ...prefs, presetId, updatedAtMs: Date.now() });
  };

  const setCustomColor = (hex: string) => {
    const normalized = normalizeHexColor(hex, prefs.customAccentHex);
    setHexDraft(normalized);
    onChangePrefs({
      ...prefs,
      presetId: "custom",
      customAccentHex: normalized,
      updatedAtMs: Date.now(),
    });
  };

  const setButtonStyle = (buttonStyle: ThemeButtonStyle) => {
    onChangePrefs({ ...prefs, buttonStyle, updatedAtMs: Date.now() });
  };

  const setHomeLayout = (homeLayout: DesktopHomeLayoutMode) => {
    onChangePrefs({ ...prefs, homeLayout, updatedAtMs: Date.now() });
  };

  return (
    <div className="ku-style-controls" data-compact={compact}>
      <fieldset>
        <legend>{t("theme.appearanceModeLabel")}</legend>
        <ToggleGroup type="single" value={prefs.mode} aria-label={t("theme.appearanceModeLabel")}
          onValueChange={(v) => v && setMode(v as ThemeAppearanceMode)}>
          <ToggleGroupItem value="light"><Sun />{t("theme.modeLight")}</ToggleGroupItem>
          <ToggleGroupItem value="dark"><Moon />{t("theme.modeDark")}</ToggleGroupItem>
          <ToggleGroupItem value="system"><Monitor />{t("theme.modeSystem")}</ToggleGroupItem>
        </ToggleGroup>
      </fieldset>
      <fieldset>
        <legend>{t("theme.presetPaletteLabel")}</legend>
        <div className="ku-palette-grid">
          {BUILTIN_THEME_PRESETS.map((p) => (
            <Button key={p.id} type="button" variant="ghost" size="sm" aria-pressed={prefs.presetId === p.id}
              title={t(p.labelKey)} onClick={() => setPreset(p.id)}>
              <span className="ku-theme-swatch" aria-hidden="true" style={{ background: p.isLegacy
                ? "linear-gradient(135deg, #a855f7, #6366f1, #06b6d4)"
                : p.swatchHex }} />
              <span className="truncate">{t(p.labelKey)}</span>
              {prefs.presetId === p.id && <Check className="ml-auto size-3.5" />}
            </Button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>
          {t("theme.customColorLabel")}
          {prefs.presetId === "custom" && <span className="ml-2 text-muted-foreground">{t("theme.customActiveTag")}</span>}
        </legend>
        <div className="flex items-center gap-2">
          <label title={t("theme.pickCustomColorTitle")}
            className="relative size-8 shrink-0 overflow-hidden rounded-md border border-border focus-within:ring-2 focus-within:ring-ring"
            style={{ background: prefs.customAccentHex }}>
            <input type="color" aria-label={t("theme.pickCustomColorTitle")}
              value={normalizeHexColor(prefs.customAccentHex)}
              onChange={(e) => setCustomColor(e.target.value)}
              className="absolute inset-0 size-full cursor-pointer opacity-0" />
          </label>
          <Input value={hexDraft} maxLength={7} placeholder="#2563eb" aria-label={t("theme.customColorLabel")}
            className="h-8 flex-1 font-mono text-sm"
            onChange={(e) => {
              const v = e.target.value;
              setHexDraft(v);
              if (/^#?[0-9a-fA-F]{6}$/.test(v.trim())) {
                setCustomColor(v);
              }
            }}
            onBlur={() => {
              if (/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(hexDraft.trim())) {
                setCustomColor(hexDraft);
              } else {
                setHexDraft(prefs.customAccentHex);
              }
            }}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => setCustomColor(hexDraft)}>
            {t("theme.applyCustomBtn")}
          </Button>
        </div>
      </fieldset>
      <fieldset>
        <legend>{t("theme.buttonStyleLabel")}</legend>
        <ToggleGroup type="single" value={prefs.buttonStyle} aria-label={t("theme.buttonStyleLabel")}
          onValueChange={(v) => v && setButtonStyle(v as ThemeButtonStyle)}>
          <ToggleGroupItem value="solid">{t("theme.buttonSolid")}</ToggleGroupItem>
          <ToggleGroupItem value="subtle-gradient">{t("theme.buttonSubtleGrad")}</ToggleGroupItem>
        </ToggleGroup>
      </fieldset>
      {showLayoutSwitch && (
        <fieldset>
          <legend>{t("theme.homeLayoutLabel")}</legend>
          <ToggleGroup type="single" value={prefs.homeLayout} aria-label={t("theme.homeLayoutLabel")}
            onValueChange={(v) => v && setHomeLayout(v as DesktopHomeLayoutMode)}>
            <ToggleGroupItem value="bento">{t("theme.layoutBento")}</ToggleGroupItem>
            <ToggleGroupItem value="classic">{t("theme.layoutClassic")}</ToggleGroupItem>
          </ToggleGroup>
        </fieldset>
      )}
    </div>
  );
}

export function ThemeToolbarPopoverButton({
  t,
  prefs,
  onChangePrefs,
}: {
  t: (key: string, params?: Record<string, string | number>) => string;
  prefs: ThemePreferencesV2;
  onChangePrefs: (next: ThemePreferencesV2) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t("theme.popoverTitle")} title={t("theme.popoverTitle")}>
          <Palette />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={t("theme.popoverTitle")}
        className="max-h-[var(--radix-popover-content-available-height)] w-[min(360px,calc(100vw-24px))] overflow-auto">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold">{t("theme.popoverTitle")}</h2>
          <Button type="button" size="xs" variant="ghost" onClick={() => onChangePrefs({
            ...prefs, presetId:"obsidian-mono", buttonStyle:"solid", updatedAtMs:Date.now(),
          })}>{t("theme.resetDefaultBtn")}</Button>
        </div>
        <ThemePaletteControls t={t} prefs={prefs} onChangePrefs={onChangePrefs} compact />
      </PopoverContent>
    </Popover>
  );
}
