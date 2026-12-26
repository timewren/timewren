import type { PickerOption } from './picker-field';
import * as React from 'react';
import { useProjectChoices } from '~/lib/api/use-offline-read';
import { translate } from '~/lib/i18n';
import { PickerField } from './picker-field';

type Props = {
  /** Spærret, mens en massehandling kører. */
  busy: boolean;
  /** En valgt post er låst af en faktura (serveren ville afvise). */
  locked: boolean;
  hasSelection: boolean;
  onMove: (projectId: string) => void;
};

/**
 * "Flyt til projekt" i udvalgslinjen på Tid. Feltet nulstilles efter hvert
 * valg, fordi det er en handling, ikke en indstilling.
 */
export function MoveToProjectField({ busy, locked, hasSelection, onMove }: Props) {
  const projects = useProjectChoices();
  const options = React.useMemo<PickerOption[]>(
    () => (projects.data ?? []).map(p => ({ value: p.id, label: p.name, sublabel: p.client?.name ?? undefined })),
    [projects.data],
  );
  // Kun fakturalåsen forklares; en kørende handling er ikke en grund at vise.
  const hint = hasSelection && locked ? translate('entries.bulk_move_billed') : undefined;
  return (
    <PickerField
      label={translate('entries.actions.move')}
      value={null}
      options={options}
      onChange={(projectId) => {
        if (projectId)
          onMove(projectId);
      }}
      placeholder={translate('entries.form.select_project')}
      disabled={!hasSelection || locked || busy || options.length === 0}
      hint={hint}
      testID="bulk-move"
    />
  );
}
