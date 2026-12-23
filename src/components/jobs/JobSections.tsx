"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useModules } from "@/hooks/useModules";
import { usePermission } from "@/hooks/usePermission";
import { useProjectTerm } from "@/hooks/useProjectTerm";
import { JobExpensesSection } from "./JobExpensesSection";
import { JobInvoiceSection } from "./JobInvoiceSection";
import { JobMileageSection } from "./JobMileageSection";
import { JobPhotosSection } from "./JobPhotosSection";
import { JobTimesheetSection } from "./JobTimesheetSection";

/**
 * Sagsfelterne på projektsiden: materialer, kørsel, billeder, timeseddel og
 * fakturering. Åbne som standard for håndværk; for andre brancher samlet i
 * én fold-ud, så siden ikke bliver tungere for dem, der ikke bruger det.
 */
export function JobSections({
  project,
}: {
  project: {
    id: string;
    clientId: string | null;
    fixedPrice: string | null;
    siteAddress: string | null;
  };
}) {
  const t = useTranslations("jobs");
  const { isTrade } = useProjectTerm();
  const [open, setOpen] = useState(false);
  const { canWrite: canWriteTime } = usePermission("time");
  const { canWrite: canWriteInvoices } = usePermission("invoices");
  // Kladden kræver faktureringsmodulet (jobs.invoicing er guarded)
  const { isEnabled } = useModules();
  const showInvoice = canWriteInvoices && isEnabled("invoicing");

  const sections = (
    <div className="space-y-4">
      <JobExpensesSection projectId={project.id} canWrite={canWriteTime} />
      <JobMileageSection
        projectId={project.id}
        siteAddress={project.siteAddress}
        canWrite={canWriteTime}
      />
      <JobPhotosSection projectId={project.id} canWrite={canWriteTime} />
      <JobTimesheetSection projectId={project.id} canWrite={canWriteTime} />
      {showInvoice && (
        <JobInvoiceSection
          projectId={project.id}
          fixedPrice={project.fixedPrice}
          hasClient={Boolean(project.clientId)}
        />
      )}
    </div>
  );

  if (isTrade) return sections;

  // Foldet sammen: sektionerne (og deres forespørgsler) monteres først, når
  // brugeren åbner dem, så projektsiden ikke betaler for dem ellers.
  return (
    <details
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="group rounded-xl border border-gray-200/80 bg-white dark:border-gray-800 dark:bg-gray-900"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-gray-900 dark:text-white">
        <span>
          {t("sections.collapsedTitle")}
          <span className="block text-xs font-normal text-gray-500 dark:text-gray-400">
            {t("sections.collapsedHint")}
          </span>
        </span>
        <ChevronDown
          className="h-4 w-4 transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-gray-100 p-3 dark:border-gray-800">
        {open && sections}
      </div>
    </details>
  );
}
