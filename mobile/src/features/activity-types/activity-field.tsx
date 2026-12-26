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
  /** Fald tilbage til standardtypen (ny post og kørende timer). */
  useDefault?: boolean;
  /** Postens nuværende type, hvis den er arkiveret og ikke står i listen. */
  current?: { id: string; name: string } | null;
  testID?: string;
};

/**
 * Valgfri aktivitet på tid. Skjult, når organisationen ingen typer har, så
 * en freelancer uden dem ikke ser et ekstra felt.
 */
export function ActivityField({ projectId, value, onChange, prefill, useDefault = prefill, current, testID = 'field-activity' }: ActivityFieldProps) {
  const { picker, hasTypes } = useActivityPicker();
  // Projektet valget sidst blev afstemt mod. Ved redigering starter det på
  // postens eget projekt, så åbningen ikke ændrer noget.
  const syncedForRef = React.useRef<string | null | undefined>(prefill ? undefined : projectId);

  React.useEffect(() => {
    if (!picker || syncedForRef.current === projectId)
      return;
    syncedForRef.current = projectId;
    const next = activityAfterProjectChange({ picker, projectId, current: value, lastUsed: lastUsedActivity(projectId), useDefault });
    if (next !== value)
      onChange(next);
  }, [picker, projectId, value, onChange, useDefault]);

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
      onChange={onChange}
      placeholder={translate('activity.none')}
      noneLabel={translate('activity.none')}
      testID={testID}
    />
  );
}
