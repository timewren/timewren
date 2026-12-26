import * as React from 'react';
import { View } from 'react-native';
import { ActivityField } from '~/features/activity-types/activity-field';
import { defaultActivity } from '~/features/activity-types/activity-logic';
import { useActivityPicker } from '~/features/activity-types/use-activity-picker';
import { setTimerActivity, timerActivityChoice, timerActivityFor } from '../timer-activity';

type Props = { startTime: string | null; projectId: string | null };

/**
 * Aktivitet på den kørende timer. Vises kun, mens timeren kører, og kun når
 * organisationen har aktivitetstyper; et skift gælder den kørende session og
 * sættes på posten ved stop (som web). Kaldes med `key={startTime}`, så en
 * ny session (eller én adopteret fra web) læser sit eget valg forfra.
 */
export function TimerActivityField({ startTime, projectId }: Props) {
  const [value, setValue] = React.useState<string | null>(() => timerActivityFor({ startTime, projectId }));

  const onChange = React.useCallback((activityTypeId: string | null) => {
    setValue(activityTypeId);
    setTimerActivity(startTime, activityTypeId);
  }, [startTime]);

  // Hverken valgt på timeren eller brugt før på projektet: standardtypen, som
  // web forvælger. Den gemmes, så et stop uden skærmen får den med.
  const { picker } = useActivityPicker();
  React.useEffect(() => {
    const choice = timerActivityChoice({ startTime, projectId });
    if (choice.explicit || choice.activityTypeId)
      return;
    const fallback = defaultActivity(picker, projectId);
    if (fallback)
      onChange(fallback);
  }, [picker, startTime, projectId, onChange]);

  if (!startTime)
    return null;
  return (
    <View className="mt-2">
      <ActivityField projectId={projectId} value={value} onChange={onChange} prefill={false} useDefault testID="timer-activity" />
    </View>
  );
}
