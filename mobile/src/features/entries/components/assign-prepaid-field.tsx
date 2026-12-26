import type { PickerOption } from './picker-field';
import * as React from 'react';
import { Alert } from 'react-native';
import { useCapabilities } from '~/features/capabilities/use-capabilities';
import { errorMessage, trpc } from '~/lib/api';
import { formatHours } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { expectedDeduction } from '../prepaid-assign';
import { requiresConnection } from '../use-entries';
import { PickerField } from './picker-field';

/** Serverens loft for én tilknytning (`MAX_PREPAID_ASSIGN_SELECTION`). */
const MAX_ASSIGN = 200;

type Props = {
  ids: string[];
  /** De valgte poster: timer og nuværende kort giver det forventede træk. */
  entries: { hours: string; prepaidPackageId?: string | null }[];
  hours: number;
  /** Spærret, når en valgt post er låst af en faktura, eller en massehandling kører. */
  disabled: boolean;
  onAssign: (packageId: string) => void;
};

const OVER_KEY = {
  allow: 'entries.bulk_assign_over_allow',
  block: 'entries.bulk_assign_over_block',
  invoice: 'entries.bulk_assign_over_invoice',
} as const;

/**
 * "Træk på klippekort" i udvalgslinjen på Tid (web's massehandling). Viser
 * kun aktive, ikke-udløbne kort for de valgtes kunde; posterne skal høre til
 * samme kunde. Bekræftelsen skelner mellem den valgte tid og det forventede
 * træk efter kortets klipstørrelse og siger, hvad overtræksreglen gør, når
 * saldoen ikke rækker. Selve kaldet og kvitteringen ligger i `useBulkActions`.
 */
export function AssignPrepaidField({ ids, entries, hours, disabled, onAssign }: Props) {
  const caps = useCapabilities();
  const enabled = caps.isEnabled('klippekort') && ids.length > 0 && ids.length <= MAX_ASSIGN;
  const packages = trpc.prepaid.getPackagesForEntries.useQuery({ timeEntryIds: ids }, { enabled, retry: false });

  const options = React.useMemo<PickerOption[]>(
    () => (packages.data?.packages ?? []).map(p => ({
      value: p.id,
      label: p.name,
      sublabel: translate('entries.form.prepaid_remaining', { hours: formatHours(p.remainingHours) }),
    })),
    [packages.data],
  );

  if (!caps.isEnabled('klippekort'))
    return null;

  const confirm = (packageId: string | null) => {
    const pkg = packages.data?.packages.find(p => p.id === packageId);
    if (!pkg || requiresConnection(translate('entries.actions.assign_prepaid')))
      return;
    const expected = expectedDeduction(entries, pkg.id, pkg.clipSizeMinutes);
    const overKey = OVER_KEY[pkg.overdraftPolicy as keyof typeof OVER_KEY];
    const body = [
      translate('entries.bulk_assign_body', {
        selected: formatHours(hours),
        expected: formatHours(expected),
        remaining: formatHours(pkg.remainingHours),
      }),
      expected > pkg.remainingHours && overKey ? translate(overKey) : null,
    ].filter(Boolean).join(' ');
    Alert.alert(
      translate('entries.bulk_assign_title', { name: pkg.name }),
      body,
      [
        { text: translate('entries.actions.cancel'), style: 'cancel' },
        { text: translate('entries.actions.assign_prepaid'), onPress: () => onAssign(pkg.id) },
      ],
    );
  };

  const hint = ids.length > MAX_ASSIGN
    ? translate('entries.bulk_assign_too_many', { max: MAX_ASSIGN })
    : packages.isError
      ? errorMessage(packages.error)
      : packages.data && options.length === 0 ? translate('entries.bulk_assign_none') : undefined;

  return (
    <PickerField
      label={translate('entries.actions.assign_prepaid')}
      value={null}
      options={options}
      onChange={confirm}
      placeholder={translate('entries.form.prepaid')}
      disabled={disabled || options.length === 0}
      hint={ids.length > 0 ? hint : undefined}
      testID="bulk-prepaid"
    />
  );
}
