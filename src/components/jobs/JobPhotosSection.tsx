"use client";

import { Camera, Image as ImageIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useProjectTerm } from "@/hooks/useProjectTerm";
import { useTimeListSummary } from "@/hooks/useTimeListSummary";
import { trpc } from "@/providers/trpc-provider";
import { formatDate, JobCard } from "./shared";
import { uploadProjectFile } from "./uploadProjectFile";

type Tag = "before" | "after" | null;

/**
 * Billeder på sagen (før/efter og dokumentation). Knappen åbner kameraet på
 * telefonen. Et billede kan knyttes til en tidspost (dokumentation af en
 * bestemt registrering). Billederne ligger privat og vises kun for
 * organisationen.
 */
export function JobPhotosSection({
  projectId,
  canWrite,
}: {
  projectId: string;
  canWrite: boolean;
}) {
  const t = useTranslations("jobs");
  const { term } = useProjectTerm();
  const locale = useLocale();
  const entryLabel = (date: string, description: string | null) =>
    `${formatDate(locale, date)}, ${description || t("timesheet.noDescription")}`;
  const id = useId();
  const utils = trpc.useUtils();
  const { data: photos } = trpc.jobs.files.list.useQuery({
    projectId,
    kind: "photo",
  });
  const [tag, setTag] = useState<Tag>(null);
  const [timeEntryId, setTimeEntryId] = useState("");
  const [uploading, setUploading] = useState(false);
  // Seneste tidsposter på sagen, så et billede kan dokumentere en bestemt
  // registrering (serveren tjekker, at posten er brugerens egen eller at
  // brugeren ser alle).
  const { data: entries } = useTimeListSummary(
    { projectId, limit: 30 },
    { enabled: canWrite },
  );

  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    let ok = 0;
    for (const file of Array.from(files).slice(0, 10)) {
      try {
        await uploadProjectFile({
          file,
          projectId,
          kind: "photo",
          tag,
          timeEntryId: timeEntryId || null,
        });
        ok += 1;
      } catch {
        toast.error(t("photos.failed", { name: file.name }));
      }
    }
    setUploading(false);
    if (ok > 0) toast.success(t("photos.uploaded", { count: ok }));
    void utils.jobs.files.list.invalidate({ projectId });
    void utils.jobs.summary.invalidate({ projectId });
  };

  return (
    <JobCard
      id={`${id}-title`}
      icon={<ImageIcon className="h-4 w-4" />}
      title={t("photos.title")}
    >
      {canWrite && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <fieldset className="inline-flex rounded-lg border border-gray-200 p-0.5 dark:border-gray-700">
            <legend className="sr-only">{t("photos.tagLegend")}</legend>
            {([null, "before", "after"] as const).map((value) => (
              <button
                key={value ?? "none"}
                type="button"
                aria-pressed={tag === value}
                onClick={() => setTag(value)}
                className={`min-h-11 rounded-md px-3 text-xs font-medium sm:min-h-7 ${
                  tag === value
                    ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900"
                    : "text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
                }`}
              >
                {t(`photos.tag.${value ?? "none"}`)}
              </button>
            ))}
          </fieldset>
          {entries && entries.entries.length > 0 && (
            <div>
              <label htmlFor={`${id}-entry`} className="sr-only">
                {t("photos.timeEntry")}
              </label>
              <select
                id={`${id}-entry`}
                value={timeEntryId}
                onChange={(e) => setTimeEntryId(e.target.value)}
                className="min-h-11 max-w-60 rounded-lg border border-gray-200 bg-white px-2 text-sm text-gray-900 sm:min-h-8 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
              >
                <option value="">{t("photos.timeEntryNone")}</option>
                {entries.entries.map((e) => (
                  <option key={e.id} value={e.id}>
                    {entryLabel(
                      new Date(e.date).toISOString().slice(0, 10),
                      e.description,
                    )}
                  </option>
                ))}
              </select>
            </div>
          )}
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg bg-tt-gran px-3 text-sm font-medium text-tt-paa-gran hover:bg-tt-gran-moerk sm:min-h-8">
            <Camera className="h-4 w-4" aria-hidden="true" />
            {uploading ? t("photos.uploading") : t("photos.add")}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="sr-only"
              disabled={uploading}
              onChange={(e) => {
                void onFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      )}
      {photos && photos.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {photos.map((p) => (
            <li key={p.id} className="relative">
              <a href={p.url} target="_blank" rel="noreferrer">
                {/* biome-ignore lint/performance/noImgElement: private, autentificeret billede; next/image kan ikke optimere det */}
                <img
                  src={p.url}
                  alt={p.caption || t("photos.alt", { name: p.filename, term })}
                  loading="lazy"
                  className="aspect-square w-full rounded-lg border border-gray-200 object-cover dark:border-gray-700"
                />
              </a>
              {p.tag && (
                <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white">
                  {t(`photos.tag.${p.tag as "before" | "after"}`)}
                </span>
              )}
              {p.timeEntryDate && (
                <p className="mt-1 truncate text-xs text-gray-500 dark:text-gray-400">
                  {t("photos.onTimeEntry", {
                    entry: entryLabel(p.timeEntryDate, p.timeEntryDescription),
                  })}
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t("photos.empty")}
        </p>
      )}
    </JobCard>
  );
}
