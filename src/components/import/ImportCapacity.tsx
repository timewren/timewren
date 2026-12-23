"use client";

import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { PlanNote, planNoteClientLimit } from "@/components/billing/PlanNote";
import type {
  ClientCapacity,
  ImportClientPreview,
} from "@/lib/imports/client-capacity";
import type { ImportChoice } from "@/lib/imports/client-choice";
import type { ImportClient } from "@/lib/imports/client-groups";

/** The plan's client limit stopped the call (server code, not the text). */
export function isPlanLimitError(error: unknown): boolean {
  const data = (error as { data?: { appCode?: string } } | null)?.data;
  return data?.appCode === "PLAN_LIMIT_REACHED";
}

/** "2 projekter, 14 tidsposter" for what belongs to a client in the file. */
function useClientContents() {
  const t = useTranslations("importer.capacity");
  return (c: ImportClient) =>
    (["projects", "timeEntries", "tasks", "prepaidPackages"] as const)
      .filter((k) => (c[k] ?? 0) > 0)
      .map((k) => t(`contents.${k}`, { count: c[k] ?? 0 }))
      .join(", ");
}

/**
 * Before the import: how many new clients the file has, how many there is room
 * for, and a choice when they do not all fit. Only shown on a plan with a limit.
 */
export function ImportCapacityPanel({
  preview,
  choice,
  onToggle,
  headingRef,
  collecting = false,
  maybeOtherTime = false,
}: {
  preview: Omit<ImportClientPreview, "existingClients"> & {
    existingClients?: number;
  };
  choice: ImportChoice;
  onToggle: (key: string) => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
  /** A task import puts everything on one client of its own. */
  collecting?: boolean;
  /** There may be time without a project; that is only known in the import. */
  maybeOtherTime?: boolean;
}) {
  const t = useTranslations("importer.capacity");
  const contentsOf = useClientContents();
  const id = useId();
  const { newClients, existingClients = 0, capacity } = preview;
  const remaining = capacity.remaining;
  if (capacity.limit === null || remaining === null) return null;
  const allLeftOut =
    maybeOtherTime && existingClients === 0 && choice.selected.length === 0;

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="space-y-3 rounded-lg border border-gray-200 p-4 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-300"
    >
      <h3
        id={`${id}-title`}
        ref={headingRef}
        tabIndex={-1}
        className="font-semibold text-gray-900 focus:outline-none dark:text-white"
      >
        {collecting && newClients[0]
          ? t("collecting", { name: newClients[0].name })
          : t("found", { count: newClients.length })}
      </h3>
      <p>
        {t("room", { remaining })}{" "}
        {t("usage", { active: capacity.active, limit: capacity.limit })}
      </p>
      {existingClients > 0 && (
        <p>{t("existing", { count: existingClients })}</p>
      )}

      {choice.mustChoose && (
        <>
          {remaining > 0 ? (
            <fieldset aria-describedby={`${id}-status`}>
              <legend className="font-medium text-gray-900 dark:text-white">
                {t("choose")}
              </legend>
              <ul className="mt-2 max-h-72 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
                {newClients.map((c) => {
                  const checked = choice.selected.includes(c.key);
                  const locked = choice.full && !checked;
                  const contents = contentsOf(c);
                  return (
                    <li key={c.key}>
                      <label
                        className={`flex min-h-11 items-center gap-3 px-3 py-2 ${
                          locked
                            ? "cursor-not-allowed text-gray-500 dark:text-gray-400"
                            : "cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={locked}
                          onChange={() => onToggle(c.key)}
                          className="h-4 w-4 shrink-0 rounded text-brand-600 focus:ring-brand-500 dark:text-brand-400"
                        />
                        <span className="min-w-0 flex-1 sm:flex sm:justify-between sm:gap-4">
                          <span className="block break-words font-medium">
                            {c.name}
                          </span>
                          {contents && (
                            <span className="block text-xs text-gray-500 sm:shrink-0 dark:text-gray-400">
                              {contents}
                            </span>
                          )}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <p id={`${id}-status`} role="status" className="mt-2">
                {t("chosen", { selected: choice.selected.length, remaining })}
                {choice.full && ` ${t("chosenFull")}`}
                {choice.empty && ` ${t("chooseOne")}`}
              </p>
            </fieldset>
          ) : (
            <p className="font-medium text-gray-900 dark:text-white">
              {choice.empty
                ? t("fullNothing")
                : t(allLeftOut ? "allLeftOut" : "fullExisting")}
            </p>
          )}
          {remaining > 0 && allLeftOut && <p>{t("allLeftOut")}</p>}
          {maybeOtherTime && <p>{t("timeWithoutProject")}</p>}
          <PlanNote>{planNoteClientLimit("free")}</PlanNote>
        </>
      )}
    </section>
  );
}

/** After the import: which clients were left out, and what went with them. */
export function OmittedClients({ clients }: { clients?: ImportClient[] }) {
  const t = useTranslations("importer.capacity");
  const contentsOf = useClientContents();
  if (!clients?.length) return null;
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <p className="flex items-start gap-2 font-medium">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {t("omitted", { count: clients.length })}
        </p>
        <p className="mt-1">{t("omittedBody")}</p>
        <ul className="mt-2 max-h-48 list-inside list-disc space-y-1 overflow-y-auto break-words">
          {clients.map((c) => {
            const contents = contentsOf(c);
            return (
              <li key={c.key}>
                {contents ? `${c.name}: ${contents}` : c.name}
              </li>
            );
          })}
        </ul>
      </div>
      <PlanNote>{planNoteClientLimit("free")}</PlanNote>
    </div>
  );
}

/** Room for new clients above a list where the user already ticks contacts. */
export function ContactCapacityNote({
  capacity,
  selected,
}: {
  capacity: ClientCapacity;
  selected: number;
}) {
  const t = useTranslations("importer.capacity");
  if (capacity.remaining === null) return null;
  return (
    <div className="my-4" role="status">
      <PlanNote>
        {t("room", { remaining: capacity.remaining })}{" "}
        {selected > capacity.remaining
          ? t("contactsOver", { over: selected - capacity.remaining })
          : t("contactsChosen", { selected })}
      </PlanNote>
    </div>
  );
}

export const exceedsCapacity = (capacity: ClientCapacity, selected: number) =>
  capacity.remaining !== null && selected > capacity.remaining;
