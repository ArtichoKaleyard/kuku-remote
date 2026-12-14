import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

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
  style?: CSSProperties;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
  onOpen?: () => void;
}

// Values such as "" mean “automatic” in several panels; Radix reserves "" for
// clearing its placeholder. Never change the value passed to the caller.
const itemKey = (raw: string) => "item:" + raw;
const navigation = ["ArrowUp", "ArrowDown", "Home", "End", "Enter", " ", "Tab", "Escape"];

function keepKeysLocal(event: KeyboardEvent<HTMLElement>) {
  if (navigation.includes(event.key)) event.stopPropagation();
}

/**
 * Keep the shared select portaled: Windows WebView2 may not show an OS-native
 * <select> popup when DirectComposition is disabled. The stage toolbar also
 * uses the kr-select-menu boundary when dismissing its own menus.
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
  const trigger = useRef<HTMLButtonElement>(null);
  const tabDirection = useRef<1 | -1 | null>(null);
  const current = options.find(option => option.value === value);
  const label = current?.label ?? placeholder;

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  return (
    <Select
      open={open && !disabled}
      disabled={disabled}
      value={current ? itemKey(current.value) : ""}
      onOpenChange={next => {
        if (next && disabled) return;
        if (next && !open) onOpen?.();
        setOpen(next);
      }}
      onValueChange={key => {
        const picked = options.find(option => itemKey(option.value) === key);
        if (picked && !picked.disabled && picked.value !== value) onChange(picked.value);
      }}
    >
      <SelectTrigger
        ref={trigger}
        className={className ? className + " kr-select-trigger" : "kr-input kr-select-trigger"}
        style={style}
        title={title ?? label}
        aria-label={ariaLabel || title || label}
        onKeyDown={event => {
          keepKeysLocal(event);
          // A focused but closed selector must not apply a new setting from a
          // single printable key (typeahead is available once open).
          if (event.key.length === 1 && event.key !== " ") event.preventDefault();
        }}
        onKeyUp={keepKeysLocal}
      >
        <SelectValue placeholder={placeholder}>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent
        className="kr-select-menu" position="popper" align="start" sideOffset={5} collisionPadding={8}
        onEscapeKeyDown={event => event.stopPropagation()}
        onKeyUp={keepKeysLocal}
        onKeyDown={event => {
          keepKeysLocal(event);
          if (event.key === "Tab") {
            event.preventDefault();
            tabDirection.current = event.shiftKey ? -1 : 1;
            setOpen(false);
            return;
          }
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          // Preserve the original wrap at the two ends, skipping disabled rows.
          const items = event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]:not([data-disabled])');
          if (!items.length) return;
          const fromEnd = event.key === "ArrowDown";
          if (event.target === items[fromEnd ? items.length - 1 : 0]) {
            event.preventDefault();
            items[fromEnd ? 0 : items.length - 1].focus();
          }
        }}
        onCloseAutoFocus={event => {
          // Radix traps Tab in an open list. Restore the old Tab/Shift+Tab
          // traversal when leaving the selector instead of swallowing the key.
          const dir = tabDirection.current;
          tabDirection.current = null;
          const owner = trigger.current;
          if (!dir || !owner) return;
          const root = owner.closest('[role="dialog"],[role="alertdialog"]') ?? document;
          const stops = Array.from(root.querySelectorAll<HTMLElement>(
            'a[href],button,input,textarea,select,[tabindex]'
          )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length > 0 &&
            !el.closest('[inert]') && getComputedStyle(el).visibility !== "hidden");
          const index = stops.indexOf(owner);
          if (index < 0) return;
          event.preventDefault();
          stops[(index + dir + stops.length) % stops.length].focus();
        }}
      >
        {options.map((option, index) => (
          <SelectItem key={index + ":" + option.value} value={itemKey(option.value)}
            disabled={option.disabled} textValue={option.label} title={option.label}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
