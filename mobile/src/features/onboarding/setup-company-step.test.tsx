import * as serverConfig from '~/features/server/server-config';
import { translate } from '~/lib/i18n';
import { cleanup, fireEvent, render, screen } from '~/lib/test-utils';
import { CompanyStep } from './setup-screen';

/**
 * Firmatrinnet i første-gangs-opsætningen: "Slå op" udfylder firmanavn, adresse,
 * postnummer og by fra CVR (via web's `integrations.cvrLookup`), og det gemte
 * firma får oplysningerne med.
 */

const mockSave = jest.fn();
const mockLookup = jest.fn();

const COMPANY = {
  cvrNumber: '39413892',
  name: 'Mahope',
  address: 'Testvej 1, 2 tv',
  city: 'Aarhus C',
  postalCode: '8000',
  country: 'Danmark',
  status: 'Aktiv',
  email: 'info@mahope.dk',
};

jest.mock('~/lib/api', () => ({
  errorMessage: (error: Error) => error.message,
  useInvalidateDirectory: () => jest.fn(),
  trpc: {
    useUtils: () => ({}),
    onboarding: {
      saveCompanyProfile: { useMutation: () => ({ mutateAsync: mockSave, isPending: false }) },
    },
    integrations: {
      cvrLookup: {
        useMutation: (opts: { onSuccess: (c: unknown) => void; onError: (error: unknown) => void }) => ({
          isPending: false,
          mutate: (input: unknown) => {
            const result = mockLookup(input);
            if (result instanceof Error)
              opts.onError(result);
            else opts.onSuccess(result);
          },
        }),
      },
    },
  },
}));

jest.mock('~/features/billing/store-billing-api', () => ({ useStoreBillingConfig: () => ({ data: undefined }) }));

const mockShow = jest.fn();
jest.mock('~/lib/notify', () => ({ showMessage: (m: unknown) => mockShow(m) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: jest.fn() }) }));

beforeEach(() => {
  mockLookup.mockReturnValue(COMPANY);
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('firmatrinnet: CVR-opslag', () => {
  it('timeWren tillader manuel indtastning uden dansk CVR-opslag', () => {
    jest.replaceProperty(serverConfig, 'isTimeWren', true);
    render(<CompanyStep onNext={jest.fn()} />);
    expect(screen.getByTestId('setup-company-name')).toBeTruthy();
    expect(screen.getByTestId('setup-company-postal').props.keyboardType).toBe('default');
    expect(screen.getByTestId('setup-company-cvr')).toBeTruthy();
    expect(screen.queryByTestId('setup-company-cvr-lookup')).toBeNull();
  });

  it('slå op er slået fra, til CVR-nummeret ser rigtigt ud', () => {
    render(<CompanyStep onNext={jest.fn()} />);
    fireEvent.changeText(screen.getByTestId('setup-company-cvr'), '123');
    expect(screen.getByTestId('setup-company-cvr-lookup')).toBeDisabled();
    fireEvent.changeText(screen.getByTestId('setup-company-cvr'), '39 41 38 92');
    expect(screen.getByTestId('setup-company-cvr-lookup')).toBeEnabled();
  });

  it('opslaget udfylder felterne, og det gemte firma får adressen med', async () => {
    const onNext = jest.fn();
    render(<CompanyStep onNext={onNext} />);
    fireEvent.changeText(screen.getByTestId('setup-company-cvr'), '39 41 38 92');
    fireEvent.press(screen.getByTestId('setup-company-cvr-lookup'));

    expect(mockLookup).toHaveBeenCalledWith({ cvrNumber: '39413892' });
    expect(screen.getByTestId('setup-company-name').props.value).toBe('Mahope');
    expect(screen.getByTestId('setup-company-email').props.value).toBe('info@mahope.dk');
    expect(screen.getByTestId('setup-company-address').props.value).toBe('Testvej 1, 2 tv');
    expect(screen.getByTestId('setup-company-postal').props.value).toBe('8000');
    expect(screen.getByTestId('setup-company-city').props.value).toBe('Aarhus C');

    fireEvent.press(screen.getByTestId('setup-company-next'));
    await Promise.resolve();
    expect(mockSave).toHaveBeenCalledWith({
      name: 'Mahope',
      email: 'info@mahope.dk',
      cvrNumber: '39413892',
      address: 'Testvej 1, 2 tv',
      postalCode: '8000',
      city: 'Aarhus C',
    });
  });

  it('overskriver ikke det, der allerede er tastet', () => {
    render(<CompanyStep onNext={jest.fn()} />);
    fireEvent.changeText(screen.getByTestId('setup-company-name'), 'Mit eget navn');
    fireEvent.changeText(screen.getByTestId('setup-company-cvr'), '39413892');
    fireEvent.press(screen.getByTestId('setup-company-cvr-lookup'));
    expect(screen.getByTestId('setup-company-name').props.value).toBe('Mit eget navn');
    expect(screen.getByTestId('setup-company-city').props.value).toBe('Aarhus C');
  });

  it('rydder kun opslagsdata ved skift af CVR og gemmer det nye firma', async () => {
    const second = { cvrNumber: '12345678', name: 'Firma B', email: 'b@example.com', address: 'Vej 2', postalCode: '5000', city: 'Odense' };
    render(<CompanyStep onNext={jest.fn()} />);
    const cvr = screen.getByTestId('setup-company-cvr');
    const lookup = screen.getByTestId('setup-company-cvr-lookup');
    fireEvent.changeText(cvr, COMPANY.cvrNumber);
    fireEvent.press(lookup);
    fireEvent.changeText(screen.getByTestId('setup-company-address'), 'Min adresse');
    fireEvent.changeText(cvr, '39 41 38 92');
    expect(screen.getByTestId('setup-company-name').props.value).toBe(COMPANY.name);
    fireEvent.changeText(cvr, second.cvrNumber);
    expect(screen.getByTestId('setup-company-name').props.value).toBe('');
    expect(screen.getByTestId('setup-company-next')).toBeDisabled();
    mockLookup.mockReturnValueOnce(second);
    fireEvent.press(lookup);
    fireEvent.press(screen.getByTestId('setup-company-next'));
    await Promise.resolve();
    expect(mockSave).toHaveBeenCalledWith({ ...second, address: 'Min adresse' });
  });

  it.each(['NOT_FOUND', 'GATEWAY_TIMEOUT', 'TOO_MANY_REQUESTS', 'empty'] as const)('et mislykket opslag (%s) lader felterne være, og firmaet kan stadig gemmes manuelt', async (result) => {
    const error = Object.assign(new Error('Prøv igen senere'), { data: { code: result } });
    mockLookup.mockReturnValueOnce(result === 'empty' ? null : error);
    render(<CompanyStep onNext={jest.fn()} />);
    fireEvent.changeText(screen.getByTestId('setup-company-cvr'), '00000000');
    fireEvent.press(screen.getByTestId('setup-company-cvr-lookup'));
    const message = result === 'empty' || result === 'NOT_FOUND' ? translate('clients.cvr_lookup_failed') : error.message;
    expect(mockShow).toHaveBeenCalledWith({ type: 'danger', message });
    expect(screen.getByTestId('setup-company-name').props.value).toBe('');

    fireEvent.changeText(screen.getByTestId('setup-company-name'), 'Manuelt firma');
    fireEvent.changeText(screen.getByTestId('setup-company-email'), 'a@b.dk');
    fireEvent.press(screen.getByTestId('setup-company-next'));
    await Promise.resolve();
    expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Manuelt firma', email: 'a@b.dk', cvrNumber: '00000000' }));
  });
});
