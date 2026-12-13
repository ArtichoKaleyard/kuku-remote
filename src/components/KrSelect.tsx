import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface KrSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface KrSelectProps {
  value: string;
  options: KrSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
  onOpen?: () => void;
}

interface MenuCoords {
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

/**
 * Custom HTML/CSS portaled select control replacing native `<select>` popups.
 * Native WebView2 `<select>` OS popup HWNDs (`Chrome_WidgetWin_1`) fail to open when
 * DirectComposition / `DCompPresenter` is disabled on Windows.
 */
export function KrSelect({
  value,
  options,
  onChange,
  disabled = false,
  className,
  style,
  ariaLabel,
  title,
  placeholder = "",
  onOpen,
}: KrSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const displayLabel = selectedOption?.label ?? placeholder;

  const findNextEnabledIndex = useCallback(
    (startIdx: number, delta: 1 | -1): number => {
      if (options.length === 0) return -1;
      for (let step = 0; step < options.length; step++) {
        const idx = (startIdx + delta * step + options.length) % options.length;
        if (!options[idx]?.disabled) {
          return idx;
        }
      }
      return -1;
    },
    [options]
  );

  const computeCoords = useCallback((): MenuCoords | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const margin = 8;
    const minWidth = Math.max(80, Math.round(rect.width));
    const maxWidth = Math.max(minWidth, Math.min(vw - margin * 2, Math.max(rect.width, 420)));
    const rawMenuW = menuRef.current?.offsetWidth ?? minWidth;
    const clampedMenuW = Math.min(Math.max(rawMenuW, minWidth), maxWidth);
    const left = Math.max(margin, Math.min(rect.left, vw - clampedMenuW - margin));

    const spaceBelow = vh - rect.bottom;
    const spaceAbove = rect.top;
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
    const availableSpace = openUpward ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(120, Math.min(280, Math.floor(availableSpace - 12)));

    if (openUpward) {
      return {
        left,
        minWidth,
        maxWidth,
        maxHeight,
        bottom: Math.max(margin, Math.round(vh - rect.top + 4)),
      };
    }
    return {
      left,
      minWidth,
      maxWidth,
      maxHeight,
      top: Math.max(margin, Math.round(rect.bottom + 4)),
    };
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    setCoords(null);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    onOpen?.();
    const selectedIdx = options.findIndex((o) => o.value === value && !o.disabled);
    const initialIdx = selectedIdx >= 0 ? selectedIdx : findNextEnabledIndex(0, 1);
    setActiveIdx(initialIdx);
    setCoords(computeCoords());
    setOpen(true);
  }, [computeCoords, disabled, findNextEnabledIndex, onOpen, options, value]);

  const toggleMenu = useCallback(() => {
    if (open) {
      closeMenu(false);
    } else {
      openMenu();
    }
  }, [closeMenu, open, openMenu]);

  useLayoutEffect(() => {
    if (!open) return;
    const nextCoords = computeCoords();
    if (nextCoords) {
      setCoords(nextCoords);
    }
  }, [open, options.length, computeCoords]);

  useEffect(() => {
    if (!open || activeIdx < 0) return;
    const menu = menuRef.current;
    if (!menu) return;
    const activeEl = menu.querySelector<HTMLElement>(`[data-kr-opt-idx="${activeIdx}"]`);
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIdx]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      closeMenu(false);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenu(true);
        return;
      }
      if (ev.key === "Tab") {
        closeMenu(false);
        return;
      }
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIdx((prev) => findNextEnabledIndex(prev < 0 ? 0 : prev + 1, 1));
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIdx((prev) => findNextEnabledIndex(prev < 0 ? options.length - 1 : prev - 1, -1));
        return;
      }
      if (ev.key === "Home") {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIdx(findNextEnabledIndex(0, 1));
        return;
      }
      if (ev.key === "End") {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveIdx(findNextEnabledIndex(options.length - 1, -1));
        return;
      }
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        const picked = activeIdx >= 0 ? options[activeIdx] : null;
        if (picked && !picked.disabled) {
          if (picked.value !== value) {
            onChange(picked.value);
          }
          closeMenu(true);
        } else {
          closeMenu(true);
        }
      }
    };
    const handleWindowResize = () => {
      closeMenu(false);
    };
    const handleScroll = (ev: Event) => {
      const target = ev.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      closeMenu(false);
    };

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleWindowResize);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleWindowResize);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [activeIdx, closeMenu, findNextEnabledIndex, onChange, options, open, value]);

  const handleTriggerKeyDown = (ev: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || open) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp" || ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      openMenu();
    }
  };

  const triggerClass = className ? `${className} kr-select-trigger` : "kr-input kr-select-trigger";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        title={title ?? displayLabel}
        disabled={disabled}
        className={triggerClass}
        style={style}
        onClick={toggleMenu}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="kr-select-label">{displayLabel}</span>
        <svg
          className={open ? "kr-select-chevron is-open" : "kr-select-chevron"}
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4 6L8 10L12 6"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open &&
        coords &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            className="kr-pro-dropdown kr-select-menu"
            style={{
              position: "fixed",
              zIndex: 2147483000,
              left: coords.left,
              top: coords.top,
              bottom: coords.bottom,
              minWidth: coords.minWidth,
              maxWidth: coords.maxWidth,
              maxHeight: coords.maxHeight,
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIdx;
              const optClasses = [
                "kr-select-option",
                isSelected ? "is-selected" : "",
                isActive ? "is-active" : "",
                opt.disabled ? "is-disabled" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <button
                  key={`${idx}-${opt.value}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  data-kr-opt-idx={idx}
                  className={optClasses}
                  onMouseEnter={() => {
                    if (!opt.disabled) setActiveIdx(idx);
                  }}
                  onClick={() => {
                    if (opt.disabled) return;
                    if (opt.value !== value) {
                      onChange(opt.value);
                    }
                    closeMenu(true);
                  }}
                >
                  <span className="kr-select-option-text">{opt.label}</span>
                  {isSelected && (
                    <svg
                      className="kr-select-check"
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M3.5 8.5L6.5 11.5L12.5 5"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
