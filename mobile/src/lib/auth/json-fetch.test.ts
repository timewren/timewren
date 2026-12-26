import type * as Client from './client';

jest.mock('~/features/server/server-config', () => ({
  authStoragePrefix: () => 'test',
  getApiUrl: () => 'https://example.test',
  timewrenBrand: null,
}));

// Appens egen klient, så testen også fanger, hvis den holder op med at bruge jsonFetch.
const { authClient: client } = jest.requireActual<typeof Client>('./client.ts');
const originalFetch = globalThis.fetch;

function reply(body: string, status = 200, type = 'application/json') {
  globalThis.fetch = jest.fn(async () => new Response(body, { status, headers: { 'content-type': type } }));
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

it.each([
  ['tomt svar', '', [200, 'application/json']],
  ['tomt svar som HTML', '', [200, 'text/html']],
  ['HTML-side', '<html></html>', [200, 'text/html']],
  ['HTML-side sendt som JSON', '<html></html>', [200, 'application/json']],
  ['spærreside fra et netværk', '<html></html>', [403, 'text/html']],
  ['tomt 401', '', [401, 'text/plain']],
  ['tomt 403', '', [403, 'text/plain']],
] satisfies Array<[string, string, [number, string]]>)('sessionstjekket afviser: %s', async (_name, body, [status, type]) => {
  reply(body, status, type);
  await expect(client.getSession()).rejects.toThrow(new TypeError('Network request failed'));
});

it('lader serverens svar uden session og dens fejl være', async () => {
  reply('null');
  await expect(client.getSession()).resolves.toEqual({ data: null, error: null });
  reply('{"code":"UNAUTHORIZED"}', 401);
  await expect(client.getSession()).resolves.toMatchObject({ data: null, error: { status: 401, code: 'UNAUTHORIZED' } });
  reply('{"message":"Too many requests"}', 429, 'text/plain');
  await expect(client.getSession()).resolves.toMatchObject({ error: { status: 429 } });
});

it('tager imod en session', async () => {
  reply('{"user":{"id":"a"},"session":{"id":"s"}}');
  await expect(client.getSession()).resolves.toMatchObject({ data: { user: { id: 'a' } } });
});

it('afviser et tomt 200 fra andre endpoints, men beholder serverens tomme fejl', async () => {
  const signUp = () => client.signUp.email({ name: 'Test', email: 'test@example.test', password: 'adgangskode' });
  reply('');
  await expect(signUp()).rejects.toThrow(new TypeError('Network request failed'));
  reply('', 404);
  await expect(signUp()).resolves.toMatchObject({ data: null, error: { status: 404 } });
});
