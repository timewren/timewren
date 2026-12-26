import type { UseTimer } from '../use-timer';
import type { PickerSelection } from './project-picker-modal';
import * as Haptics from 'expo-haptics';
import { ChevronRight, Play, Square, Trash2 } from 'lucide-react-native';
import * as React from 'react';
import { Alert, Pressable, TextInput, View } from 'react-native';
import { useUniwind } from 'uniwind';
import { Button, Card, colors, Text, useModal } from '~/components/ui';
import { formatDuration } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { isLongSession } from '../long-session';
import { spokenElapsed } from '../timer-a11y';
import { selectionNames } from '../timer-logic';
import { useLongSessionSheet } from '../use-long-session-sheet';
import { useTimerTicker } from '../use-timer-ticker';
import { FavoritesRow } from './favorites-row';
import { LongSessionSheet } from './long-session-sheet';
import { ProjectPickerModal } from './project-picker-modal';
import { SaveFavoriteButton } from './save-favorite-button';
import { TimerActivityField } from './timer-activity-field';

/**
 * Fremhævet timer-kort: stor tæller, valgt kunde/projekt, redigérbar
 * beskrivelse og Start/Stop. Uden valgt projekt åbner Start vælgeren.
 * `controller` kommer fra ét `useTimer()` i skærmen, så reconcile kun kører én gang.
 */
export function TimerCard({ controller }: { controller: UseTimer }) {
  const { isRunning, timer, isBusy, start, stop, discard, updateDescription, switchTo } = controller;
  const picker = useModal();
  const longSheet = useLongSessionSheet(timer, (answer) => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    void stop(answer);
  });
  const selectionTriggerRef = React.useRef<View>(null);
  const startTriggerRef = React.useRef<View>(null);
  const { theme } = useUniwind();
  const dark = theme === 'dark';
  const muted = dark ? colors.neutral[400] : colors.neutral[500];

  const hasSelection = timer.projectId !== null || timer.clientId !== null;
  const selectionLabel = selectionNames(timer)
    || (hasSelection ? translate('timer.client_only') : (isRunning ? translate('timer.internal') : translate('timer.pick_client')));

  const onPicked = React.useCallback((sel: PickerSelection) => {
    if (isRunning) {
      void switchTo(sel);
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    void start({ ...sel, description: timer.description });
  }, [isRunning, start, switchTo, timer.description]);

  const onStart = () => {
    if (!hasSelection) {
      picker.presentFrom(() => startTriggerRef.current);
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    void start({ ...timer });
  };

  const onStop = async () => {
    // Glemt timer (#89): over grænsen spørger vi, før noget gemmes.
    if (isLongSession(timer)) {
      longSheet.open(timer);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await stop();
  };

  const onDiscard = () => {
    Alert.alert(translate('timer.discard_title'), translate('timer.discard_body'), [
      { text: translate('timer.cancel'), style: 'cancel' },
      { text: translate('timer.discard'), style: 'destructive', onPress: () => void discard() },
    ]);
  };

  return (
    <Card className={isRunning ? 'border border-primary-300 bg-primary-50 dark:border-primary-800 dark:bg-primary-900' : ''} testID="timer-card">
      {/* Status læses op sammen med tælleren (`spokenElapsed`), så den skjules her for skærmlæseren. */}
      <View className="flex-row items-center gap-2" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View className={`size-2.5 rounded-full ${isRunning ? 'bg-success-500' : 'bg-neutral-300 dark:bg-neutral-600'}`} />
        {/* neutral-600, ikke muted: grå på det blå kørende kort var under 4,5:1. */}
        <Text className="text-xs font-medium tracking-wide text-neutral-600 dark:text-neutral-300">
          {translate(isRunning ? 'timer.running' : 'timer.idle')}
        </Text>
      </View>

      <ElapsedText startTime={timer.startTime} baseSeconds={timer.baseSeconds} running={isRunning} />

      <Pressable
        ref={selectionTriggerRef}
        onPress={() => picker.presentFrom(() => selectionTriggerRef.current)}
        className="mt-3 min-h-12 flex-row items-center justify-between rounded-xl bg-background/60 px-3 py-2.5 active:opacity-70 dark:bg-card/60"
        accessibilityRole="button"
        testID="timer-selection"
      >
        <Text className="flex-1 text-base font-medium text-foreground">{selectionLabel}</Text>
        <ChevronRight size={18} color={muted} />
      </Pressable>

      <FavoritesRow controller={controller} disabled={isRunning || isBusy} />

      <TextInput
        value={timer.description}
        onChangeText={updateDescription}
        onEndEditing={() => isRunning && void switchTo({ description: timer.description })}
        placeholder={translate('timer.description_placeholder')}
        accessibilityLabel={translate('timer.description_label')}
        placeholderTextColor={muted}
        className="mt-2 rounded-xl bg-background/60 px-3 py-2.5 text-base text-foreground dark:bg-card/60"
        returnKeyType="done"
        testID="timer-description"
      />

      {isRunning ? <TimerActivityField key={timer.startTime} startTime={timer.startTime} projectId={timer.projectId} /> : null}
      {isRunning ? <SaveFavoriteButton selection={timer} /> : null}

      <TimerActions isRunning={isRunning} isBusy={isBusy} startRef={startTriggerRef} onStart={onStart} onStop={onStop} onDiscard={onDiscard} muted={muted} />

      <ProjectPickerModal ref={picker.ref} onDismiss={picker.restoreFocus} onSelect={onPicked} />
      <LongSessionSheet
        ref={longSheet.ref}
        session={longSheet.asked?.session ?? null}
        openedAt={longSheet.asked?.openedAt ?? null}
        onKeepAll={longSheet.keepAll}
        onSaveEnd={longSheet.saveEnd}
        onDismiss={longSheet.onDismiss}
      />
    </Card>
  );
}

/**
 * Kun tælleren tikker hvert sekund — resten af kortet og Hjem-skærmen gen-renderes ikke.
 */
function ElapsedText({ startTime, baseSeconds, running }: { startTime: string | null; baseSeconds: number; running: boolean }) {
  const elapsed = useTimerTicker(startTime, baseSeconds);
  return (
    <Text
      className={running ? 'mt-2 text-5xl font-bold tracking-tight text-foreground' : 'mt-2 text-3xl font-semibold tracking-tight text-muted-foreground'}
      style={{ fontVariant: ['tabular-nums'] }}
      // Ved de største skriftstørrelser brød "00:12:34" over flere linjer på en
      // smal skærm. Tallet er stort i forvejen, så det må vokse halvanden gang.
      maxFontSizeMultiplier={1.5}
      numberOfLines={1}
      adjustsFontSizeToFit
      accessibilityLabel={spokenElapsed(elapsed, running)}
      testID="timer-elapsed"
    >
      {formatDuration(elapsed)}
    </Text>
  );
}

type ActionsProps = {
  isRunning: boolean;
  isBusy: boolean;
  onStart: () => void;
  startRef: React.RefObject<View | null>;
  onStop: () => void;
  onDiscard: () => void;
  muted: string;
};

function TimerActions({ isRunning, isBusy, onStart, startRef, onStop, onDiscard, muted }: ActionsProps) {
  return (
    <View className="mt-3 flex-row items-center gap-2">
      {isRunning
        ? (
            <>
              <Button
                label={translate('timer.stop')}
                onPress={onStop}
                loading={isBusy}
                className="my-0 h-12 flex-1 bg-danger-600 dark:bg-danger-600"
                textClassName="text-white dark:text-white"
                testID="timer-stop"
              >
                <Square size={18} color={colors.white} fill={colors.white} />
                <Text className="ml-2 text-base font-semibold text-white">{translate('timer.stop')}</Text>
              </Button>
              <Pressable
                onPress={onDiscard}
                disabled={isBusy}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={translate('timer.discard')}
                className="size-12 items-center justify-center rounded-md active:bg-muted"
                testID="timer-discard"
              >
                <Trash2 size={20} color={muted} />
              </Pressable>
            </>
          )
        : (
            <Button
              ref={startRef}
              label={translate('timer.start')}
              onPress={onStart}
              loading={isBusy}
              className="my-0 h-12 flex-1"
              testID="timer-start"
            >
              <Play size={18} color={colors.white} fill={colors.white} />
              <Text className="ml-2 text-base font-semibold text-white">{translate('timer.start')}</Text>
            </Button>
          )}
    </View>
  );
}
