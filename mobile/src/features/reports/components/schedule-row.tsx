import type { ReportSchedule } from '../report-schedule-logic';
import * as React from 'react';
import { View } from 'react-native';
import { twMerge } from 'tailwind-merge';
import { Badge, Switch, Text } from '~/components/ui';
import { errorMessage, trpc } from '~/lib/api';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';
import { formatLabel, lastSentLabel, scheduleTiming } from '../report-schedule-logic';

type Props = { schedule: ReportSchedule; last: boolean };

export function ScheduleRow({ schedule, last }: Props) {
  const utils = trpc.useUtils();
  const toggle = trpc.reports.toggleSchedule.useMutation({
    onSuccess: async (_, { isActive }) => {
      showMessage({ message: translate(isActive ? 'reports.schedule.resumed_toast' : 'reports.schedule.paused_toast'), type: 'success' });
      // Afventes, så kontakten er låst, til listen viser serverens nye værdi.
      await utils.reports.listSchedules.invalidate();
    },
    onError: error => showMessage({ message: errorMessage(error), type: 'danger' }),
  });

  return (
    <View
      className={twMerge('flex-row items-center gap-3 px-4 py-3', last ? '' : 'border-b border-border')}
      testID={`schedule-${schedule.id}`}
    >
      <View className="flex-1 gap-0.5">
        <Text className="text-[15px] font-medium text-foreground">{schedule.templateName}</Text>
        <Text className="text-[13px] text-muted-foreground">{`${scheduleTiming(schedule)}, ${formatLabel(schedule.format)}`}</Text>
        <Text className="text-[13px] text-muted-foreground">{schedule.recipients.join(', ')}</Text>
        <Text className="text-[13px] text-muted-foreground">{lastSentLabel(schedule.lastSentAt)}</Text>
        <Badge
          className="mt-1"
          label={translate(schedule.isActive ? 'reports.schedule.active' : 'reports.schedule.paused')}
          tone={schedule.isActive ? 'success' : 'default'}
        />
      </View>
      <Switch
        checked={schedule.isActive}
        disabled={toggle.isPending}
        onChange={isActive => toggle.mutate({ id: schedule.id, isActive })}
        accessibilityLabel={translate('reports.schedule.toggle_label', { name: schedule.templateName })}
        testID={`schedule-toggle-${schedule.id}`}
      />
    </View>
  );
}
