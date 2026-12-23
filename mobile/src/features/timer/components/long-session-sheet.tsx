import type { BottomSheetModal } from '@gorhom/bottom-sheet';
import type { EndStep } from '../long-session';
import type { TimerPersisted } from '../timer-logic';
import * as React from 'react';
import { View } from 'react-native';
import { useUniwind } from 'uniwind';
import { Button, colors, Modal, Text } from '~/components/ui';
import { formatDateRelative, formatHours, formatTime } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { announce } from '~/lib/notify';
import { canStepEndAt, clampEndAt, clockOccurrence, defaultEndAt, stepEndAt } from '../long-session';
import { computeElapsedSeconds } from '../timer-logic';

type Session = Pick<TimerPersisted, 'startTime' | 'baseSeconds'>;

type Props = {
  ref: React.RefObject<BottomSheetModal | null>;
  /** Sessionen, som den så ud, da arket blev åbnet. `null` = lukket. */
  session: Session | null;
  /** Hvornår arket blev åbnet: tidsvælgerens udgangspunkt og loft. */
  openedAt: Date | null;
  onKeepAll: () => void;
  onSaveEnd: (endAt: Date) => void;
  onDismiss?: () => void;
};

/**
 * Spørgsmålet ved stop af en lang session (#89): gem hele tiden, eller ret
 * sluttidspunktet. Lukkes arket uden valg, gemmes intet, og timeren kører videre.
 *
 * Sluttiden vælges med trinknapper for dag, time og minut (appen har ingen
 * native tidsvælger). Vælgeren holder altid et gyldigt tidspunkt mellem start
 * og åbning, så der er intet at skrive forkert. Arket ruller, så knapperne kan
 * nås ved stor systemtekst.
 */
export function LongSessionSheet({ ref, session, openedAt, onKeepAll, onSaveEnd, onDismiss }: Props) {
  const { theme } = useUniwind();
  const dark = theme === 'dark';
  const hours = session && openedAt ? computeElapsedSeconds(session, openedAt.getTime()) / 3600 : 0;
  return (
    <Modal
      ref={ref}
      snapPoints={['75%']}
      scrollable
      title={translate('timer.long.title', { hours: formatHours(hours) })}
      onDismiss={onDismiss}
      backgroundStyle={{ backgroundColor: dark ? colors.neutral[900] : colors.white }}
    >
      {session && openedAt && (
        <LongSessionChoices
          key={openedAt.getTime()}
          session={session}
          openedAt={openedAt}
          onKeepAll={onKeepAll}
          onSaveEnd={onSaveEnd}
        />
      )}
    </Modal>
  );
}

type ChoicesProps = {
  session: Session;
  openedAt: Date;
  onKeepAll: () => void;
  onSaveEnd: (endAt: Date) => void;
};

function LongSessionChoices({ session, openedAt, onKeepAll, onSaveEnd }: ChoicesProps) {
  const [endMs, setEndMs] = React.useState(() => defaultEndAt(session, openedAt));
  const startTime = session.startTime ?? openedAt;
  const started = `${formatDateRelative(startTime)} ${formatTime(startTime)}`;
  const endHours = computeElapsedSeconds(session, endMs) / 3600;
  const allHours = computeElapsedSeconds(session, openedAt.getTime()) / 3600;
  const clock = clockLabel(endMs);

  const step = (kind: EndStep, dir: 1 | -1) => {
    const next = stepEndAt(session, { from: endMs, step: kind, dir }, openedAt);
    setEndMs(next);
    // Skærmlæseren skal høre det nye tidspunkt; knappen siger kun "en time tidligere".
    announce(`${formatDateRelative(next)} ${clockLabel(next)}`);
  };
  const canEarlier = canStepEndAt(session, { from: endMs, dir: -1 }, openedAt);
  const canLater = canStepEndAt(session, { from: endMs, dir: 1 }, openedAt);

  return (
    <View className="gap-3 px-4 pb-6">
      <Text className="text-base text-foreground">{translate('timer.long.body')}</Text>
      <Text className="text-sm text-muted-foreground" testID="long-session-started">{translate('timer.long.started', { start: started })}</Text>
      <View className="gap-2">
        <Text className="text-sm font-medium text-muted-foreground">{translate('timer.long.end_label')}</Text>
        <View className="flex-row items-center gap-2">
          <StepButton label="‹" a11y={translate('timer.long.day_earlier')} disabled={!canEarlier} onPress={() => step('day', -1)} testID="long-session-day-earlier" />
          <Text className="flex-1 text-center text-base font-medium text-foreground" testID="long-session-end-day">
            {formatDateRelative(endMs)}
          </Text>
          <StepButton label="›" a11y={translate('timer.long.day_later')} disabled={!canLater} onPress={() => step('day', 1)} testID="long-session-day-later" />
        </View>
        <View className="flex-row items-center gap-2">
          <StepButton label={translate('timer.long.hour_minus')} a11y={translate('timer.long.hour_earlier')} disabled={!canEarlier} onPress={() => step('hour', -1)} testID="long-session-hour-earlier" />
          <StepButton label={translate('timer.long.minute_minus')} a11y={translate('timer.long.minute_earlier')} disabled={!canEarlier} onPress={() => step('minute', -1)} testID="long-session-minute-earlier" />
          <Text className="flex-1 text-center text-2xl font-semibold text-foreground" testID="long-session-end-clock">
            {clock}
          </Text>
          <StepButton label={translate('timer.long.minute_plus')} a11y={translate('timer.long.minute_later')} disabled={!canLater} onPress={() => step('minute', 1)} testID="long-session-minute-later" />
          <StepButton label={translate('timer.long.hour_plus')} a11y={translate('timer.long.hour_later')} disabled={!canLater} onPress={() => step('hour', 1)} testID="long-session-hour-later" />
        </View>
      </View>
      <Button
        label={translate('timer.long.save_end', { hours: formatHours(endHours) })}
        // Vælgeren holder sig inden for sessionen; klemningen er kun en sidste vagt.
        onPress={() => onSaveEnd(clampEndAt(session, new Date(endMs), new Date()))}
        className="my-0 h-12"
        testID="long-session-save-end"
      />
      <Button
        variant="outline"
        label={translate('timer.long.keep_all', { hours: formatHours(allHours) })}
        onPress={onKeepAll}
        className="my-0 h-12"
        testID="long-session-keep-all"
      />
    </View>
  );
}

/** "02:30", eller "02:30 (anden gang …)", når klokkeslættet findes to gange ved skift til vintertid. */
function clockLabel(ms: number): string {
  const occurrence = clockOccurrence(ms);
  if (!occurrence)
    return formatTime(ms);
  return translate(occurrence === 'first' ? 'timer.long.clock_first' : 'timer.long.clock_second', { time: formatTime(ms) });
}

type StepButtonProps = { label: string; a11y: string; disabled: boolean; onPress: () => void; testID: string };

function StepButton({ label, a11y, disabled, onPress, testID }: StepButtonProps) {
  return (
    <Button
      variant="outline"
      fullWidth={false}
      label={label}
      accessibilityLabel={a11y}
      disabled={disabled}
      onPress={onPress}
      className="my-0 px-3"
      testID={testID}
    />
  );
}
