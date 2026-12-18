"use client";

import { type ReactNode, useContext, useRef } from "react";
import { UmamiToolContext } from "./UmamiToolAnalytics";

/**
 * Måler første ændring eller aktivering af en værktøjsknap pr. besøg.
 */
export function ToolUsageTracker({
  tool,
  children,
}: {
  tool: string;
  children: ReactNode;
}) {
  const trackUmami = useContext(UmamiToolContext);
  const visit = useRef({});

  const track = () => {
    trackUmami?.(tool, visit.current);
  };

  return (
    <div
      onChangeCapture={track}
      onClickCapture={({ target }) => {
        if (!(target instanceof Element) || target.closest("a")) return;
        if (
          target.closest(
            "button:not(:disabled), [role='button']:not([aria-disabled='true'])",
          )
        ) {
          track();
        }
      }}
    >
      {children}
    </div>
  );
}
