"use client";

import { CheckCircle2, ClipboardSignature, Link2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button, Modal } from "@/components/ui";
import { toIntlLocale } from "@/i18n/format-locale";
import { addDaysToDateStr } from "@/lib/time/copenhagen";
import { trpc } from "@/providers/trpc-provider";
import { SignatureImage, SignaturePad } from "./SignaturePad";
import {
  fieldClass,
  formatDate,
  JobCard,
  labelClass,
  todayStr,
} from "./shared";
import { TimesheetView } from "./TimesheetView";

/** Mandag i indeværende uge (dansk uge). */
function mondayOf(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  return addDaysToDateStr(dateStr, -day);
}

/**
 * Timeseddel med kundekvittering: vælg en periode, vis sedlen og lad kunden
 * skrive under på telefonen, eller send et link (klientportalen).
 */
export function JobTimesheetSection({
  projectId,
  canWrite,
}: {
  projectId: string;
  canWrite: boolean;
}) {
  const t = useTranslations("jobs");
  const locale = useLocale();
  const id = useId();
  const utils = trpc.useUtils();
  const today = todayStr();
  const [from, setFrom] = useState(mondayOf(today));
  const [to, setTo] = useState(today);
  const [openId, setOpenId] = useState<string | null>(null);
  const [signerName, setSignerName] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const { data: sheets } = trpc.jobs.timesheets.list.useQuery({ projectId });
  // Indhold og underskrift hentes kun for den åbne seddel
  const { data: openSheet } = trpc.jobs.timesheets.get.useQuery(
    { id: openId ?? "" },
    { enabled: openId !== null },
  );
  const open = openId && openSheet?.id === openId ? openSheet : null;

  const refresh = () =>
    Promise.all([
      utils.jobs.timesheets.list.invalidate({ projectId }),
      utils.jobs.timesheets.get.invalidate(),
    ]);
  const create = trpc.jobs.timesheets.create.useMutation({
    onSuccess: async (sheet) => {
      await refresh();
      setSignerName("");
      setSignature(null);
      setLink(null);
      setOpenId(sheet.id);
    },
    onError: (e) => toast.error(e.message),
  });
  const sign = trpc.jobs.timesheets.signOnDevice.useMutation({
    onSuccess: async () => {
      toast.success(t("timesheet.signed"));
      await refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const createLink = trpc.jobs.timesheets.createLink.useMutation({
    onSuccess: async ({ url }) => {
      setLink(url);
      await refresh();
      try {
        if (navigator.share) {
          await navigator.share({ title: t("timesheet.shareTitle"), url });
        } else {
          await navigator.clipboard.writeText(url);
          toast.success(t("timesheet.linkCopied"));
        }
      } catch {
        // Brugeren lukkede delingen; linket står stadig i dialogen.
      }
    },
    onError: (e) => toast.error(e.message),
  });
  const voidSheet = trpc.jobs.timesheets.void.useMutation({
    onSuccess: async () => {
      setOpenId(null);
      await refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  const signedAt = (d: Date | string | null) =>
    d
      ? new Date(d).toLocaleString(toIntlLocale(locale), {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "Europe/Copenhagen",
        })
      : "";

  return (
    <JobCard
      id={`${id}-title`}
      icon={<ClipboardSignature className="h-4 w-4" />}
      title={t("timesheet.title")}
    >
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate({ projectId, from, to });
          }}
          className="mb-4 flex flex-wrap items-end gap-2"
        >
          <div>
            <label htmlFor={`${id}-from`} className={labelClass}>
              {t("timesheet.from")}
            </label>
            <input
              id={`${id}-from`}
              type="date"
              className={fieldClass}
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-to`} className={labelClass}>
              {t("timesheet.to")}
            </label>
            <input
              id={`${id}-to`}
              type="date"
              className={fieldClass}
              value={to}
              min={from}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <Button type="submit" isLoading={create.isPending}>
            {t("timesheet.create")}
          </Button>
        </form>
      )}

      {sheets && sheets.length > 0 ? (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {sheets.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => {
                  setOpenId(s.id);
                  setLink(null);
                  setSignature(null);
                  setSignerName("");
                }}
                className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left"
              >
                <span className="text-sm text-gray-900 dark:text-white">
                  {t("timesheet.period", {
                    from: formatDate(locale, s.periodStart),
                    to: formatDate(locale, s.periodEnd),
                  })}
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    {t("timesheet.summary", {
                      hours: s.totals.hours.toLocaleString(
                        toIntlLocale(locale),
                      ),
                    })}
                  </span>
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                    s.status === "signed"
                      ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300"
                      : s.status === "void"
                        ? "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400"
                        : "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
                  }`}
                >
                  {t(`timesheet.status.${s.status as "pending"}`)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t("timesheet.empty")}
        </p>
      )}

      <Modal
        isOpen={openId !== null}
        onClose={() => setOpenId(null)}
        title={t("timesheet.title")}
        size="lg"
      >
        {open && (
          <div className="space-y-5">
            <TimesheetView
              snapshot={open.snapshot}
              periodStart={open.periodStart}
              periodEnd={open.periodEnd}
            />

            {open.status === "signed" && (
              <div className="rounded-lg bg-green-50 p-3 text-sm text-green-900 dark:bg-green-900/20 dark:text-green-200">
                <p className="flex items-center gap-2 font-medium">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  {t("timesheet.signedBy", {
                    name: open.signerName ?? "",
                    date: signedAt(open.signedAt),
                  })}
                </p>
                {open.signature && (
                  <div className="mt-2">
                    <SignatureImage
                      path={open.signature}
                      label={t("timesheet.signatureOf", {
                        name: open.signerName ?? "",
                      })}
                    />
                  </div>
                )}
              </div>
            )}

            {open.status === "pending" && canWrite && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!signature) {
                    toast.error(t("timesheet.signatureMissing"));
                    return;
                  }
                  sign.mutate({ id: open.id, signerName, signature });
                }}
                className="space-y-3 border-t border-gray-100 pt-4 dark:border-gray-800"
              >
                <p className="text-sm font-medium text-gray-900 dark:text-white">
                  {t("timesheet.signHere")}
                </p>
                <div>
                  <label htmlFor={`${id}-signer`} className={labelClass}>
                    {t("timesheet.signerName")}
                  </label>
                  <input
                    id={`${id}-signer`}
                    className={fieldClass}
                    value={signerName}
                    onChange={(e) => setSignerName(e.target.value)}
                    autoComplete="name"
                    required
                    minLength={2}
                  />
                </div>
                <SignaturePad
                  label={t("timesheet.signaturePad")}
                  clearLabel={t("timesheet.clear")}
                  onChange={setSignature}
                />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" isLoading={sign.isPending}>
                    {t("timesheet.approve")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    leftIcon={<Link2 className="h-4 w-4" />}
                    isLoading={createLink.isPending}
                    onClick={() => createLink.mutate({ id: open.id })}
                  >
                    {t("timesheet.sendLink")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    isLoading={voidSheet.isPending}
                    onClick={() => voidSheet.mutate({ id: open.id })}
                  >
                    {t("timesheet.void")}
                  </Button>
                </div>
                {link && (
                  <div>
                    <label htmlFor={`${id}-link`} className={labelClass}>
                      {t("timesheet.linkLabel")}
                    </label>
                    <input
                      id={`${id}-link`}
                      readOnly
                      className={fieldClass}
                      value={link}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  </div>
                )}
              </form>
            )}
          </div>
        )}
      </Modal>
    </JobCard>
  );
}
