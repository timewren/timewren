import { QueryClient } from '@tanstack/react-query';
import { invalidateEntryQueries } from './invalidate-entries';

function seed(client: QueryClient, key: unknown[]) {
  client.setQueryData(key, { ok: true });
}

function invalidated(client: QueryClient, key: unknown[]) {
  return client.getQueryState(key)?.isInvalidated;
}

describe('invalidateEntryQueries', () => {
  it('marks both coverage periods stale together with the entries', () => {
    const client = new QueryClient();
    const week = [['coverage', 'getSummary'], { input: { period: 'week' }, type: 'query' }];
    const month = [['coverage', 'getSummary'], { input: { period: 'month' }, type: 'query' }];
    const list = [['time', 'list'], { input: { onlyOwn: true }, type: 'query' }];
    const dashboard = [['dashboard', 'getStats'], { type: 'query' }];
    const other = [['invoices', 'list'], { type: 'query' }];
    for (const key of [week, month, list, dashboard, other])
      seed(client, key);

    invalidateEntryQueries(client);

    expect(invalidated(client, week)).toBe(true);
    expect(invalidated(client, month)).toBe(true);
    expect(invalidated(client, list)).toBe(true);
    expect(invalidated(client, dashboard)).toBe(true);
    // Ikke afledt af tidsposterne: rør den ikke.
    expect(invalidated(client, other)).toBe(false);
    // Stop cachens oprydningstimere, så jest-processen kan slutte.
    client.clear();
  });
});
