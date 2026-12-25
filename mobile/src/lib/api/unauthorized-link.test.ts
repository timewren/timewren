import type { AppRouter } from '~/api/app-router';
import { createTRPCClient, httpLink } from '@trpc/client';
import superjson from 'superjson';
import { subscribeToUnauthorized, unauthorizedLink } from './unauthorized-link';

const url = 'https://example.test/api/trpc';
const client = createTRPCClient<AppRouter>({ links: [unauthorizedLink, httpLink({ url, transformer: superjson })] });
const originalFetch = globalThis.fetch;
const heard = jest.fn();
subscribeToUnauthorized(heard);

beforeEach(() => heard.mockClear());
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function answer(code: string, httpStatus: number) {
  globalThis.fetch = jest.fn(async () => ({
    json: async () => ({ error: superjson.serialize({ message: code, code: -32001, data: { code, httpStatus } }) }),
  }) as Response);
}

it('melder et 401 fra både læsning og skrivning og sender fejlen uændret videre', async () => {
  answer('UNAUTHORIZED', 401);
  await expect(client.user.getProfile.query()).rejects.toMatchObject({ data: { code: 'UNAUTHORIZED' } });
  await expect(client.time.delete.mutate({ id: 'e1' })).rejects.toMatchObject({ data: { code: 'UNAUTHORIZED' } });
  expect(heard).toHaveBeenCalledTimes(2);
});

it.each([['FORBIDDEN', 403], ['INTERNAL_SERVER_ERROR', 500]])('melder ikke %s', async (code, status) => {
  answer(code, status);
  await expect(client.user.getProfile.query()).rejects.toThrow(code);
  expect(heard).not.toHaveBeenCalled();
});

it('melder ikke tabt forbindelse', async () => {
  globalThis.fetch = jest.fn(async () => {
    throw new TypeError('Network request failed');
  });
  await expect(client.user.getProfile.query()).rejects.toThrow('Network request failed');
  expect(heard).not.toHaveBeenCalled();
});
