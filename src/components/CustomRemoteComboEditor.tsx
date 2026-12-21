import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import {
  CUSTOM_REMOTE_COMBO_KEY_OPTIONS,
  CUSTOM_REMOTE_COMBO_PRESETS,
  MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN,
  buildRemoteComboString,
  formatRemoteComboForDisplay,
  parseRemoteComboString,
  type CustomRemoteComboItem,
  type RemoteComboModifiers,
} from "../utils/customRemoteCombos";

type KeyCategory = "letters" | "digits" | "fn" | "control" | "symbols";

export interface CustomRemoteComboEditorProps {
  t: (key: string, params?: Record<string, string | number>) => string;
  isMacTarget: boolean;
  initialItem?: CustomRemoteComboItem | null;
  maxReached?: boolean;
  onSave: (item: { id?: string; label: string; combo: string }) => void;
  onDelete?: (id: string) => void;
  onCancel: () => void;
}

const KEY_CATEGORIES: ReadonlyArray<{ id: KeyCategory; labelKey: string }> = [
  { id: "letters", labelKey: "kuku.crcCatLetters" },
  { id: "digits", labelKey: "kuku.crcCatDigits" },
  { id: "fn", labelKey: "kuku.crcCatFn" },
  { id: "control", labelKey: "kuku.crcCatControl" },
  { id: "symbols", labelKey: "kuku.crcCatSymbols" },
];

export function CustomRemoteComboEditor({
  t,
  isMacTarget,
  initialItem = null,
  maxReached = false,
  onSave,
  onDelete,
  onCancel,
}: CustomRemoteComboEditorProps) {
  const initialParsed = useMemo(
    () => (initialItem ? parseRemoteComboString(initialItem.combo) : null),
    [initialItem]
  );

  const [label, setLabel] = useState<string>(initialItem?.label ?? "");
  const [mods, setMods] = useState<RemoteComboModifiers>(
    initialParsed?.mods ?? { ctrl: false, alt: false, shift: false, meta: false }
  );
  const [mainKey, setMainKey] = useState<string | null>(initialParsed?.mainKey ?? null);
  const [category, setCategory] = useState<KeyCategory>(() => {
    if (!initialParsed?.mainKey) return "letters";
    const found = CUSTOM_REMOTE_COMBO_KEY_OPTIONS.find(
      (opt) => opt.token === initialParsed.mainKey
    );
    return found?.category ?? "letters";
  });

  const builtCombo = useMemo(() => buildRemoteComboString(mods, mainKey), [mods, mainKey]);
  const previewText = useMemo(
    () => (builtCombo ? formatRemoteComboForDisplay(builtCombo, isMacTarget) : ""),
    [builtCombo, isMacTarget]
  );

  const filteredPresets = useMemo(
    () =>
      CUSTOM_REMOTE_COMBO_PRESETS.filter((preset) =>
        isMacTarget ? !preset.winOnly : !preset.macOnly
      ),
    [isMacTarget]
  );

  const categoryKeys = useMemo(
    () => CUSTOM_REMOTE_COMBO_KEY_OPTIONS.filter((opt) => opt.category === category),
    [category]
  );

  const isEditing = Boolean(initialItem?.id);
  const saveBlockedByLimit = !isEditing && maxReached;
  const canSave = Boolean(builtCombo) && !saveBlockedByLimit;

  const toggleMod = (key: keyof RemoteComboModifiers) => {
    setMods((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const applyPreset = (combo: string) => {
    const parsed = parseRemoteComboString(combo);
    if (!parsed) return;
    setMods(parsed.mods);
    setMainKey(parsed.mainKey);
    if (parsed.mainKey) {
      const opt = CUSTOM_REMOTE_COMBO_KEY_OPTIONS.find((item) => item.token === parsed.mainKey);
      if (opt) setCategory(opt.category);
    }
  };

  const handleSave = () => {
    if (!builtCombo || saveBlockedByLimit) return;
    onSave({
      ...(initialItem?.id ? { id: initialItem.id } : {}),
      label: label.trim().slice(0, MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN),
      combo: builtCombo,
    });
  };

  const modifierItems: ReadonlyArray<{ key: keyof RemoteComboModifiers; label: string }> = [
    { key: "ctrl", label: "Ctrl" },
    { key: "shift", label: "Shift" },
    { key: "alt", label: isMacTarget ? "Opt" : "Alt" },
    { key: "meta", label: isMacTarget ? "\u2318" : "Win" },
  ];

  return (
    <div
      className="kr-crc-editor"
      role="group"
      aria-label={isEditing ? t("kuku.crcEditorEditTitle") : t("kuku.crcEditorNewTitle")}
    >
      <div className="kr-crc-editor-header">
        <span className="kr-crc-editor-title">
          {isEditing ? t("kuku.crcEditorEditTitle") : t("kuku.crcEditorNewTitle")}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          className="kr-crc-editor-close"
          aria-label={t("kuku.crcCancelBtn")}
          onClick={onCancel}
        >
          <X />
        </Button>
      </div>

      {/* Live preview pill */}
      <div className="kr-crc-preview-row">
        <span className="kr-crc-section-label">{t("kuku.crcPreviewLabel")}</span>
        <div className={`kr-crc-preview-pill ${builtCombo ? "has-value" : "is-empty"}`}>
          {previewText || t("kuku.crcPreviewEmpty")}
        </div>
      </div>

      {/* Optional button label */}
      <div className="kr-crc-field">
        <label className="kr-crc-section-label" htmlFor="kr-crc-label-input">
          {t("kuku.crcNameLabel")}
        </label>
        <Input
          id="kr-crc-label-input"
          className="kr-crc-input"
          value={label}
          maxLength={MAX_CUSTOM_REMOTE_COMBO_LABEL_LEN}
          placeholder={t("kuku.customCombosNamePlaceholder")}
          onChange={(e) => setLabel(e.target.value)}
        />
      </div>

      {/* Quick presets strip */}
      <div className="kr-crc-field">
        <span className="kr-crc-section-label">{t("kuku.crcPresetsLabel")}</span>
        <div className="kr-crc-preset-strip">
          {filteredPresets.map((preset) => {
            const displayLabel = formatRemoteComboForDisplay(preset.combo, isMacTarget);
            const presetCanonical = parseRemoteComboString(preset.combo)?.canonical ?? preset.combo;
            const active = builtCombo === presetCanonical;
            return (
              <Button
                variant={active ? "default" : "outline"}
                size="sm"
                key={preset.combo}
                type="button"
                aria-pressed={active}
                className={`kr-crc-preset-chip ${active ? "active" : ""}`}
                onClick={() => applyPreset(preset.combo)}
              >
                {preset.labelKey ? t(preset.labelKey) : displayLabel}
              </Button>
            );
          })}
        </div>
      </div>

      {/* Multi-select modifier chips */}
      <div className="kr-crc-field">
        <span className="kr-crc-section-label">{t("kuku.crcModifiersLabel")}</span>
        <div className="kr-crc-mod-grid">
          {modifierItems.map((item) => {
            const active = mods[item.key];
            return (
              <Button
                variant={active ? "default" : "outline"}
                size="sm"
                key={item.key}
                type="button"
                aria-pressed={active}
                className={`kr-crc-mod-chip ${active ? "active" : ""}`}
                onClick={() => toggleMod(item.key)}
              >
                {item.label}
              </Button>
            );
          })}
        </div>
      </div>

      {/* Categorized main-key picker */}
      <div className="kr-crc-field">
        <span className="kr-crc-section-label">{t("kuku.crcMainKeyLabel")}</span>
        <div className="kr-crc-cat-tabs" role="tablist">
          {KEY_CATEGORIES.map((cat) => {
            const active = category === cat.id;
            return (
              <Button
                variant="ghost"
                size="sm"
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`kr-crc-cat-tab ${active ? "active" : ""}`}
                onClick={() => setCategory(cat.id)}
              >
                {t(cat.labelKey)}
              </Button>
            );
          })}
        </div>
        <div className="kr-crc-key-grid">
          {categoryKeys.map((opt) => {
            const active = mainKey === opt.token;
            return (
              <Button
                variant={active ? "default" : "outline"}
                size="sm"
                key={opt.token}
                type="button"
                aria-pressed={active}
                className={`kr-crc-key-chip ${active ? "active" : ""}`}
                onClick={() => setMainKey((prev) => (prev === opt.token ? null : opt.token))}
              >
                {opt.label}
              </Button>
            );
          })}
        </div>
        <div className="kr-crc-hint">{t("kuku.crcHintModifierOnly")}</div>
      </div>

      {/* Footer actions */}
      <div className="kr-crc-footer">
        {isEditing && onDelete && initialItem && (
          <Button
            variant="destructive"
            size="sm"
            type="button"
            className="kr-crc-delete-btn"
            onClick={() => onDelete(initialItem.id)}
          >
            <Trash2 />
            <span>{t("kuku.crcDeleteBtn")}</span>
          </Button>
        )}
        <div className="kr-crc-footer-right">
          <Button
            variant="outline"
            size="sm"
            type="button"
            className="kr-crc-cancel-btn"
            onClick={onCancel}
          >
            {t("kuku.crcCancelBtn")}
          </Button>
          <Button
            variant="default"
            size="sm"
            type="button"
            className="kr-crc-save-btn"
            disabled={!canSave}
            onClick={handleSave}
          >
            <Check />
            <span>{t("kuku.crcSaveBtn")}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
