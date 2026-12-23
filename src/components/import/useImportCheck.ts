"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePlanGate } from "@/hooks/usePlanGate";
import type { ImportClientPreview } from "@/lib/imports/client-capacity";
import { importChoice } from "@/lib/imports/client-choice";

/** Ticked clients, by key. */
export function useTickedClients() {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback((key: string) => {
    setTicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  const clear = useCallback(() => setTicked(new Set()), []);
  return { ticked, toggle, clear };
}

/**
 * On a plan with a client limit an import takes two steps: check the file,
 * then import. Without a limit the file is imported straight away, as before.
 */
export function useImportCheck() {
  const gate = usePlanGate();
  const [preview, setPreview] = useState<ImportClientPreview | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  // The server has refused an import: check first, whatever the gate says
  const [refused, setRefused] = useState(false);
  // Counts changes to the file, the options and the choice of clients, so a
  // click made before the change is dropped
  const version = useRef(0);
  const { ticked, toggle: tick, clear } = useTickedClients();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The result appears above the button: take keyboard and screen reader there
  useEffect(() => {
    if (preview) headingRef.current?.focus();
  }, [preview]);

  /** Drop a click that is still being read or checked, keep the check. */
  const cancelPending = useCallback(() => {
    version.current++;
  }, []);

  const reset = useCallback(() => {
    cancelPending();
    setPreview(null);
    clear();
  }, [cancelPending, clear]);

  const toggle = useCallback(
    (key: string) => {
      cancelPending();
      tick(key);
    },
    [cancelPending, tick],
  );

  const roomChanged = useCallback(() => {
    setRefused(true);
    reset();
  }, [reset]);

  /** The next click checks the file instead of importing it. */
  const needsCheck =
    !preview && (refused || gate.isLoading || gate.clientLimit !== null);

  /**
   * Read the file and check it when that is needed. Returns the content when
   * the import can go on, and null when the user must choose first, or when
   * the file or an option was changed in the meantime.
   */
  const prepare = async <T extends string | object>(
    read: () => Promise<T>,
    load: (content: T) => Promise<ImportClientPreview>,
    checkFirst = needsCheck,
  ): Promise<T | null> => {
    const asked = version.current;
    const changed = () => asked !== version.current;
    setIsChecking(true);
    try {
      const content = await read();
      if (changed()) return null;
      if (!checkFirst) return content;
      const result = await load(content);
      if (changed()) return null;
      if (result.capacity.limit === null) return content;
      clear();
      setPreview(result);
      return null;
    } catch (error) {
      // An error about a file that is no longer chosen is of no use
      if (changed()) return null;
      throw error;
    } finally {
      setIsChecking(false);
    }
  };

  return {
    needsCheck,
    preview,
    choice:
      preview && importChoice(preview, ticked, preview.existingClients > 0),
    /** The file is being read or checked. */
    isChecking,
    prepare,
    toggle,
    reset,
    cancelPending,
    /** After PLAN_LIMIT_REACHED: the next click checks the file again. */
    roomChanged,
    headingRef,
  };
}
