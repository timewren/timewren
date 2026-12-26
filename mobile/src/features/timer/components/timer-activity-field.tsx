import * as React from 'react';
import { View } from 'react-native';
import { ActivityField } from '~/features/activity-types/activity-field';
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

  const { picker } = useActivityPicker();
  const onChange = React.useCallback((activityTypeId: string | null) => {
    setValue(activityTypeId);
    setTimerActivity(startTime, activityTypeId, { picker });
  }, [startTime, picker]);

  // Det viste gemmes altid med projektet og vælgeren, så et stop (også i køen
  // og uden skærm) får præcis den aktivitet, brugeren har set.
  React.useEffect(() => {
    if (!picker)
      return;
    const choice = timerActivityChoice({ startTime, projectId }, picker);
    setTimerActivity(startTime, choice.activityTypeId, { picker, suggestedFor: choice.explicit ? undefined : { projectId } });
    setValue(choice.activityTypeId);
  }, [picker, startTime, projectId]);

  if (!startTime)
    return null;
  return (
    <View className="mt-2">
      <ActivityField projectId={projectId} value={value} onChange={onChange} prefill={false} followProject={false} testID="timer-activity" />
    </View>
  );
}
