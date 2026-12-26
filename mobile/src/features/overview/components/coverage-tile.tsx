import type { Period } from '../period';
import { Gauge } from 'lucide-react-native';
import * as React from 'react';
import { View } from 'react-native';
import { StatTile } from '~/components/ui';
import { trpc } from '~/lib/api';
import { formatHours, formatPercent } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { coverageModel, coveragePeriod } from '../coverage';

/**
 * Dækningsgrad: logget tid ÷ normal arbejdstid (web's "Dækningsgrad").
 * Skjules for "År", uden arbejdstid og når serveren ikke kender tallet
 * (ældre selvhostet server), så kortet aldrig står med en fejl, brugeren
 * ikke kan gøre noget ved.
 */
export function CoverageTile({ period }: { period: Period }) {
  const cp = coveragePeriod(period);
  const query = trpc.coverage.getSummary.useQuery({ period: cp ?? 'week' }, { enabled: cp !== null, retry: false });
  const model = coverageModel(query.data);
  if (!cp || query.isError || (!query.isLoading && !model))
    return null;

  const hint = model
    ? [
        translate('overview.coverage_hint', { logged: formatHours(model.loggedHours), expected: formatHours(model.expectedHours) }),
        model.billableShare != null ? translate('overview.coverage_billable', { share: formatPercent(model.billableShare) }) : null,
      ].filter(Boolean).join(' · ')
    : undefined;

  return (
    <View className="mt-6">
      <StatTile
        label={translate('overview.coverage')}
        value={model ? formatPercent(model.fraction) : ''}
        hint={hint}
        icon={Gauge}
        tone={model?.low ? 'warning' : 'success'}
        loading={query.isLoading}
        error={query.isError}
        testID="overview-coverage"
      />
    </View>
  );
}
