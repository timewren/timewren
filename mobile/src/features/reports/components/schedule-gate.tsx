import { CalendarClock } from 'lucide-react-native';
import * as React from 'react';
import { EmptyState, ErrorState, ListSkeleton } from '~/components/ui';
import { useCapabilities } from '~/features/capabilities/use-capabilities';
import { errorMessage } from '~/lib/api';
import { translate } from '~/lib/i18n';
import { useScheduleAccess } from '../use-schedule-access';

/**
 * Viser kun børnene, når modulet er slået til og planen dækker featuren.
 * Linket på Rapporter er skjult ellers, men ruten kan stadig åbnes direkte.
 */
export function ScheduleGate({ children }: { children: React.ReactNode }) {
  const caps = useCapabilities();
  const { access, error, retry } = useScheduleAccess();

  if (!caps.isEnabled('reports'))
    return <EmptyState icon={CalendarClock} title={translate('reports.module_off_title')} description={translate('reports.module_off_body')} />;
  if (access === 'loading')
    return <ListSkeleton rows={3} />;
  if (access === 'error')
    return <ErrorState message={errorMessage(error)} onRetry={retry} />;
  if (access === 'locked')
    return <EmptyState icon={CalendarClock} title={translate('reports.schedule.locked_title')} description={translate('reports.schedule.locked_body')} />;
  return children;
}
