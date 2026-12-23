"use client";

import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

export interface MoreMenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  /** Et punkt er enten en handling eller et link. */
  onSelect?: () => void;
  href?: string;
  disabled?: boolean;
  danger?: boolean;
}

interface MoreMenuProps {
  /** Knappens navn, fx "Flere handlinger for Møde". */
  label: string;
  items: MoreMenuItem[];
  className?: string;
}

const ITEM_CLASS =
  "flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm outline-none focus:bg-tt-flade sm:min-h-9 hover:bg-tt-flade aria-disabled:opacity-50";

/**
 * "…"-knap med de sjældnere handlinger. Menuen ligger i body med fast
 * placering, så en liste med `overflow-hidden` ikke skærer den over.
 */
export function MoreMenu({ label, items, className = "" }: MoreMenuProps) {
  const [place, setPlace] = useState<{
    right: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = place !== null;

  const close = (returnFocus = true) => {
    setPlace(null);
    if (returnFocus) buttonRef.current?.focus();
  };

  const toggle = () => {
    if (open) return close();
    const box = buttonRef.current?.getBoundingClientRect();
    if (!box) return;
    const right = Math.max(8, window.innerWidth - box.right);
    const height = items.length * 44 + 16;
    // Åbn opad, når der ikke er plads under knappen
    setPlace(
      box.bottom + height > window.innerHeight && box.top > height
        ? { right, bottom: window.innerHeight - box.top + 4 }
        : { right, top: box.bottom + 4 },
    );
  };

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({
      preventScroll: true,
    });
    const dismiss = (e: Event) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target)) return;
      setPlace(null);
    };
    document.addEventListener("pointerdown", dismiss);
    // Placeringen er fast, så menuen lukker, når siden flytter sig under den
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    const all = [
      ...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ??
        []),
    ];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (at + 1) % all.length,
      ArrowUp: (at - 1 + all.length) % all.length,
      Home: 0,
      End: all.length - 1,
    }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      all[next]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-tt-graa hover:bg-tt-flade hover:text-tt-blaek sm:size-9 ${className}`}
      >
        <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
      </button>
      {place &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={label}
            onKeyDown={onKeyDown}
            style={place}
            className="fixed z-50 max-h-[80dvh] min-w-56 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-tt-streg bg-white py-1 text-tt-blaek shadow-lg dark:bg-gray-900"
          >
            {items.map((item) => {
              const content = (
                <>
                  {item.icon}
                  {item.label}
                </>
              );
              const tone = item.danger ? "text-red-700 dark:text-red-400" : "";
              return item.href ? (
                <Link
                  key={item.key}
                  role="menuitem"
                  tabIndex={-1}
                  href={item.href}
                  onClick={() => close(false)}
                  className={`${ITEM_CLASS} ${tone}`}
                >
                  {content}
                </Link>
              ) : (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  aria-disabled={item.disabled || undefined}
                  onClick={() => {
                    if (item.disabled) return;
                    // Fokus tilbage først, så en dialog husker knappen
                    close();
                    item.onSelect?.();
                  }}
                  className={`${ITEM_CLASS} ${tone}`}
                >
                  {content}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
