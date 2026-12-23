/**
 * "Kom godt i gang"-tjeklisten på Hjem: fem rolige trin, der giver mening
 * for en freelancer. Ren logik uden DB og React, så den kan testes.
 *
 * Trinnene og hvornår de er gjort:
 * - time: første tidspost
 * - clientRate: en kunde med timepris (kundens egen eller en global timepris)
 * - billing: et klippekort eller en faktura (det, planen og modulerne tillader)
 * - device: timeren på computeren, telefonen eller i browserudvidelsen
 * - invite: en kollega i arbejdsområdet (valgfrit, kun for ejere/admins)
 *
 * Listen forsvinder, når alle obligatoriske trin er gjort, eller når
 * brugeren lukker den. Det valgfrie invitationstrin holder den ikke åben.
 */

export const CHECKLIST_STEPS = [
  "time",
  "clientRate",
  "billing",
  "device",
  "invite",
] as const;

export type ChecklistStepKey = (typeof CHECKLIST_STEPS)[number];

export interface ChecklistFacts {
  hasTimeEntry: boolean;
  hasClientWithRate: boolean;
  /** En kunde uden timepris, som trinnet kan linke direkte til. */
  clientWithoutRateId: string | null;
  hasKlippekort: boolean;
  hasInvoice: boolean;
  hasDevice: boolean;
  hasTeammates: boolean;
}

export interface ChecklistOptions {
  showClients: boolean;
  showInvoicing: boolean;
  showKlippekort: boolean;
  canManageTeam: boolean;
}

export interface ChecklistStep {
  key: ChecklistStepKey;
  done: boolean;
  href: string;
  optional: boolean;
}

export function checklistSteps(
  facts: ChecklistFacts,
  options: ChecklistOptions,
): ChecklistStep[] {
  const steps: ChecklistStep[] = [
    {
      key: "time",
      done: facts.hasTimeEntry,
      href: "/dashboard#hjem-hurtigstart",
      optional: false,
    },
  ];
  if (options.showClients) {
    steps.push({
      key: "clientRate",
      done: facts.hasClientWithRate,
      href: facts.clientWithoutRateId
        ? `/dashboard/clients/${facts.clientWithoutRateId}/edit`
        : "/dashboard/clients/new",
      optional: false,
    });
  }
  if (options.showKlippekort || options.showInvoicing) {
    steps.push({
      key: "billing",
      done: facts.hasKlippekort || facts.hasInvoice,
      href: options.showInvoicing
        ? "/dashboard/invoices/new"
        : "/dashboard/klippekort/new",
      optional: false,
    });
  }
  steps.push({
    key: "device",
    done: facts.hasDevice,
    href: "/download",
    optional: false,
  });
  if (options.canManageTeam) {
    steps.push({
      key: "invite",
      done: facts.hasTeammates,
      href: "/dashboard/organization",
      optional: true,
    });
  }
  return steps;
}

/** Alle obligatoriske trin er gjort: listen skjules af sig selv. */
export function checklistComplete(steps: ChecklistStep[]): boolean {
  return steps.every((s) => s.optional || s.done);
}

/** Hvilke trin der er gjort ud fra fakta alene (til målingen). */
export function doneChecklistSteps(facts: ChecklistFacts): ChecklistStepKey[] {
  const done: Record<ChecklistStepKey, boolean> = {
    time: facts.hasTimeEntry,
    clientRate: facts.hasClientWithRate,
    billing: facts.hasKlippekort || facts.hasInvoice,
    device: facts.hasDevice,
    invite: facts.hasTeammates,
  };
  return CHECKLIST_STEPS.filter((key) => done[key]);
}

/** Markering i onboarding_progress.completed_steps for et målt trin. */
export const checklistMarker = (key: ChecklistStepKey) => `checklist:${key}`;
