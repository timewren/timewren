import type { PickerOption } from '~/features/entries/components/picker-field';
import * as React from 'react';
import { PickerField } from '~/features/entries/components/picker-field';
import { translate } from '~/lib/i18n';
import { activityAfterProjectChange, allowedActivityTypes } from './activity-logic';
import { lastUsedActivity } from './last-used';
import { useActivityPicker } from './use-activity-picker';

type ActivityFieldProps = {
  projectId: string | null;
  value: string | null;
  onChange: (activityTypeId: string | null) => void;
  /**
   * Ny registrering: forvælg den sidst brugte type på projektet. Ved
   * redigering røres valget kun, når projektet skifter.
   */
  prefill: boolean;
  /** Falsk, når skærmen selv vælger værdien ved projektskift (kørende timer). */
  followProject?: boolean;
  /** Postens nuværende type, hvis den er arkiveret og ikke står i listen. */
  current?: { id: string; name: string } | null;
  testID?: string;
};

/**
 * Valgfri aktivitet på tid. Skjult, når organisationen ingen typer har, så
 * en freelancer uden dem ikke ser et ekstra felt.
 */
export function ActivityField({ projectId, value, onChange, prefill, followProject = true, current, testID = 'field-activity' }: ActivityFieldProps) {
  const { picker, hasTypes } = useActivityPicker();
  // Projektet valget sidst blev afstemt mod. Ved redigering starter det på
  // postens eget projekt, så åbningen ikke ændrer noget.
  const syncedForRef = React.useRef<string | null | undefined>(prefill ? undefined : projectId);
  // Et forslag (standardtype eller sidst brugt) viger for det næste projekts
  // eget, som på web. Brugerens valg bliver stående, hvis projektet tillader det.
  // Kun selve den foreslåede værdi viger: sætter skærmen en anden sammen med
  // projektet, er den valgt af brugeren.
  const suggestionRef = React.useRef<string | null | undefined>(value === null ? null : undefined);
  const pick = React.useCallback((next: string | null) => {
    suggestionRef.current = undefined;
    onChange(next);
  }, [onChange]);

  React.useEffect(() => {
    if (!followProject || !picker || syncedForRef.current === projectId)
      return;
    syncedForRef.current = projectId;
    // Kun ny post har forslag og standardtype; redigering beholder valget.
    const chosen = prefill && value === suggestionRef.current ? null : value;
    const next = activityAfterProjectChange({ picker, projectId, current: chosen, lastUsed: lastUsedActivity(projectId), useDefault: prefill });
    if (next !== value) {
      suggestionRef.current = next;
      onChange(next);
    }
  }, [followProject, picker, projectId, value, onChange, prefill]);

  const options = React.useMemo<PickerOption[]>(() => {
    const list: PickerOption[] = allowedActivityTypes(picker, projectId).map(t => ({ value: t.id, label: t.name }));
    if (current && current.id === value && !list.some(o => o.value === current.id))
      list.push({ value: current.id, label: current.name, sublabel: translate('activity.archived') });
    return list;
  }, [picker, projectId, current, value]);

  if (!hasTypes && !current)
    return null;
  return (
    <PickerField
      label={translate('activity.label')}
      value={value}
      options={options}
      onChange={pick}
      placeholder={translate('activity.none')}
      noneLabel={translate('activity.none')}
      testID={testID}
    />
  );
}
