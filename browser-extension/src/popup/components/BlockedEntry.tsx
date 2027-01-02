import { useState } from "react";
import { moveBlocked, retryBlocked } from "../../api/offlineClient";
import { useT } from "../../i18n";
import { formatHoursShort } from "../../lib/format-hours";
import { type QueuedAction, removePersisted } from "../../stores/offlineStore";
import type { Organization } from "../../types";
import { formatShortDate } from "../../utils/date";
import { InlineConfirm } from "./InlineConfirm";

interface BlockedEntryProps {
  item: QueuedAction;
  /** Posten hører til en anden konto: vis ikke dens indhold. */
  notMine: boolean;
}

/** En registrering, der ligger i køen, men ikke kan sendes af sig selv. */
export function BlockedEntry({ item, notMine }: BlockedEntryProps) {
  const { t } = useT();
  const [confirming, setConfirming] = useState(false);
  const [checking, setChecking] = useState(false);
  const [orgsUnknown, setOrgsUnknown] = useState(false);
  const [moveTo, setMoveTo] = useState<Organization | null>(null);
  const payload = item.payload as {
    description?: string;
    hours?: number;
    date?: string;
  };

  const retry = async () => {
    setChecking(true);
    setOrgsUnknown(false);
    const result = await retryBlocked(item).catch(() => "orgsUnknown" as const);
    setChecking(false);
    if (result === "orgsUnknown") setOrgsUnknown(true);
    else if (result !== "queued") setMoveTo(result.moveTo);
  };

  if (notMine) {
    return (
      <li className="text-xs text-red-700">{t("popup.sync.otherAccount")}</li>
    );
  }

  return (
    <li className="text-xs text-[var(--color-text-primary)]" role="alert">
      <p className="font-medium text-red-700">
        {item.blocked?.reason === "rejected"
          ? t("popup.sync.notSaved", { reason: item.blocked.message })
          : t("popup.sync.checkAccount")}
      </p>
      <p className="mt-0.5 break-words select-text">
        {formatHoursShort(Number(payload.hours) || 0)},{" "}
        {formatShortDate(payload.date ?? "")}:{" "}
        {payload.description || t("popup.sync.noDescription")}
      </p>
      {orgsUnknown && (
        <p className="mt-0.5 text-red-700">{t("popup.sync.orgsUnknown")}</p>
      )}
      {moveTo ? (
        <InlineConfirm
          className="mt-1"
          message={t("popup.sync.moveTo", { organization: moveTo.name })}
          confirmLabel={t("popup.sync.send")}
          onConfirm={() => {
            setMoveTo(null);
            void moveBlocked(item, moveTo.id);
          }}
          onCancel={() => setMoveTo(null)}
        />
      ) : confirming ? (
        <InlineConfirm
          className="mt-1"
          message={t("popup.sync.removeConfirm")}
          confirmLabel={t("popup.sync.remove")}
          onConfirm={() => void removePersisted([item.id])}
          onCancel={() => setConfirming(false)}
        />
      ) : (
        <div className="flex gap-2 mt-1">
          <button
            type="button"
            onClick={() => void retry()}
            disabled={checking}
            className="px-2 min-h-6 bg-[var(--color-surface-elevated)] border border-[var(--color-border-strong)] rounded-lg hover:bg-[var(--color-surface-sunken)] disabled:opacity-50 transition-colors"
          >
            {t("popup.queryError.retry")}
          </button>
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="px-2 min-h-6 text-red-700 rounded-lg hover:bg-[var(--color-surface-sunken)] transition-colors"
          >
            {t("popup.sync.remove")}
          </button>
        </div>
      )}
    </li>
  );
}
