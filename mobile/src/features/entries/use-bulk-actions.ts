import type { ReceiptPart } from './prepaid-assign';
import type { TimeEntry } from './use-entries';
import * as React from 'react';
import { Alert } from 'react-native';
import { trpc } from '~/lib/api';
import { formatHours } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { createInFlight } from '~/lib/in-flight';
import { showMessage } from '~/lib/notify';
import { assignReceipt } from './prepaid-assign';
import { requiresConnection, showApiError, useInvalidateEntries } from './use-entries';

/**
 * Ét kald pr. handling ad gangen. Nøglen er konstant, fordi der kun kan være
 * én udvalgelse på skærmen: to tryk på "Slet" må ikke slette to gange, og to
 * tryk på "Faktureret" må ikke give to kvitteringer.
 */
const billedFlight = createInFlight<void>();
const deleteFlight = createInFlight<void>();
const moveFlight = createInFlight<void>();
const assignFlight = createInFlight<void>();

/** Kvitteringens dele som én tekst, fx "1,5 t trukket på «Juni», 3 t tilbage. 1 registrering …". */
function receiptText(parts: ReceiptPart[], name: string): string {
  return parts.map((part) => {
    switch (part.key) {
      case 'deducted':
        return part.remaining === null
          ? translate('entries.bulk_assigned', { hours: formatHours(part.hours), name })
          : translate('entries.bulk_assigned_balance', { hours: formatHours(part.hours), name, remaining: formatHours(part.remaining) });
      case 'overflowed':
        return translate(part.count === 1 ? 'entries.bulk_assign_overflowed_one' : 'entries.bulk_assign_overflowed_other', { count: part.count });
      case 'already':
        return translate(part.count === 1 ? 'entries.bulk_assign_already_one' : 'entries.bulk_assign_already_other', { count: part.count });
      case 'nothing':
        return translate('entries.bulk_assign_nothing');
    }
    return '';
  }).join('. ');
}

type CountKey = 'entries.bulk_billed' | 'entries.bulk_unbilled' | 'entries.bulk_deleted';
type CountPath = 'entries.bulk_billed_one' | 'entries.bulk_billed_other'
  | 'entries.bulk_unbilled_one' | 'entries.bulk_unbilled_other'
  | 'entries.bulk_deleted_one' | 'entries.bulk_deleted_other';

/**
 * Pluralformen vælges her, ikke af i18next: `TxKeyPath` er en statisk sti, så
 * `translate('entries.bulk_billed', …)` findes ikke i typen. Mønstret er det
 * samme som `client-row.tsx`.
 */
function countKey(base: CountKey, count: number): CountPath {
  return (count === 1 ? `${base}_one` : `${base}_other`) as CountPath;
}

function toast(base: CountKey, count: number) {
  showMessage({ message: translate(countKey(base, count), { count }), type: 'success' });
}

/**
 * Behandl mange poster i ét kald: `time.bulkMarkBilled`, `time.bulkDelete`
 * og `time.bulkMoveToProject`.
 *
 * Begge er **server**-handlinger på eksisterende data, så de kan ikke ligge i
 * offline-køen: kø-inputtet er bare `{ ids }`, som dræningen ikke kan
 * genskabe til et kald (jf. `requiresConnection`), og for `bulkDelete` er et
 * genforsøg efter tabt svar ikke bare dobbeltarbejde — det sletter igen.
 * Begge siger det ærligt frem for at vise en rød netværksfejl.
 */
export function useBulkActions() {
  const invalidate = useInvalidateEntries();
  const utils = trpc.useUtils();
  const markBilledMutation = trpc.time.bulkMarkBilled.useMutation({ onError: showApiError });
  const deleteMutation = trpc.time.bulkDelete.useMutation({ onError: showApiError });
  const moveMutation = trpc.time.bulkMoveToProject.useMutation({ onError: showApiError });
  // Fx "kortet dækker kun 2,5 t": serverens egen tekst med restsaldoen.
  const assignMutation = trpc.prepaid.bulkAssignEntries.useMutation({ onError: showApiError });

  const markBilled = React.useCallback((ids: string[], isBilled: boolean, onDone?: () => void) => {
    if (ids.length === 0)
      return Promise.resolve();
    const action = isBilled ? 'entries.actions.mark_billed' : 'entries.actions.unmark_billed';
    if (requiresConnection(translate(action)))
      return Promise.resolve();
    return billedFlight('bulk', async () => {
      await markBilledMutation.mutateAsync({ ids, isBilled });
      invalidate();
      // `isBilled ⟺ fakturalinje` er serverens egen invariant, så fakturaer
      // skal genindlæses med posterne — samme krydsinvalidering som
      // den enkelte post i `use-entries`.
      void utils.invoices.invalidate();
      toast(isBilled ? 'entries.bulk_billed' : 'entries.bulk_unbilled', ids.length);
      onDone?.();
    }).catch(() => {});
  }, [invalidate, markBilledMutation, utils]);

  const runDelete = React.useCallback((ids: string[], onDone?: () => void) => {
    void deleteFlight('bulk', async () => {
      await deleteMutation.mutateAsync({ ids });
      invalidate();
      toast('entries.bulk_deleted', ids.length);
      onDone?.();
    }).catch(() => {});
  }, [deleteMutation, invalidate]);

  /**
   * Slet de valgte poster — altid bag en bekræftelse, og antallet står i
   * både titel og brødtekst. "Slet registrering?" ved 12 valgte ville være en
   * modal uden oplysninger om hvor meget der forsvinder.
   */
  const remove = React.useCallback((ids: string[], onDone?: () => void) => {
    const count = ids.length;
    if (count === 0)
      return;
    Alert.alert(
      translate(count === 1 ? 'entries.bulk_delete_title_one' : 'entries.bulk_delete_title_other', { count }),
      translate(count === 1 ? 'entries.bulk_delete_body_one' : 'entries.bulk_delete_body_other', { count }),
      [
        { text: translate('entries.actions.cancel'), style: 'cancel' },
        { text: translate('entries.actions.delete'), style: 'destructive', onPress: () => runDelete(ids, onDone) },
      ],
    );
  }, [runDelete]);

  /**
   * Flyt de valgte poster til et projekt (`time.bulkMoveToProject`). Serveren
   * genberegner satsen, flytter klippekorttræk ved kundeskift og fjerner
   * aktiviteter, projektet ikke tillader. Kræver net, som de andre.
   */
  const moveToProject = React.useCallback((ids: string[], projectId: string, onDone?: () => void) => {
    if (ids.length === 0 || requiresConnection(translate('entries.actions.move')))
      return Promise.resolve();
    return moveFlight('bulk', async () => {
      const result = await moveMutation.mutateAsync({ ids, projectId });
      invalidate();
      void utils.projects.invalidate();
      void utils.clients.invalidate();
      const key = ids.length === 1 ? 'entries.bulk_moved_one' : 'entries.bulk_moved_other';
      showMessage({ message: translate(key, { count: ids.length, project: result?.projectName ?? '' }), type: 'success' });
      onDone?.();
    }).catch(() => {});
  }, [invalidate, moveMutation, utils]);

  /**
   * Træk de valgte poster på et klippekort (`prepaid.bulkAssignEntries`).
   * Kvitteringen bygger på serverens tal: ved reglen «Fakturér» kan en post
   * blive fakturerbar i stedet og trække 0 t. `invalidate` genindlæser også
   * klippekortene, så saldoen følger med.
   */
  const assignPrepaid = React.useCallback((ids: string[], packageId: string, onDone?: () => void) => {
    if (ids.length === 0 || requiresConnection(translate('entries.actions.assign_prepaid')))
      return Promise.resolve();
    return assignFlight('bulk', async () => {
      const result = await assignMutation.mutateAsync({ packageId, timeEntryIds: ids });
      invalidate();
      const receipt = assignReceipt(result);
      showMessage({ message: receiptText(receipt.parts, result.packageName), type: receipt.warn ? 'warning' : 'success' });
      onDone?.();
    }).catch(() => {});
  }, [assignMutation, invalidate]);

  /**
   * Sandt mens et kald er i luften, så alle massehandlinger låser i stedet for
   * at fyre igen. Klippekorttrækket er med, så samme udvalg ikke kan flyttes,
   * faktureres eller slettes, mens trækket er undervejs.
   */
  const busy = markBilledMutation.isPending || deleteMutation.isPending || moveMutation.isPending || assignMutation.isPending;
  return { markBilled, remove, moveToProject, assignPrepaid, busy };
}

/** De valgte poster, i den rækkefølge de står på skærmen. */
export function selectedEntries(entries: TimeEntry[], ids: ReadonlySet<string>): TimeEntry[] {
  return entries.filter(entry => ids.has(entry.id));
}
