import type { TimeEntry } from './use-entries';
import { act, renderHook } from '@testing-library/react-native';
import { useEntrySelection } from './use-entry-selection';

const mockBulk = {
  markBilled: jest.fn(),
  remove: jest.fn(),
  moveToProject: jest.fn(),
  assignPrepaid: jest.fn(),
  busy: false,
};

jest.mock('./use-bulk-actions', () => ({
  // Samme filter som det rigtige; modulet selv trækker hele API-klienten med.
  selectedEntries: (entries: { id: string }[], ids: ReadonlySet<string>) => entries.filter(e => ids.has(e.id)),
  useBulkActions: () => mockBulk,
}));

function entry(id: string): TimeEntry {
  return { id, isBilled: false, invoiceId: null, projectId: 'p1', duration: 3600 } as unknown as TimeEntry;
}

const visible = [entry('A'), entry('B')];
function noop() {}

function setup() {
  return renderHook(() => useEntrySelection(visible));
}

/** Det `onDone`, hooken gav massekaldet med — kaldes, når svaret kommer. */
function doneOf(mock: jest.Mock, argIndex: number): () => void {
  return mock.mock.calls.at(-1)![argIndex] as () => void;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockBulk.busy = false;
});

describe('et sent svar lukker kun sit eget udvalg', () => {
  it('lukker udvalget, når svaret kommer til det udvalg, det blev sendt for', () => {
    const { result } = setup();
    act(() => result.current.start());
    act(() => result.current.press(visible[0]!, noop));
    act(() => result.current.assignChosen('pkg'));
    expect(mockBulk.assignPrepaid).toHaveBeenCalledWith(['A'], 'pkg', expect.any(Function));
    act(() => doneOf(mockBulk.assignPrepaid, 2)());
    expect(result.current.active).toBe(false);
    expect(result.current.chosenIds).toEqual([]);
  });

  it('rører ikke et nyt udvalg efter Annullér og Vælg', () => {
    const { result } = setup();
    act(() => result.current.start());
    act(() => result.current.press(visible[0]!, noop));
    act(() => result.current.assignChosen('pkg'));
    const late = doneOf(mockBulk.assignPrepaid, 2);
    // Brugeren annullerer, vælger igen og markerer B, mens trækket på A kører.
    act(() => result.current.leave());
    act(() => result.current.start());
    act(() => result.current.press(visible[1]!, noop));
    act(() => late());
    expect(result.current.active).toBe(true);
    expect(result.current.chosenIds).toEqual(['B']);
  });

  it('gælder alle massehandlinger, også sletning og fakturering', () => {
    const { result } = setup();
    act(() => result.current.start());
    act(() => result.current.press(visible[0]!, noop));
    act(() => result.current.markBilled());
    act(() => result.current.deleteChosen());
    act(() => result.current.moveChosen('p2'));
    const late = [doneOf(mockBulk.markBilled, 2), doneOf(mockBulk.remove, 1), doneOf(mockBulk.moveToProject, 2)];
    act(() => result.current.leave());
    act(() => result.current.start());
    act(() => result.current.press(visible[1]!, noop));
    act(() => late.forEach(done => done()));
    expect(result.current.chosenIds).toEqual(['B']);
  });
});

describe('tryk på poster mens et massekald kører', () => {
  it('ændrer ikke udvalget', () => {
    const { result, rerender } = setup();
    act(() => result.current.start());
    act(() => result.current.press(visible[0]!, noop));
    mockBulk.busy = true;
    rerender({});
    act(() => result.current.press(visible[1]!, noop));
    act(() => result.current.press(visible[0]!, noop));
    expect(result.current.chosenIds).toEqual(['A']);
  });

  it('åbner stadig posten uden for udvalgstilstand', () => {
    mockBulk.busy = true;
    const { result } = setup();
    const open = jest.fn();
    act(() => result.current.press(visible[0]!, open));
    expect(open).toHaveBeenCalledTimes(1);
  });
});
