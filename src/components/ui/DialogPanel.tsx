"use client";

import { type ReactNode, useRef } from "react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useFocusTrap } from "@/hooks/useFocusTrap";

interface DialogPanelProps {
  /** Id på den synlige overskrift; den bliver dialogens navn. */
  labelledBy: string;
  onClose: () => void;
  /** Falsk mens der gemmes, og når indholdet kun vises én gang. */
  closeOnEscape?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * Boksen i en dialog med sit eget layout. Den giver rolle, navn, fokus ved
 * åbning, Tab-fælde, Escape og fokus tilbage til knappen, der åbnede den.
 * Skal kun være mounted, mens dialogen er åben. Passer standardlayoutet, så
 * brug `Modal` i stedet.
 */
export function DialogPanel({
  labelledBy,
  onClose,
  closeOnEscape = true,
  className,
  children,
}: DialogPanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true);
  useEscapeKey(onClose, closeOnEscape);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      className={className}
    >
      {children}
    </div>
  );
}
