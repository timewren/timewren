import type { EntryFilter } from './entry-filter';
import type { PeriodMode } from './period';
import type { TimeEntry } from './use-entries';
import { useRouter } from 'expo-router';
import * as React from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { EmptyState, ErrorState, Screen, Segmented, useModal } from '~/components/ui';
import { OfflineBanner } from '~/features/offline/components/offline-banner';
import { OfflineReadNotice } from '~/features/offline/components/offline-read-notice';
import { useEntriesWithPending, usePendingDeletes, usePendingEntries } from '~/features/offline/use-pending-entries';
import { trpc, useIsOnline } from '~/lib/api';
import { offlineReads } from '~/lib/api/offline-read-runtime';
import { useProjectChoices } from '~/lib/api/use-offline-read';
import { toISODate } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { useAnnounceLoaded } from '~/lib/notify';
import { DayView } from './components/day-view';
import { EntryActionsSheet } from './components/entry-actions-sheet';
import { EntryFilters } from './components/entry-filters';
import { MonthView } from './components/month-view';
import { PeriodHeader } from './components/period-header';
import { SelectToggle, TimeFooter } from './components/time-selection';
import { WeekView } from './components/week-view';
import { ALL_BILLABLE, ALL_BILLED, applyLocalFilters, entriesQueryInput, filterHidesAll, hasActiveFilter, NO_FILTER } from './entry-filter';
import { dateKey, entriesOnDay, fetchRange, isSameDate, parseDateKey, periodTitle, shiftPeriod } from './period';
import { useCopyWeek } from './use-copy-week';
import { confirmDelete, useEntriesInRange, useEntryActions } from './use-entries';
import { useEntrySelection } from './use-entry-selection';

const SWIPE_THRESHOLD = 60;

function periodContainsToday(mode: PeriodMode, date: Date): boolean {
  const today = new Date();
  const { start, end } = fetchRange(mode, date);
  if (mode === 'day')
    return isSameDate(date, today);
  return today >= start && today <= end;
}

/** Periode-state + swipe/pil-navigation. */
function usePeriod() {
  const online = useIsOnline();
  const [initial] = React.useState(() => {
    const today = new Date();
    const { start, end } = fetchRange('day', today);
    if (online || offlineReads.read(['time.list', entriesQueryInput({ start, end })]))
      return { mode: 'day' as const, date: today };
    const cached = offlineReads.latestPeriod();
    if (!cached?.startDate || !cached.endDate)
      return { mode: 'day' as const, date: today };
    const date = parseDateKey(cached.startDate);
    const isMonth = dateKey(fetchRange('month', date).end) === cached.endDate
      && dateKey(fetchRange('month', date).start) === cached.startDate;
    return { mode: isMonth ? 'month' as const : 'week' as const, date, projectId: cached.projectId ?? undefined };
  });
  const [mode, setMode] = React.useState<PeriodMode>(initial.mode);
  const [date, setDate] = React.useState(initial.date);
  const go = React.useCallback((direction: 1 | -1) => setDate(d => shiftPeriod(mode, d, direction)), [mode]);
  const today = React.useCallback(() => setDate(new Date()), []);
  const openDay = React.useCallback((day: Date) => {
    setDate(day);
    setMode('day');
  }, []);
  const gesture = React.useMemo(
    () => Gesture.Pan()
      .runOnJS(true)
      .activeOffsetX([-24, 24])
      .failOffsetY([-16, 16])
      .onEnd((e) => {
        if (e.translationX < -SWIPE_THRESHOLD)
          go(1);
        else if (e.translationX > SWIPE_THRESHOLD)
          go(-1);
      }),
    [go],
  );
  return { mode, setMode, date, go, today, openDay, gesture, initialProjectId: initial.projectId };
}

/**
 * Filteret skjuler alt. Den normale tom-tilstand må ikke bruges her — den
 * siger "Der er ikke registreret tid i denne periode" og tilbyder at registrere,
 * hvilket er en påstand om brugerens egen dag, filteret nu skjuler.
 */
function FilteredEmpty({ onClear }: { onClear: () => void }) {
  return (
    <EmptyState
      title={translate('entries.empty_filtered_title')}
      description={translate('entries.empty_filtered_body')}
      action={{ label: translate('entries.clear_filter'), onPress: onClear, testID: 'time-clear-filter' }}
      compact
    />
  );
}

type TimeHeaderProps = {
  mode: PeriodMode;
  date: Date;
  period: ReturnType<typeof usePeriod>;
  onMode: (mode: 'day' | 'week' | 'month') => void;
};

/**
 * Offline-banner, periodevælger og periode-navigation — det, der skal blive
 * stående. Filtrene ligger i det scrollende indhold: de tre felter fyldte
 * ~270 pt i den faste header, så på en iPhone SE (og med stor skrift) var
 * der næsten ingen plads tilbage til selve posterne.
 */
function TimeHeader({ mode, date, period, onMode }: TimeHeaderProps) {
  const options = React.useMemo(() => [
    { value: 'day' as const, label: translate('entries.day') },
    { value: 'week' as const, label: translate('entries.week') },
    { value: 'month' as const, label: translate('entries.month') },
  ], []);
  return (
    <View className="gap-3">
      <OfflineBanner className="mb-0" />
      <Segmented options={options} value={mode} onChange={onMode} testID="time-mode" />
      <PeriodHeader
        title={periodTitle(mode, date)}
        showToday={!periodContainsToday(mode, date)}
        onPrev={() => period.go(-1)}
        onNext={() => period.go(1)}
        onToday={period.today}
      />
    </View>
  );
}

type TimeContentProps = {
  isError: boolean;
  hidesAll: boolean;
  onRetry: () => void;
  onClearFilter: () => void;
  children: React.ReactNode;
};

/**
 * Fejl, tom-tilstand eller indhold — i den rækkefølge.
 *
 * Uden denne tjek lå de tre tilstande i én ternær inde i skærmen, hvor den
 * fyldte flere linjer end selve visningen. Rækkefølgen er vigtig: en fejl må
 * aldrig erstattes af "ingen data", og et filter må aldrig skjule en fejl.
 */
function TimeContent({ isError, hidesAll, onRetry, onClearFilter, children }: TimeContentProps) {
  if (isError)
    return <ErrorState onRetry={onRetry} />;
  if (hidesAll)
    return <FilteredEmpty onClear={onClearFilter} />;
  return <>{children}</>;
}

export function TimeScreen() {
  const router = useRouter();
  const period = usePeriod();
  const { mode, date } = period;
  const range = React.useMemo(() => fetchRange(mode, date), [mode, date]);
  const [filter, setFilter] = React.useState<EntryFilter>(() => ({ ...NO_FILTER, projectId: period.initialProjectId ?? NO_FILTER.projectId }));
  const query = useEntriesInRange(range, filter);
  const projects = useProjectChoices();
  const pendingDeletes = usePendingDeletes();
  // Ventende rettelser lægges ovenpå serverens data, så en offline-redigering
  // viser den nye værdi med en "venter"-badge frem for de gamle tal.
  const entries = useEntriesWithPending(
    (query.data?.entries ?? []).filter(e => !pendingDeletes.has(e.id)),
  );
  // Fakturerbarhed og faktureret-status filtreres lokalt over de poster der
  // allerede er hentet, så query-nøglen og kaldet er uændrede — se
  // `matchesBillable`/`matchesBilled` for hvorfor serverens kolonner ikke kan
  // bruges i query-inputtet.
  const visible = React.useMemo(() => applyLocalFilters(entries, filter), [entries, filter]);
  const dayEntries = React.useMemo(() => entriesOnDay(visible, date), [visible, date]);
  const pendingEntries = usePendingEntries(dateKey(date));
  const visiblePending = React.useMemo(() => applyLocalFilters(pendingEntries, filter), [pendingEntries, filter]);
  const isCurrentWeek = periodContainsToday('week', date);
  const goal = trpc.time.weeklyGoalProgress.useQuery(undefined, { enabled: mode === 'week' && isCurrentWeek });
  // Kalenderen er skærmens skeleton-gate. Uge-Målet er et sekundært kort, så det
  // skal ikke holde "indlæst" tilbage — men det slås kun fra i ugetilstand.
  useAnnounceLoaded(query, translate('common.loaded'));
  const copyWeek = useCopyWeek(date);
  const actions = useEntryActions();
  const sheet = useModal();
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const selected = visible.find(entry => entry.id === selectedId) ?? null;
  const selection = useEntrySelection(visible);
  // Uge- og månedsvisningen viser dage, ikke poster, så valget har ingen steder
  // at sidde. Skift til dem afslutter udvalgstilstanden frem for at efterlade en
  // tom udvalgelse, der dukker op igen når brugeren går tilbage til dagen.
  const changeMode = (next: 'day' | 'week' | 'month') => {
    period.setMode(next);
    selection.leave();
  };

  const openEntry = (entry: TimeEntry) => selection.press(entry, () => router.push(`/entries/${entry.id}`));
  const openActions = (entry: TimeEntry, getTrigger: Parameters<typeof sheet.presentFrom>[0]) => {
    setSelectedId(entry.id);
    sheet.presentFrom(getTrigger);
  };
  const register = () => router.push({ pathname: '/entries/new', params: { date: toISODate(date) } });

  // Ugemålet kommer fra serveren og er derfor UFILTERET, mens "Uge i alt" er
  // summen af den filtrerede liste. Med et filter ville de stride mod
  // hinanden (målet over 100 % ved en halv liste), så `WeekView` viser så i
  // stedet antal poster, som passer med rækkerne.
  const goalForView = filter.billable === ALL_BILLABLE && filter.billed === ALL_BILLED ? goal.data : undefined;

  const header = (
    <TimeHeader mode={mode} date={date} period={period} onMode={changeMode} />
  );

  // Uge- og månedsvisningen henter ikke ventende offline-oprettelser, så de
  // tæller kun med i dagsvisningen, hvor de står i rækken.
  const hidesAll = filterHidesAll({
    active: hasActiveFilter(filter),
    visible: visible.length,
    pending: mode === 'day' ? visiblePending.length : 0,
  });

  const body = mode === 'day'
    ? <DayView entries={dayEntries} pending={visiblePending} isLoading={query.isLoading} onPressEntry={openEntry} onLongPressEntry={openActions} onRegister={register} selectedIds={selection.active ? selection.ids : undefined} />
    : mode === 'week'
      ? <WeekView date={date} entries={visible} isLoading={query.isLoading} goal={goalForView} onSelectDay={period.openDay} onCopyWeek={copyWeek.run} copying={copyWeek.isPending} />
      : <MonthView date={date} entries={visible} isLoading={query.isLoading} onSelectDay={period.openDay} />;

  return (
    <GestureDetector gesture={period.gesture}>
      <View className="flex-1">
        <Screen
          title={translate('entries.title')}
          right={mode === 'day' ? <SelectToggle active={selection.active} onPress={selection.active ? selection.leave : selection.start} /> : undefined}
          header={header}
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
          contentContainerClassName={selection.active ? 'px-4 pb-72' : 'px-4 pb-28'}
        >
          <EntryFilters filter={filter} onChange={setFilter} projects={projects.data ?? []} projectsError={projects.offline ? !projects.data : projects.isError} />
          {query.offline && <OfflineReadNotice savedAt={query.savedAt} />}
          {(!query.offline || query.data || (mode === 'day' && visiblePending.length > 0)) && (
            <TimeContent isError={!query.offline && query.isError} hidesAll={hidesAll} onRetry={() => void query.refetch()} onClearFilter={() => setFilter(NO_FILTER)}>
              {body}
            </TimeContent>
          )}
        </Screen>
        <TimeFooter active={selection.active} count={selection.chosenIds.length} billedState={selection.billedState} busy={selection.busy} onMarkBilled={selection.markBilled} onDelete={selection.deleteChosen} onCancel={selection.leave} onRegister={register} canMove={selection.canMove} onMove={selection.moveChosen} chosenIds={selection.chosenIds} chosen={selection.chosen} chosenHours={selection.chosenHours} onAssign={selection.assignChosen} />

        <EntryActionsSheet
          ref={sheet.ref}
          onDismiss={sheet.restoreFocus}
          entry={selected}
          onEdit={(entry) => {
            sheet.clearReturnFocus();
            openEntry(entry);
          }}
          onDuplicate={e => actions.duplicate(e.id)}
          onToggleBillable={e => actions.toggleBillable(e.id, e.isBillable === false)}
          onSetBilled={(e, isBilled) => void actions.setBilled(e.id, isBilled)}
          onDelete={e => confirmDelete(() => actions.removeOrQueue(e.id))}
        />
      </View>
    </GestureDetector>
  );
}
