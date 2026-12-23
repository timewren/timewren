import { useRouter } from 'expo-router';
import { CalendarClock } from 'lucide-react-native';
import * as React from 'react';
import { Button, Card, EmptyState, ErrorState, ListSkeleton, Screen, Text } from '~/components/ui';
import { useCapabilities } from '~/features/capabilities/use-capabilities';
import { errorMessage, isTRPCClientError, trpc } from '~/lib/api';
import { translate } from '~/lib/i18n';
import { useReportLoad } from '~/lib/notify';
import { ScheduleGate } from './components/schedule-gate';
import { ScheduleRow } from './components/schedule-row';
import { useScheduleAccess } from './use-schedule-access';

function useSchedules(enabled: boolean) {
  return trpc.reports.listSchedules.useQuery(undefined, { enabled });
}

/** Planlagte rapporter: hvad der sendes, til hvem og hvornår, med pause pr. række. */
export function ReportSchedulesScreen() {
  const caps = useCapabilities();
  const { access } = useScheduleAccess();
  // Forespørgslen bor her, fordi `Screen` ejer pull-to-refresh. Den må først køre, når `ScheduleGate` viser listen.
  const enabled = caps.isEnabled('reports') && access === 'available';
  const schedules = useSchedules(enabled);
  return (
    <Screen
      title={translate('reports.schedule.title')}
      back
      refreshing={schedules.isRefetching}
      onRefresh={enabled ? () => void schedules.refetch() : undefined}
    >
      <ScheduleGate>
        <ScheduleList schedules={schedules} />
      </ScheduleGate>
    </Screen>
  );
}

function ScheduleList({ schedules }: { schedules: ReturnType<typeof useSchedules> }) {
  const router = useRouter();
  useReportLoad(schedules, translate('common.loaded'));

  if (schedules.isLoading)
    return <ListSkeleton rows={3} />;
  if (schedules.isError) {
    // En server uden proceduren svarer NOT_FOUND. Det hjælper ikke at prøve igen.
    if (isTRPCClientError(schedules.error) && schedules.error.data?.code === 'NOT_FOUND')
      return <EmptyState icon={CalendarClock} title={translate('reports.schedule.unsupported_title')} description={translate('reports.schedule.unsupported_body')} />;
    return <ErrorState message={errorMessage(schedules.error)} onRetry={() => void schedules.refetch()} />;
  }

  const rows = schedules.data ?? [];
  return (
    <>
      <Text className="mb-3 text-sm text-muted-foreground" tx="reports.schedule.intro" />
      {rows.length === 0
        ? <EmptyState icon={CalendarClock} title={translate('reports.schedule.empty_title')} description={translate('reports.schedule.empty_body')} compact />
        : (
            <Card className="p-0">
              {rows.map((schedule, index) => (
                <ScheduleRow key={schedule.id} schedule={schedule} last={index === rows.length - 1} />
              ))}
            </Card>
          )}
      <Button
        className="mt-6"
        label={translate('reports.schedule.new')}
        onPress={() => router.push('/reports/schedule/new')}
        testID="schedule-new"
      />
    </>
  );
}
