"use client";

import { useTranslations } from "next-intl";
import { Modal } from "@/components/ui/Modal";

interface PausedStartDialogProps {
  isOpen: boolean;
  /** Den pausede tid, formateret (TT:MM:SS). */
  time: string;
  /** Projekt eller kunde på den pausede timer. */
  name?: string;
  onClose: () => void;
  onSave: () => void;
  onContinue: () => void;
  onDiscard: () => void;
}

/** En ny timer ville erstatte pauset, ugemt tid: brugeren vælger først. */
export function PausedStartDialog({
  isOpen,
  time,
  name,
  onClose,
  onSave,
  onContinue,
  onDiscard,
}: PausedStartDialogProps) {
  const t = useTranslations("timer");
  if (!isOpen) return null;
  const button =
    "min-h-11 w-full rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2";
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t("pausedStart.title")}
      description={
        name
          ? t("pausedStart.descriptionNamed", { time, name })
          : t("pausedStart.description", { time })
      }
      size="sm"
    >
      <div className="flex flex-col gap-2" data-testid="paused-start">
        <button
          type="button"
          onClick={onSave}
          data-testid="paused-start-save"
          className={`${button} bg-tt-gran text-tt-paa-gran hover:bg-tt-gran-moerk`}
        >
          {t("pausedStart.save")}
        </button>
        <button
          type="button"
          onClick={onContinue}
          data-testid="paused-start-continue"
          className={`${button} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:bg-gray-800`}
        >
          {t("pausedStart.continue")}
        </button>
        <button
          type="button"
          onClick={onDiscard}
          data-testid="paused-start-discard"
          className={`${button} border border-red-300 bg-white text-red-600 hover:bg-red-50 dark:border-red-800 dark:bg-gray-900 dark:text-red-400 dark:hover:bg-red-900/20`}
        >
          {t("pausedStart.discard")}
        </button>
      </div>
    </Modal>
  );
}
