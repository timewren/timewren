import type { BilledState } from '../bulk-select';
import type { TimeEntry } from '../use-entries';
import * as React from 'react';
import { View } from 'react-native';
import { Button } from '~/components/ui';
import { translate } from '~/lib/i18n';
import { AssignPrepaidField } from './assign-prepaid-field';
import { BulkBar } from './bulk-bar';
import { Fab } from './fab';
import { MoveToProjectField } from './move-to-project-field';

type SelectToggleProps = {
  active: boolean;
  onPress: () => void;
};

/**
 * Headerens valg-knap. Kun dagsvisningen har den: uge- og månedsvisningen viser
 * dage, ikke poster, så der ville ikke være noget at vælge. Knappen sidder i
 * skærmens `right`, fordi den er en handling på hele skærmen — ikke endnu et
 * filter i den tætpakke af vælgere, skærmen allerede har.
 */
export function SelectToggle({ active, onPress }: SelectToggleProps) {
  return (
    <Button
      variant="ghost"
      label={translate(active ? 'entries.actions.cancel' : 'entries.bulk_pick')}
      onPress={onPress}
      testID="time-toggle-select"
    />
  );
}

type TimeFooterProps = {
  active: boolean;
  count: number;
  billedState: BilledState;
  busy: boolean;
  onMarkBilled: () => void;
  onDelete: () => void;
  onCancel: () => void;
  onRegister: () => void;
  canMove: boolean;
  onMove: (projectId: string) => void;
  chosenIds: string[];
  chosen: TimeEntry[];
  chosenHours: number;
  onAssign: (packageId: string) => void;
};

/**
 * Bundkanten: enten udvalgslinjen eller registrér-knappen — aldrig begge.
 *
 * De to låser hinanden, fordi de begge vil have bunden af skærmen: FAB'en over
 * udvalgslinjen ville skjule slet-knappen, og to trykflader oven på hinanden
 * er et dobbelttryk, man ikke har bedt om.
 */
export function TimeFooter(props: TimeFooterProps) {
  const { active, count, billedState, busy, onMarkBilled, onDelete, onCancel, onRegister, canMove, onMove, chosenIds, chosen, chosenHours, onAssign } = props;
  return active
    ? (
        <BulkBar
          count={count}
          billedState={billedState}
          busy={busy}
          onMarkBilled={onMarkBilled}
          onDelete={onDelete}
          onCancel={onCancel}
          extra={(
            <View className="flex-row gap-2">
              <View className="flex-1">
                <MoveToProjectField busy={busy} locked={count > 0 && !canMove} hasSelection={count > 0} onMove={onMove} />
              </View>
              <View className="flex-1">
                <AssignPrepaidField ids={chosenIds} entries={chosen} hours={chosenHours} disabled={!canMove || busy} onAssign={onAssign} />
              </View>
            </View>
          )}
        />
      )
    : <Fab onPress={onRegister} label={translate('entries.register')} testID="time-fab" />;
}
