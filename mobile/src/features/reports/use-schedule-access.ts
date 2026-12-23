import type { ScheduleAccess } from './report-schedule-logic';
import * as React from 'react';
import { trpc } from '~/lib/api';
import { scheduleAccess } from './report-schedule-logic';

/** Må kontoen bruge planlagte rapporter? Se `scheduleAccess` for reglen. */
export function useScheduleAccess(): { access: ScheduleAccess; error: unknown; retry: () => void } {
  const billing = trpc.subscription.billingEnabled.useQuery();
  const details = trpc.subscription.getDetails.useQuery();
  const { refetch: refetchBilling } = billing;
  const { refetch: refetchDetails } = details;
  const retry = React.useCallback(() => {
    void refetchBilling();
    void refetchDetails();
  }, [refetchBilling, refetchDetails]);
  return { access: scheduleAccess(billing, details), error: billing.error ?? details.error, retry };
}
