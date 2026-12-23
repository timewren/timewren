"use client";

import { useEffect, useState } from "react";
import {
  clearDraft,
  draftText,
  readDraft,
} from "@/lib/marketing/calculator-draft";

/**
 * Tiden fra en beregner, kun til den første registrering: en konto, der
 * allerede har tidsposter, får intet udfyldt, og cookien slettes.
 */
export function useCalculatorDraft(hasTimeEntry: boolean | undefined) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (hasTimeEntry === undefined) return;
    if (hasTimeEntry) {
      clearDraft();
      setText(null);
      return;
    }
    const minutes = readDraft();
    setText(minutes ? draftText(minutes) : null);
  }, [hasTimeEntry]);
  return text;
}
