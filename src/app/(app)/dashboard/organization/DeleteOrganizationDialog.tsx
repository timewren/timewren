"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui";
import { trpc } from "@/providers/trpc-provider";

const inputCls =
  "w-full rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20 dark:border-gray-700 dark:bg-gray-900 dark:text-white dark:placeholder:text-gray-500";
const labelCls =
  "mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300";

/**
 * Organisation og team → Slet organisation (kun ejeren). Server-side
 * sletning af alle org'ens data, og et løbende abonnement stoppes
 * (lib/organization-deletion.ts). Better-Auths delete kunne ikke komme forbi
 * fremmednøglerne og lod Stripe trække videre.
 */
export function DeleteOrganizationDialog({
  org,
  isOpen,
  onClose,
  onDeleted,
}: {
  org: { id: string; name: string } | null;
  isOpen: boolean;
  onClose: () => void;
  /** Efter en gennemført sletning: skift til en anden org i siden. */
  onDeleted: (organizationId: string) => Promise<void>;
}) {
  const t = useTranslations("organization.page");
  const [confirmName, setConfirmName] = useState("");
  const deleteOrg = trpc.organization.deleteOrganization.useMutation();

  const close = () => {
    setConfirmName("");
    onClose();
  };

  const confirm = async () => {
    if (!org || confirmName !== org.name) return;
    try {
      await deleteOrg.mutateAsync({ organizationId: org.id, confirmName });
    } catch (error) {
      // Serverens besked forklarer fx et butiksabonnement, der skal opsiges.
      toast.error(
        error instanceof Error && error.message ? error.message : t("o010"),
      );
      return;
    }
    toast.success(t("o009"));
    close();
    await onDeleted(org.id);
  };

  return (
    <ConfirmDialog
      isOpen={isOpen && !!org}
      onClose={close}
      onConfirm={confirm}
      title={t("deleteTitle", {
        name: org?.name ?? t("organisationFallback"),
      })}
      description={
        <div className="space-y-3">
          <p>{t("o064")}</p>
          <p>{t("deleteSubscriptionNote")}</p>
          <div>
            <label htmlFor="deleteConfirmName" className={labelCls}>
              {t.rich("typeToConfirm", {
                name: org?.name ?? "",
                b: (chunks) => (
                  <span className="font-semibold text-gray-900 dark:text-white">
                    {chunks}
                  </span>
                ),
              })}
            </label>
            <input
              id="deleteConfirmName"
              type="text"
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              className={inputCls}
              placeholder={t("o050")}
            />
          </div>
        </div>
      }
      confirmLabel={t("o065")}
      variant="danger"
      confirmDisabled={!org || confirmName !== org.name}
    />
  );
}
