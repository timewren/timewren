import type { ReportTemplate, ScheduleFormat, ScheduleFormErrors, ScheduleFormValues, ScheduleFrequency } from './report-schedule-logic';
import { useRouter } from 'expo-router';
import { CalendarClock } from 'lucide-react-native';
import * as React from 'react';
import { Button, EmptyState, ErrorState, Input, ListSkeleton, Screen, Segmented, Select, Text } from '~/components/ui';
import { useFormDraft } from '~/features/drafts/use-form-draft';
import { errorMessage, trpc } from '~/lib/api';
import { translate } from '~/lib/i18n';
import { createInFlight } from '~/lib/in-flight';
import { showMessage, useReportLoad } from '~/lib/notify';
import { ScheduleGate } from './components/schedule-gate';
import {
  emptySchedule,
  formatLabel,
  isoWeekdayName,
  MAX_MONTH_DAY,
  MAX_WEEKDAY,
  periodHint,
  toCreateScheduleInput,
  validateSchedule,
} from './report-schedule-logic';
import { useReportTemplates } from './use-report-templates';

const FREQUENCIES: ScheduleFrequency[] = ['monthly', 'weekly'];
const FORMATS: ScheduleFormat[] = ['pdf', 'xlsx', 'csv'];

/** `createSchedule` indsætter en ny række pr. kald, så to tryk ville sende rapporten to gange. */
const createFlight = createInFlight<void>();

export function ReportScheduleFormScreen() {
  return (
    <Screen title={translate('reports.schedule.new')} back scrollProps={{ keyboardDismissMode: 'on-drag' }}>
      <ScheduleGate>
        <TemplateLoader />
      </ScheduleGate>
    </Screen>
  );
}

function TemplateLoader() {
  const { templates, isLoading, isError, error, retry } = useReportTemplates();
  useReportLoad({ isLoading, isError }, translate('common.loaded'));

  if (isLoading)
    return <ListSkeleton rows={4} />;
  if (isError)
    return <ErrorState message={errorMessage(error)} onRetry={retry} />;
  if (templates.length === 0)
    return <EmptyState icon={CalendarClock} title={translate('reports.schedule.no_templates_title')} description={translate('reports.schedule.no_templates_body')} />;
  return <ScheduleForm templates={templates} />;
}

function useCreateSchedule() {
  const router = useRouter();
  const utils = trpc.useUtils();
  const create = trpc.reports.createSchedule.useMutation();

  const save = (values: ScheduleFormValues & { templateId: string }, onSaved: () => void) =>
    createFlight('create', async () => {
      try {
        await create.mutateAsync(toCreateScheduleInput(values));
        onSaved();
        void utils.reports.listSchedules.invalidate();
        showMessage({ message: translate('reports.schedule.created'), type: 'success' });
        router.back();
      }
      catch (error) {
        showMessage({ message: errorMessage(error), type: 'danger' });
      }
    });

  return { save, saving: create.isPending };
}

function ScheduleForm({ templates }: { templates: ReportTemplate[] }) {
  const { save, saving } = useCreateSchedule();
  // Listen har standardskabelonen først, som web også vælger.
  const { values, setValues, clear } = useFormDraft<ScheduleFormValues>('reports/schedule/new', () => ({ ...emptySchedule(), templateId: templates[0].id }));
  const [errors, setErrors] = React.useState<ScheduleFormErrors>({});
  const patch = (next: Partial<ScheduleFormValues>) => setValues(prev => ({ ...prev, ...next }));
  const period = periodHint(templates.find(t => t.id === values.templateId)?.config);
  const weekly = values.frequency === 'weekly';
  const dayOptions = Array.from({ length: weekly ? MAX_WEEKDAY : MAX_MONTH_DAY }, (_, i) => ({
    value: i + 1,
    label: weekly ? isoWeekdayName(i + 1) : String(i + 1),
  }));

  const submit = () => {
    const next = validateSchedule(values);
    setErrors(next);
    if (Object.keys(next).length > 0 || !values.templateId)
      return;
    void save({ ...values, templateId: values.templateId }, clear);
  };

  return (
    <>
      <Select
        label={translate('reports.schedule.template')}
        value={values.templateId ?? undefined}
        options={templates.map(t => ({ value: t.id, label: t.name }))}
        placeholder={translate('reports.schedule.error_template')}
        error={errors.templateId}
        onSelect={value => patch({ templateId: String(value) })}
        testID="schedule-template"
      />
      {period
        ? <Text className="mb-4 text-[13px] text-muted-foreground" testID="schedule-period">{period}</Text>
        : null}
      <Segmented
        className="mb-3"
        options={FREQUENCIES.map(f => ({ value: f, label: translate(`recurring.frequency_${f}`) }))}
        value={values.frequency}
        // Dag 28 findes ikke på en uge, så dagen starter forfra som på web.
        onChange={frequency => patch({ frequency, sendDay: 1 })}
        testID="schedule-frequency"
      />
      <Select
        label={translate(weekly ? 'reports.schedule.weekday' : 'reports.schedule.month_day')}
        value={values.sendDay}
        options={dayOptions}
        error={errors.sendDay}
        onSelect={value => patch({ sendDay: Number(value) })}
        testID="schedule-day"
      />
      <Input
        label={translate('reports.schedule.recipients')}
        placeholder={translate('reports.schedule.recipients_placeholder')}
        value={values.recipients}
        onChangeText={recipients => patch({ recipients })}
        error={errors.recipients}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        testID="schedule-recipients"
      />
      <Text className="mb-1 text-sm text-foreground" tx="reports.schedule.format" />
      <Segmented
        options={FORMATS.map(f => ({ value: f, label: formatLabel(f) }))}
        value={values.format}
        onChange={format => patch({ format })}
        testID="schedule-format"
      />
      <Button className="mt-6" label={translate('reports.schedule.create')} loading={saving} onPress={submit} testID="schedule-submit" />
    </>
  );
}
