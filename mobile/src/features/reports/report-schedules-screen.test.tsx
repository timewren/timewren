import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as React from 'react';
import { RefreshControl } from 'react-native';
import i18n from '~/lib/i18n';
import { fireEvent, screen, setup, waitFor } from '~/lib/test-utils';
import { ScheduleLink } from './components/schedule-link';
import { ReportScheduleFormScreen } from './report-schedule-form-screen';
import { ReportSchedulesScreen } from './report-schedules-screen';

const mockList = jest.fn();
const mockToggle = jest.fn();
const mockCreate = jest.fn();
const mockTemplates = jest.fn();
const mockSeed = jest.fn();
const mockBilling = jest.fn();
const mockDetails = jest.fn();
const mockModule = jest.fn();
const mockToast = jest.fn();
const mockPush = jest.fn();
const mockBack = jest.fn();

// Rigtig React Query under tRPC-navnene, så indlæsning, fejl og genhentning er ægte.
jest.mock('~/lib/api', () => {
  const rq = jest.requireActual('@tanstack/react-query');
  const query = (key: string, run: () => unknown) => ({
    useQuery: (_input?: unknown, options?: object) => rq.useQuery({ ...options, queryKey: [key], queryFn: async () => run() }),
  });
  const mutation = (run: (input: unknown) => unknown) => ({
    useMutation: (options: object) => rq.useMutation({ ...options, mutationFn: async (input: unknown) => run(input) }),
  });
  return {
    errorMessage: (error: Error) => error.message,
    isTRPCClientError: (error: object) => 'data' in error,
    trpc: {
      useUtils: () => {
        const client = rq.useQueryClient();
        return { reports: { listSchedules: { invalidate: () => client.invalidateQueries({ queryKey: ['schedules'] }) } } };
      },
      subscription: {
        billingEnabled: query('billing', () => mockBilling()),
        getDetails: query('details', () => mockDetails()),
      },
      reports: {
        listSchedules: query('schedules', () => mockList()),
        toggleSchedule: mutation(input => mockToggle(input)),
        createSchedule: mutation(input => mockCreate(input)),
      },
      reportTemplates: {
        list: query('templates', () => mockTemplates()),
        ensureSeeded: mutation(() => mockSeed()),
      },
    },
  };
});
jest.mock('~/features/capabilities/use-capabilities', () => ({
  useCapabilities: () => ({ isEnabled: () => mockModule() }),
}));
jest.mock('~/lib/notify', () => ({
  showMessage: (...args: unknown[]) => mockToast(...args),
  useReportLoad: () => {},
}));
jest.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {} }), useRouter: () => ({ back: mockBack, push: mockPush }) }));

const PAID = { status: 'active', isFree: false, isTrialExpired: false, pastDueSince: null };
const FREE = { ...PAID, status: 'free', isFree: true };
const TEMPLATES = [
  { id: 't1', name: 'Internt overblik', config: { filters: { dateRange: 'thisMonth' } } },
  { id: 't2', name: 'Til kunde', config: { filters: { dateRange: 'lastMonth' } } },
];

function schedule(partial: Record<string, unknown> = {}) {
  return {
    id: 's1',
    templateName: 'Til kunde',
    frequency: 'monthly',
    sendDay: 1,
    recipients: ['kunde@firma.dk', 'bogholder@firma.dk'],
    format: 'xlsx',
    isActive: true,
    lastSentAt: null,
    ...partial,
  };
}

function open(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  return setup(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(async () => {
  await i18n.changeLanguage('da');
  jest.clearAllMocks();
  mockModule.mockReturnValue(true);
  mockBilling.mockReturnValue({ enabled: true });
  mockDetails.mockReturnValue(PAID);
  mockList.mockReturnValue([schedule()]);
  mockTemplates.mockReturnValue(TEMPLATES);
  mockToggle.mockReturnValue({ success: true });
  mockCreate.mockReturnValue({ id: 'ny' });
  mockSeed.mockReturnValue({ seeded: true });
});

describe('listen', () => {
  it('viser hyppighed, dag, format, modtagere, tilstand og sidste afsendelse', async () => {
    open(<ReportSchedulesScreen />);

    expect(await screen.findByText('Til kunde')).toBeOnTheScreen();
    expect(screen.getByText('Den 1. hver måned, Excel')).toBeOnTheScreen();
    expect(screen.getByText('kunde@firma.dk, bogholder@firma.dk')).toBeOnTheScreen();
    expect(screen.getByText('Ikke sendt endnu')).toBeOnTheScreen();
    expect(screen.getByText('Aktiv')).toBeOnTheScreen();
  });

  it.each([
    [true, 'På pause'],
    [false, 'Aktiv'],
  ])('skifter fra isActive=%s og viser serverens nye tilstand', async (isActive, label) => {
    mockList.mockReturnValueOnce([schedule({ isActive })]).mockReturnValue([schedule({ isActive: !isActive })]);
    open(<ReportSchedulesScreen />);

    fireEvent.press(await screen.findByTestId('schedule-toggle-s1'));

    expect(await screen.findByText(label)).toBeOnTheScreen();
    expect(mockToggle).toHaveBeenCalledWith({ id: 's1', isActive: !isActive });
  });

  it('henter listen igen, når man trækker ned', async () => {
    mockList.mockReturnValueOnce([schedule()]).mockReturnValue([schedule({ isActive: false })]);
    open(<ReportSchedulesScreen />);
    expect(await screen.findByText('Aktiv')).toBeOnTheScreen();

    await React.act(async () => screen.UNSAFE_getByType(RefreshControl).props.onRefresh());

    expect(await screen.findByText('På pause')).toBeOnTheScreen();
    expect(mockList).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(false));
  });

  it('melder fejlen, når pausen ikke lykkes', async () => {
    mockToggle.mockImplementation(() => {
      throw new Error('Serverfejl');
    });
    open(<ReportSchedulesScreen />);

    fireEvent.press(await screen.findByTestId('schedule-toggle-s1'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({ message: 'Serverfejl', type: 'danger' }));
    expect(screen.getByText('Aktiv')).toBeOnTheScreen();
  });

  it('forklarer sig uden «Prøv igen», når serveren ikke kender proceduren', async () => {
    mockList.mockImplementation(() => {
      throw Object.assign(new Error('No procedure found'), { data: { code: 'NOT_FOUND' } });
    });
    open(<ReportSchedulesScreen />);

    expect(await screen.findByText('Serveren understøtter ikke planlagte rapporter.')).toBeOnTheScreen();
    expect(screen.queryByTestId('retry')).toBeNull();
    expect(screen.queryByTestId('schedule-new')).toBeNull();
  });
});

describe('adgang', () => {
  it('skjuler linket på Gratis, og ruten henter ikke listen', async () => {
    mockDetails.mockReturnValue(FREE);
    open(
      <>
        <ScheduleLink />
        <ReportSchedulesScreen />
      </>,
    );

    expect(await screen.findByText('Kræver et betalt abonnement')).toBeOnTheScreen();
    expect(screen.queryByTestId('reports-schedule')).toBeNull();
    expect(screen.UNSAFE_queryByType(RefreshControl)).toBeNull();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('viser linket på en server uden betaling, hvor abonnementet er null', async () => {
    mockBilling.mockReturnValue({ enabled: false });
    mockDetails.mockReturnValue(null);
    open(<ScheduleLink />);

    fireEvent.press(await screen.findByTestId('reports-schedule'));
    expect(mockPush).toHaveBeenCalledWith('/reports/schedule');
  });

  it('henter ikke listen, når rapportmodulet er slået fra', async () => {
    mockModule.mockReturnValue(false);
    open(
      <>
        <ScheduleLink />
        <ReportSchedulesScreen />
      </>,
    );

    // Linket kommer først, når abonnementet er bekræftet; før det ville listen aldrig blive hentet.
    expect(await screen.findByTestId('reports-schedule')).toBeOnTheScreen();
    expect(screen.getByText('Rapporter er ikke aktive')).toBeOnTheScreen();
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('ny planlægning', () => {
  it('sender de valgte felter og går tilbage', async () => {
    const { user } = open(<ReportScheduleFormScreen />);

    await user.press(await screen.findByTestId('schedule-template-trigger'));
    await user.press(screen.getByTestId('schedule-template-item-t2'));
    fireEvent.press(screen.getByTestId('schedule-frequency-weekly'));
    await user.press(screen.getByTestId('schedule-day-trigger'));
    await user.press(screen.getByTestId('schedule-day-item-5'));
    fireEvent.changeText(screen.getByTestId('schedule-recipients'), 'a@firma.dk; b@firma.dk');
    fireEvent.press(screen.getByTestId('schedule-format-csv'));
    fireEvent.press(screen.getByTestId('schedule-submit'));

    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(mockCreate).toHaveBeenCalledWith({
      reportTemplateId: 't2',
      frequency: 'weekly',
      sendDay: 5,
      recipients: ['a@firma.dk', 'b@firma.dk'],
      format: 'csv',
    });
  });

  it('viser valideringsfejlen og kalder ikke serveren', async () => {
    open(<ReportScheduleFormScreen />);

    fireEvent.changeText(await screen.findByTestId('schedule-recipients'), 'kunde@firma');
    fireEvent.press(screen.getByTestId('schedule-submit'));

    expect(await screen.findByText('Ugyldig mailadresse: kunde@firma')).toBeOnTheScreen();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('opretter én planlægning ved to hurtige tryk', async () => {
    open(<ReportScheduleFormScreen />);
    fireEvent.changeText(await screen.findByTestId('schedule-recipients'), 'kunde@firma.dk');

    // Samme handler to gange før gentegning: knappens egen `loading` når ikke at låse.
    const { onClick } = screen.getByTestId('schedule-submit').props;
    React.act(() => {
      onClick({ stopPropagation: () => {} });
      onClick({ stopPropagation: () => {} });
    });

    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('bliver på formularen, når serveren afviser', async () => {
    mockCreate.mockImplementation(() => {
      throw new Error('Skabelonen findes ikke');
    });
    open(<ReportScheduleFormScreen />);

    fireEvent.changeText(await screen.findByTestId('schedule-recipients'), 'kunde@firma.dk');
    fireEvent.press(screen.getByTestId('schedule-submit'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({ message: 'Skabelonen findes ikke', type: 'danger' }));
    expect(mockBack).not.toHaveBeenCalled();
    expect(screen.getByTestId('schedule-recipients').props.value).toBe('kunde@firma.dk');
  });

  it('beder serveren om standardskabelonerne, når kontoen ingen har', async () => {
    mockTemplates.mockReturnValueOnce([]);
    open(<ReportScheduleFormScreen />);

    expect(await screen.findByTestId('schedule-period')).toHaveTextContent(/næsten tom/);
    expect(mockSeed).toHaveBeenCalledTimes(1);
  });

  it('spørger kun én gang, når listen forbliver tom', async () => {
    mockTemplates.mockReturnValue([]);
    open(<ReportScheduleFormScreen />);

    expect(await screen.findByText('Ingen rapportskabeloner')).toBeOnTheScreen();
    expect(mockSeed).toHaveBeenCalledTimes(1);
  });
});
