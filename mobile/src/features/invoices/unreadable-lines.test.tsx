import * as React from 'react';
import { translate } from '~/lib/i18n';
import { cleanup, screen, setup, waitFor } from '~/lib/test-utils';
import { InvoiceLinesEditor } from './invoice-lines-editor';
import { NewInvoiceScreen } from './new-invoice-screen';

const mockCreate = jest.fn();
const mockSaveLines = jest.fn();
const mockUtils = { invoices: { invalidate: jest.fn() }, time: { invalidate: jest.fn() } };

jest.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {} }), useRouter: () => ({ back: jest.fn(), replace: jest.fn() }) }));
jest.mock('~/features/capabilities/use-capabilities', () => ({ useCapabilities: () => ({ isEnabled: () => true }) }));
jest.mock('~/features/entries/use-entries', () => ({ requiresConnection: () => false }));
jest.mock('~/lib/notify', () => ({ showMessage: jest.fn() }));
jest.mock('~/components/ui', () => {
  const { Pressable, View } = jest.requireActual('react-native');
  return {
    ...jest.requireActual('~/components/ui'),
    Modal: ({ children }: { children: React.ReactNode }) => <View>{children}</View>,
    Select: ({ onSelect, testID }: { onSelect: (value: string) => void; testID: string }) => <Pressable testID={testID} onPress={() => onSelect('klient-1')} />,
  };
});
jest.mock('~/components/ui/bottom-sheet', () => ({ BottomSheetScrollView: jest.requireActual('react-native').View }));
jest.mock('~/lib/api', () => ({
  errorMessage: () => 'fejl',
  isTRPCClientError: () => false,
  trpc: {
    useUtils: () => mockUtils,
    clients: { list: { useQuery: () => ({ data: [], isError: false }) } },
    invoices: {
      getNextInvoiceNumber: { useQuery: () => ({ data: 'INV-1' }) },
      create: { useMutation: () => ({ mutateAsync: mockCreate, isPending: false }) },
      saveLines: { useMutation: () => ({ mutate: mockSaveLines, mutateAsync: mockSaveLines, isPending: false }) },
    },
  },
}));

type User = ReturnType<typeof setup>['user'];
type EditorLines = React.ComponentProps<typeof InvoiceLinesEditor>['lines'];

const UNREADABLE = ['5 1/2', '5½', '1:30'];
const FIELDS = ['qty', 'price'] as const;
const CASES = UNREADABLE.flatMap(text => FIELDS.map(field => [text, field] as const));
const EMPTY_CASES = ['', '  '].flatMap(text => FIELDS.map(field => [text, field] as const));

beforeEach(() => {
  mockCreate.mockReset().mockResolvedValue({ id: 'faktura-1' });
  mockSaveLines.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

async function fill(user: User, [field, index]: ['desc' | 'qty' | 'price', number], text: string) {
  const input = screen.getAllByTestId(new RegExp(`^line-${field}-(?!.*-(?:label|error)$)`))[index]!;
  await user.clear(input);
  if (text)
    await user.type(input, text);
}

async function newInvoiceWithOneValidLine() {
  const { user } = setup(<NewInvoiceScreen />);
  await user.press(screen.getByTestId('new-invoice-client'));
  await fill(user, ['desc', 0], 'Rådgivning');
  await fill(user, ['qty', 0], '7,5');
  await fill(user, ['price', 0], '1.234,50');
  return user;
}

describe('ny faktura', () => {
  it.each(CASES)('sender intet, når "%s" står i %s på den ene af to linjer', async (text, field) => {
    const user = await newInvoiceWithOneValidLine();
    await user.press(screen.getByTestId('new-invoice-add-line'));
    await fill(user, ['desc', 1], 'Support');
    await fill(user, ['price', 1], '500');
    await fill(user, [field, 1], text);
    await user.press(screen.getByTestId('new-invoice-create'));

    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSaveLines).not.toHaveBeenCalled();
    expect(screen.getAllByTestId(/^line-(?:qty|price)-.*-error$/)).toHaveLength(1);
    expect(screen.getByTestId(new RegExp(`^line-${field}-.*-error$`))).toHaveTextContent(translate('projects.error_number'));
    expect(screen.getByText(translate('invoices.lines_unreadable'))).toBeOnTheScreen();
    // Linjens beløb og totalen; den gyldige linje viser stadig sit eget beløb.
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getAllByText('9.258,75 kr.')).toHaveLength(1);
  });

  it.each(EMPTY_CASES)('sender intet, når "%s" står i %s på en linje med beskrivelse', async (text, field) => {
    const user = await newInvoiceWithOneValidLine();
    await user.press(screen.getByTestId('new-invoice-add-line'));
    await fill(user, ['desc', 1], 'Support');
    await fill(user, ['price', 1], '500');
    await fill(user, [field, 1], text);
    await user.press(screen.getByTestId('new-invoice-create'));

    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSaveLines).not.toHaveBeenCalled();
    expect(screen.getAllByTestId(/^line-(?:qty|price)-.*-error$/)).toHaveLength(1);
    expect(screen.getByTestId(new RegExp(`^line-${field}-.*-error$`))).toHaveTextContent(translate('projects.error_number'));
    expect(screen.getByText(translate('invoices.lines_missing_number'))).toBeOnTheScreen();
  });

  it('taber en uberørt linje og sender nul og negative tal som før', async () => {
    const user = await newInvoiceWithOneValidLine();
    for (const [index, quantity] of [[1, '0'], [2, '-1']] as const) {
      await user.press(screen.getByTestId('new-invoice-add-line'));
      await fill(user, ['desc', index], 'Support');
      await fill(user, ['qty', index], quantity);
      await fill(user, ['price', index], '100');
    }
    await user.press(screen.getByTestId('new-invoice-add-line'));
    await user.press(screen.getByTestId('new-invoice-create'));

    await waitFor(() => expect(mockSaveLines).toHaveBeenCalledTimes(1));
    expect(mockSaveLines.mock.calls[0][0].lines.map((l: { quantity: string }) => l.quantity)).toEqual(['7.5', '0', '-1']);
  });

  it('opretter kladden, når tallet er rettet', async () => {
    const user = await newInvoiceWithOneValidLine();
    await fill(user, ['qty', 0], '5½');
    await fill(user, ['qty', 0], '5.5');
    await user.press(screen.getByTestId('new-invoice-create'));

    await waitFor(() => expect(mockSaveLines).toHaveBeenCalledTimes(1));
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ amount: '6789.75' }));
    expect(mockSaveLines).toHaveBeenCalledWith({
      invoiceId: 'faktura-1',
      lines: [expect.objectContaining({ quantity: '5.5', unitPrice: '1234.50', amount: '6789.75' })],
    });
  });
});

describe('linjeeditoren på en kladde', () => {
  const saved = [
    { id: 'linje-1', description: 'Rådgivning', quantity: '2.00', unitPrice: '500.00', timeEntryId: null },
    { id: 'linje-2', description: 'Support', quantity: '1.00', unitPrice: '250.00', timeEntryId: null },
  ] as unknown as EditorLines;

  function openEditor() {
    const editor = (lines: EditorLines) => <InvoiceLinesEditor ref={{ current: null }} invoiceId="faktura-1" lines={lines} onSaved={jest.fn()} />;
    const { user, rerender } = setup(editor([]));
    rerender(editor(saved));
    return user;
  }

  it.each(CASES)('sender intet, når "%s" står i %s', async (text, field) => {
    const user = openEditor();
    await fill(user, [field, 1], text);
    await user.press(screen.getByTestId('line-save'));

    expect(mockSaveLines).not.toHaveBeenCalled();
    expect(screen.getByTestId(`line-${field}-linje-2-error`)).toHaveTextContent(translate('projects.error_number'));
    expect(screen.getByText(translate('invoices.lines_unreadable'))).toBeOnTheScreen();
    expect(screen.getAllByText('—')).toHaveLength(2);
  });

  it.each(EMPTY_CASES)('sender intet, når "%s" står i %s på en linje med beskrivelse', async (text, field) => {
    const user = openEditor();
    await fill(user, [field, 1], text);
    await user.press(screen.getByTestId('line-save'));

    expect(mockSaveLines).not.toHaveBeenCalled();
    expect(screen.getByTestId(`line-${field}-linje-2-error`)).toHaveTextContent(translate('projects.error_number'));
    expect(screen.getByText(translate('invoices.lines_missing_number'))).toBeOnTheScreen();
  });

  it.each(['1.234,50', '1,234.50'])('gemmer %s med samme beløb som før', async (price) => {
    const user = openEditor();
    await fill(user, ['price', 1], price);
    await user.press(screen.getByTestId('line-save'));

    expect(mockSaveLines).toHaveBeenCalledWith({
      invoiceId: 'faktura-1',
      lines: [
        expect.objectContaining({ id: 'linje-1', quantity: '2.00', unitPrice: '500.00', amount: '1000.00' }),
        expect.objectContaining({ id: 'linje-2', quantity: '1.00', unitPrice: '1234.50', amount: '1234.50' }),
      ],
    });
  });
});
