"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { UmamiToolContext } from "./UmamiToolAnalytics";

export const UsedToolContext = createContext<string | null>(null);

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
  const [used, setUsed] = useState(false);
  const visit = useRef({});

  const track = () => {
    setUsed(true);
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
      <UsedToolContext.Provider value={used ? tool : null}>
        {children}
      </UsedToolContext.Provider>
    </div>
  );
}
