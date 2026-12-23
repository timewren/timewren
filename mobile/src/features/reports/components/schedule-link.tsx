import { useRouter } from 'expo-router';
import * as React from 'react';
import { Button } from '~/components/ui';
import { translate } from '~/lib/i18n';
import { useScheduleAccess } from '../use-schedule-access';

/** Vejen fra Rapporter til de planlagte rapporter. Skjult, til planen er bekræftet. */
export function ScheduleLink() {
  const router = useRouter();
  const { access } = useScheduleAccess();
  if (access !== 'available')
    return null;
  return (
    <Button
      className="mt-2"
      variant="outline"
      label={translate('reports.schedule.title')}
      onPress={() => router.push('/reports/schedule')}
      testID="reports-schedule"
    />
  );
}
