import type { OverdraftPolicy, PrepaidFormErrors, PrepaidFormValues } from './prepaid-form-logic';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as React from 'react';
import { KeyboardAvoidingView, Platform, Pressable, View } from 'react-native';
import { Button, ErrorState, Input, ListSkeleton, Screen, Segmented, Select, Switch, Text } from '~/components/ui';
import { conflictingFields, mergeChanges, useFormDraft } from '~/features/drafts/use-form-draft';
import { errorMessage, trpc } from '~/lib/api';
import { formatHours, formatMoney } from '~/lib/format';
import { translate } from '~/lib/i18n';
import { showMessage, useAnnounceLoaded } from '~/lib/notify';
import { CLIP_SIZES, emptyPrepaid, OVERDRAFT_POLICIES, prepaidValuesFrom, toPrepaidEditInput, toPrepaidInput, validatePrepaid } from './prepaid-form-logic';
import { addMonthsISO, parseDecimal } from './prepaid-logic';

/** Ny (`/prepaid/new`) eller redigér (`/prepaid/[id]/edit`). */
export function PrepaidFormScreen() {
  const { clientId, id } = useLocalSearchParams<{ clientId?: string; id?: string }>();
  if (id)
    return <EditPrepaid id={id} />;
  return <PrepaidForm initial={emptyPrepaid(clientId ?? null)} />;
}

function EditPrepaid({ id }: { id: string }) {
  // Altid en frisk hentning: en opfyldning på web må ikke skrives tilbage.
  const pkg = trpc.prepaid.getById.useQuery({ id }, { staleTime: 0 });
  useAnnounceLoaded(pkg, translate('common.loaded'));
  if (pkg.isLoading)
    return <Screen back title={translate('prepaid.edit_title')}><ListSkeleton rows={4} /></Screen>;
  // En fejlet genhentning må ikke tage formularen; gem henter selv kortet igen.
  if (!pkg.data)
    return <Screen back title={translate('prepaid.edit_title')}><ErrorState message={errorMessage(pkg.error)} onRetry={() => void pkg.refetch()} /></Screen>;
  return (
    <PrepaidForm
      key={pkg.data.id}
      initial={prepaidValuesFrom(pkg.data)}
      editing={{ id: pkg.data.id, usedHours: Number(pkg.data.usedHours) || 0, latest: prepaidValuesFrom(pkg.data) }}
    />
  );
}

type FormProps = {
  initial: PrepaidFormValues;
  /** Sat ved redigering: kortets id, brugte timer og værdierne, som serveren har dem nu. */
  editing?: { id: string; usedHours: number; latest: PrepaidFormValues };
};

function usePrepaidSave(editing: FormProps['editing'], clear: () => void) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const [checking, setChecking] = React.useState(false);
  const onSuccess = () => {
    clear();
    void utils.prepaid.invalidate();
    void utils.clients.invalidate();
    showMessage({ message: translate(editing ? 'prepaid.saved' : 'prepaid.created'), type: 'success' });
    router.back();
  };
  const onError = (error: unknown) => showMessage({ message: errorMessage(error), type: 'danger' });
  const create = trpc.prepaid.create.useMutation({ onSuccess, onError });
  const update = trpc.prepaid.update.useMutation({ onSuccess, onError });

  /** Kortet, som serveren har det lige nu; `null` (med besked), når det ikke kan hentes. */
  const fetchFresh = async (id: string) => {
    setChecking(true);
    try {
      return await utils.prepaid.getById.fetch({ id }, { staleTime: 0 });
    }
    catch (error) {
      onError(error);
      return null;
    }
    finally {
      setChecking(false);
    }
  };

  return { create: create.mutate, update: update.mutate, fetchFresh, pending: checking || create.isPending || update.isPending };
}

/** Feltnavnene i beskeden om, hvad der er ændret et andet sted. */
const FIELD_LABELS = {
  name: 'prepaid.name',
  clientId: 'prepaid.client',
  totalHours: 'prepaid.hours',
  hourlyRate: 'prepaid.hourly_rate',
  expiryDate: 'prepaid.expiry_date',
  description: 'prepaid.description',
  autoDeduct: 'prepaid.auto_deduct',
  overdraftPolicy: 'prepaid.overdraft_label',
  clipSizeMinutes: 'prepaid.clip_label',
} as const;

/** Felter med en værdi, der kan vises, som den står. */
const SHOWN_VALUES: readonly (keyof PrepaidFormValues)[] = ['name', 'totalHours', 'hourlyRate', 'expiryDate'];

function describeConflicts(fields: (keyof PrepaidFormValues)[], server: PrepaidFormValues): string {
  return fields
    .map(key => SHOWN_VALUES.includes(key) && server[key]
      ? `${translate(FIELD_LABELS[key])}: ${String(server[key])}`
      : translate(FIELD_LABELS[key]))
    .join(', ');
}

/** Kladdens nøgle. Hvert kort har sin egen, så et nyt korts kladde aldrig ender i et eksisterende. */
function draftName(editing: FormProps['editing']): string {
  return editing ? `prepaid/${editing.id}` : 'prepaid/new';
}

type Follow = {
  latest: PrepaidFormValues | undefined;
  base: PrepaidFormValues;
  values: PrepaidFormValues;
  rebase: (next: PrepaidFormValues) => void;
  /** Felter i en gendannet kladde, der siden er ændret et andet sted. */
  stale: (keyof PrepaidFormValues)[];
};

/** Uændrede felter følger serveren; rammer et svar noget, brugeren har rettet, siges det. */
function useFollowServer({ latest, base, values, rebase, stale }: Follow) {
  const [conflict, setConflict] = React.useState('');

  /** `true`, når samme felt er ændret begge steder, og brugeren ikke har set det. */
  const follow = (next: PrepaidFormValues) => {
    const fields = conflictingFields(base, values, next);
    if (fields.length > 0)
      setConflict(describeConflicts(fields, next));
    rebase(next);
    return fields.length > 0;
  };

  // Kun når serverens svar skifter; efter et gem står der ellers et ældre svar.
  const latestKey = latest ? JSON.stringify(latest) : '';
  const [seenKey, setSeenKey] = React.useState(latestKey);
  if (latest && latestKey !== seenKey) {
    setSeenKey(latestKey);
    follow(latest);
  }

  const [shownStale, setShownStale] = React.useState(stale);
  if (stale !== shownStale) {
    setShownStale(stale);
    setConflict(describeConflicts(stale, base));
  }

  return { conflict, setConflict, follow };
}

function PrepaidForm({ initial, editing }: FormProps) {
  // Kun et nyt kort har et forvalg fra ruten; ved redigering lægges kun de ændrede felter oven på serverens.
  const { values, setValues, clear, base, rebase, stale } = useFormDraft<PrepaidFormValues>(
    draftName(editing),
    () => initial,
    editing ? { edit: true } : { context: initial.clientId ?? undefined },
  );
  const [errors, setErrors] = React.useState<PrepaidFormErrors>({});
  const set = <K extends keyof PrepaidFormValues>(key: K) => (value: PrepaidFormValues[K]) =>
    setValues(prev => ({ ...prev, [key]: value }));
  const { create, update, fetchFresh, pending } = usePrepaidSave(editing, clear);
  const { conflict, setConflict, follow } = useFollowServer({ latest: editing?.latest, base, values, rebase, stale });

  const clients = trpc.clients.list.useQuery();
  const clientOptions = React.useMemo(
    () => (clients.data ?? []).filter(c => !c.isArchived).map(c => ({ value: c.id, label: c.name })),
    [clients.data],
  );
  const selectedClient = React.useMemo(() => clients.data?.find(c => c.id === values.clientId), [clients.data, values.clientId]);
  const suggestedRate = selectedClient?.defaultHourlyRate ?? null;

  const submit = async () => {
    const next = validatePrepaid(values);
    setErrors(next);
    if (Object.keys(next).length > 0)
      return;
    if (!editing) {
      create(toPrepaidInput(values));
      return;
    }
    const fresh = await fetchFresh(editing.id);
    if (!fresh)
      return;
    // API'et tager hele kortet, så det sendes som serverens friske med brugerens rettelser.
    const latest = prepaidValuesFrom(fresh);
    if (follow(latest))
      return;
    setConflict('');
    update({ id: editing.id, data: toPrepaidEditInput(mergeChanges(base, values, latest), fresh) });
  };

  const hours = parseDecimal(values.totalHours);
  const rate = parseDecimal(values.hourlyRate);
  const totalValue = hours !== null && rate !== null ? hours * rate : null;

  return (
    <Screen back title={translate(editing ? 'prepaid.edit_title' : 'prepaid.new_title')} scrollProps={{ keyboardDismissMode: 'on-drag' }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {editing && editing.usedHours > 0
          ? <UsedWarning used={editing.usedHours} total={hours} />
          : null}
        <Select
          label={translate('prepaid.client')}
          value={values.clientId ?? undefined}
          options={clientOptions}
          placeholder={translate('projects.select_client')}
          error={errors.clientId ?? (clients.isError ? translate('common.error_load') : undefined)}
          onSelect={v => set('clientId')(String(v))}
          testID="prepaid-client"
        />
        <Input label={translate('prepaid.name')} value={values.name} onChangeText={set('name')} error={errors.name} placeholder={translate('prepaid.name_placeholder')} testID="prepaid-name" />
        <Input label={translate('prepaid.hours')} value={values.totalHours} onChangeText={set('totalHours')} error={errors.totalHours} keyboardType="decimal-pad" testID="prepaid-hours" />
        <Input
          label={translate('prepaid.hourly_rate')}
          value={values.hourlyRate}
          onChangeText={set('hourlyRate')}
          error={errors.hourlyRate}
          keyboardType="decimal-pad"
          placeholder={suggestedRate ? formatMoney(suggestedRate) : undefined}
          testID="prepaid-rate"
        />
        {suggestedRate && !values.hourlyRate
          ? (
              <Pressable onPress={() => set('hourlyRate')(suggestedRate)} className="-mt-1 mb-2" accessibilityRole="button" testID="prepaid-use-client-rate">
                <Text className="text-xs text-primary-600 dark:text-primary-400">{translate('projects.rate_inherit_client', { rate: formatMoney(suggestedRate) })}</Text>
              </Pressable>
            )
          : null}
        {totalValue !== null
          ? <Text className="mb-2 text-sm text-muted-foreground">{`${translate('prepaid.total_value')}: ${formatMoney(totalValue)} (${formatHours(hours ?? 0)})`}</Text>
          : null}
        <Input label={translate('prepaid.expiry_date')} value={values.expiryDate} onChangeText={set('expiryDate')} error={errors.expiryDate} placeholder={translate('prepaid.expiry_hint')} autoCapitalize="none" testID="prepaid-expiry" />
        <ExpiryShortcuts hasValue={!!values.expiryDate} onPick={set('expiryDate')} />
        <View className="mb-3">
          <Switch checked={values.autoDeduct} onChange={set('autoDeduct')} accessibilityLabel={translate('prepaid.auto_deduct')} label={translate('prepaid.auto_deduct')} testID="prepaid-auto-deduct" />
          <Text className="mt-1 text-xs text-muted-foreground">{translate('prepaid.auto_deduct_hint')}</Text>
        </View>
        <PolicyFields values={values} onPolicy={set('overdraftPolicy')} onClip={set('clipSizeMinutes')} />
        <Input label={translate('prepaid.description')} value={values.description} onChangeText={set('description')} multiline style={{ minHeight: 80, textAlignVertical: 'top' }} testID="prepaid-description" />
        {conflict
          ? <Text className="mt-3 text-sm text-danger-600" accessibilityRole="alert" testID="prepaid-conflict">{translate('prepaid.changed_elsewhere', { fields: conflict })}</Text>
          : null}
        <Button label={translate(editing ? 'prepaid.save' : 'prepaid.create')} loading={pending} onPress={() => void submit()} className="mt-4 rounded-xl bg-primary-600" textClassName="text-white" testID="prepaid-submit" />
      </KeyboardAvoidingView>
    </Screen>
  );
}

/** Som web: brugte timer bliver stående, og resten regnes af den nye total. */
function UsedWarning({ used, total }: { used: number; total: number | null }) {
  return (
    <View className="mb-3 rounded-lg border border-warning-500 p-3" testID="prepaid-used-warning">
      <Text className="text-sm text-foreground">{translate('prepaid.used_warning', { used: formatHours(used) })}</Text>
      {total !== null
        ? <Text className="mt-1 text-xs text-muted-foreground">{translate('prepaid.used_left', { used: formatHours(used), left: formatHours(total - used) })}</Text>
        : null}
    </View>
  );
}

type PolicyProps = {
  values: PrepaidFormValues;
  onPolicy: (policy: OverdraftPolicy) => void;
  onClip: (minutes: string) => void;
};

/** Når kortet løber tomt, og hvordan træk rundes op. Standard: afvis og præcise timer. */
function PolicyFields({ values, onPolicy, onClip }: PolicyProps) {
  const policies = React.useMemo(
    () => OVERDRAFT_POLICIES.map(value => ({ value, label: translate(`prepaid.overdraft_${value}`) })),
    [],
  );
  const clips = React.useMemo(() => {
    const sizes: string[] = [...CLIP_SIZES];
    // Et kort fra web kan have en anden klipstørrelse; den skal kunne beholdes.
    if (values.clipSizeMinutes && !sizes.includes(values.clipSizeMinutes))
      sizes.push(values.clipSizeMinutes);
    return sizes.map(value => ({
      value,
      label: value ? translate('prepaid.clip_minutes', { minutes: value }) : translate('prepaid.clip_exact'),
    }));
  }, [values.clipSizeMinutes]);
  return (
    <View className="mb-3">
      <Text className="mb-1 text-sm font-medium text-muted-foreground">{translate('prepaid.overdraft_label')}</Text>
      <Segmented options={policies} value={values.overdraftPolicy} onChange={onPolicy} testID="prepaid-overdraft" />
      <Text className="mt-1 mb-3 text-xs text-muted-foreground">{translate(`prepaid.overdraft_${values.overdraftPolicy}_hint`)}</Text>
      <Text className="mb-1 text-sm font-medium text-muted-foreground">{translate('prepaid.clip_label')}</Text>
      <Segmented options={clips} value={values.clipSizeMinutes} onChange={onClip} testID="prepaid-clip" />
    </View>
  );
}

function ExpiryShortcuts({ hasValue, onPick }: { hasValue: boolean; onPick: (iso: string) => void }) {
  return (
    <View className="mb-3 flex-row gap-2">
      {[3, 6, 12].map(months => (
        <Button
          key={months}
          variant="outline"
          size="sm"
          fullWidth={false}
          label={translate('prepaid.plus_months', { months })}
          onPress={() => onPick(addMonthsISO(months))}
          className="rounded-full"
          testID={`prepaid-expiry-${months}`}
        />
      ))}
      {hasValue
        ? <Button variant="ghost" size="sm" fullWidth={false} label={translate('prepaid.no_expiry')} onPress={() => onPick('')} testID="prepaid-expiry-clear" />
        : null}
    </View>
  );
}
