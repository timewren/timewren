import type { Envelope } from '@sentry/core';
import type { ReactNativeOptions } from '@sentry/react-native';
import type { init as initSdk } from '@sentry/react-native/dist/js/sdk';
import { withScope } from '@sentry/core';
import { captureException, init } from '@sentry/react-native';
import { RN_GLOBAL_OBJ } from '@sentry/react-native/dist/js/utils/worldwide';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { errorCode } from './error-code';
import { captureError, initMonitoring, PUSH_FIREBASE_WARNING } from './monitoring';

jest.mock('@sentry/react-native', () => ({ captureException: jest.fn(), init: jest.fn() }));
jest.mock('@sentry/react-native/dist/js/utils/environment', () => ({
  ...jest.requireActual('@sentry/react-native/dist/js/utils/environment'),
  isExpo: () => true,
  isHermesEnabled: () => true,
}));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.2.3', nativeBuildVersion: '47' }));
jest.mock('expo-constants', () => ({ expoConfig: { extra: {} } }));
jest.mock('env', () => ({
  EXPO_PUBLIC_SENTRY_DSN: 'https://public@sentry.example.invalid/1',
  EXPO_PUBLIC_SENTRY_DSN_TIMEWREN: 'https://public@sentry.example.invalid/2',
  EXPO_PUBLIC_APP_ENV: 'production',
  EXPO_PUBLIC_VERSION: '1.2.3',
}));

function monitoringOptions(): ReactNativeOptions {
  initMonitoring();
  return jest.mocked(init).mock.calls.at(-1)![0];
}

const errorUtils = RN_GLOBAL_OBJ.ErrorUtils!;
const originalHandler = errorUtils.getGlobalHandler();
const defaultHandler = jest.fn();
let sdk: { init: typeof initSdk };

beforeAll(() => {
  // The tracing module starts a cleanup interval when imported.
  jest.useFakeTimers();
  try {
    sdk = jest.requireActual<typeof sdk>('@sentry/react-native/dist/js/sdk');
  }
  finally {
    jest.useRealTimers();
  }
}, 30_000);

beforeEach(() => {
  defaultHandler.mockReset();
  errorUtils.setGlobalHandler(defaultHandler);
});

afterEach(() => {
  errorUtils.setGlobalHandler(originalHandler);
  jest.restoreAllMocks();
});

function initTestSdk(transport: NonNullable<ReactNativeOptions['transport']>): void {
  // Discard the SDK's unused tracing cleanup intervals started during initialization.
  jest.useFakeTimers();
  try {
    sdk.init({
      ...monitoringOptions(),
      patchGlobalPromise: false,
      integrations: defaults => defaults.filter(integration => integration.name !== 'DebugSymbolicator').map((integration) => {
        // Each platform represents a new process with its own fatal-handler state.
        if (integration.name === 'ReactNativeErrorHandlers')
          return { ...integration, setup: integration.setupOnce, setupOnce: undefined };
        return integration;
      }),
      transport,
    });
  }
  finally {
    jest.useRealTimers();
  }
}

it.each(['ios', 'android'] as const)('sender kun tekniske felter fra et JavaScript-crash på %s', async (platform) => {
  jest.replaceProperty(Platform, 'OS', platform);
  const secret = 'synthetic-private-value';
  const url = `https://${secret}.invalid/private/${secret}?token=${secret}#${secret}`;
  const bundleName = platform === 'ios' ? 'main.jsbundle' : 'index.android.bundle';
  const filename = `app:///${bundleName}`;
  const debugId = '01234567-89ab-cdef-0123-456789abcdef';
  const bundleUrl = 'address at entry-release.hbc';
  const debugIds = { [`Error\n    at debugId (${bundleUrl}:1:10)`]: debugId };
  const runtime = globalThis as typeof globalThis & {
    __DEV__: boolean;
    _sentryDebugIds?: Record<string, string>;
  };
  const originalDebugIds = runtime._sentryDebugIds;
  const error = new TypeError(`Synthetic crash: ${secret}`);
  error.stack = `${error}\n    at ${secret} (native)\n    at ${secret} (${bundleUrl}:1:321)`;
  let finishRequest!: () => void;
  const request = new Promise<object>((resolve) => {
    finishRequest = () => resolve({});
  });
  let startFlush!: () => void;
  const flushStarted = new Promise<void>((resolve) => {
    startFlush = resolve;
  });
  let transportFinished = false;
  const send = jest.fn<Promise<object>, [Envelope]>(() => request);
  const flush = jest.fn(async () => {
    startFlush();
    await request;
    transportFinished = true;
    return true;
  });
  runtime._sentryDebugIds = debugIds;
  const originalDev = __DEV__;
  try {
    runtime.__DEV__ = false;
    initTestSdk(() => ({ send, flush }));
    const crashHandler = errorUtils.getGlobalHandler();
    expect(crashHandler).not.toBe(defaultHandler);

    await withScope(async (scope) => {
      scope.addEventProcessor(event => ({
        ...event,
        message: `Request failed for ${url}`,
        user: { id: secret, email: secret, name: secret, ip_address: secret },
        request: { url, headers: { Authorization: `Bearer ${secret}`, Cookie: secret }, data: secret },
        breadcrumbs: [{ category: 'http', message: secret, data: { url } }],
        contexts: { custom: { host: url }, device: { name: secret } },
        extra: { query: [url], note: secret },
        tags: { private: secret },
        transaction: url,
      }));
      scope.addAttachment({ filename: secret, data: secret });
      let transportFinishedAtDefaultHandler = false;
      const handled = new Promise<void>((resolve) => {
        defaultHandler.mockImplementationOnce(() => {
          transportFinishedAtDefaultHandler = transportFinished;
          resolve();
        });
      });
      await Promise.resolve(crashHandler(error, true));
      await Promise.race([flushStarted, handled]);
      expect(flush).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(defaultHandler).not.toHaveBeenCalled();
      finishRequest();
      await handled;
      expect(transportFinishedAtDefaultHandler).toBe(true);
    });
  }
  finally {
    runtime.__DEV__ = originalDev;
    finishRequest();
    runtime._sentryDebugIds = originalDebugIds;
  }

  expect(defaultHandler).toHaveBeenCalledWith(error, true);
  expect(send).toHaveBeenCalledTimes(1);
  const [envelope] = send.mock.calls[0]!;
  expect(JSON.stringify(envelope)).not.toContain(secret);
  expect(envelope[1]).toEqual([[{ type: 'event' }, {
    event_id: expect.stringMatching(/^[a-f0-9]{32}$/),
    timestamp: expect.any(Number),
    environment: 'production',
    release: 'timetrack-app@1.2.3+47',
    tags: { brand: 'timetrack' },
    platform: 'javascript',
    level: 'fatal',
    exception: {
      values: [{
        type: 'TypeError',
        mechanism: { type: 'generic', handled: false },
        stacktrace: { frames: [{ filename, lineno: 1, colno: 322 }] },
      }],
    },
    debug_meta: { images: [{ type: 'sourcemap', code_file: filename, debug_id: debugId }] },
    sdk: expect.objectContaining({
      name: 'sentry.javascript.react-native',
      settings: { infer_ip: 'never' },
    }),
  }]]);
});

it.each([
  ['TimeTrack', {}, 'timetrack-app@1.2.3+47'],
  ['TimeWren', { timewren: {} }, 'timewren-app@1.2.3+47'],
])('release i %s er brandets egen, også på Firebase-advarslen', async (name, extra, release) => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.replaceProperty(Constants, 'expoConfig', { name, slug: name, extra });
  const options = monitoringOptions();
  expect(options.release).toBe(release);
  expect(await options.beforeSend!({ type: undefined, message: PUSH_FIREBASE_WARNING }, {})).toMatchObject({ release });
});

it('deaktiverer breadcrumbs, native rapporter og sessionsporing uden at slå traces til', () => {
  const options = monitoringOptions();
  expect(options).toMatchObject({
    enableNative: false,
    enableAutoSessionTracking: false,
    sendDefaultPii: false,
    sendClientReports: false,
    maxBreadcrumbs: 0,
  });
  expect(options).not.toHaveProperty('tracesSampleRate');
  expect(options).not.toHaveProperty('tracesSampler');
});

it('afviser fritstående beskeder og erstatter ukendte exception-navne', async () => {
  const beforeSend = monitoringOptions().beforeSend!;
  expect(await beforeSend({ type: undefined, message: 'synthetic-private-message' }, {})).toBeNull();
  const event = { type: undefined, exception: { values: [{ type: 'synthetic-private-name' }] } };
  expect(await beforeSend(event, {})).toMatchObject({ exception: { values: [{ type: 'Error' }] } });
});

it('grupperer fejl med faste tekster uden at videresende vilkårlige beskeder', async () => {
  const options = monitoringOptions();
  const values = [
    { type: 'Error', value: 'timer.stop: claim_failed ?token=private' },
    { type: 'Error', mechanism: { type: 'onunhandledrejection', handled: false } },
    { type: 'Error', value: 'https://example.invalid/?access_token=private' },
  ];
  const event = await options.beforeSend!({ type: undefined, exception: { values } }, {});
  expect(event?.exception?.values?.map(e => e.value)).toEqual([
    'timer.stop: claim_failed',
    'Unhandled promise rejection',
    'JavaScript error',
  ]);
  expect(JSON.stringify(event)).not.toContain('private');
  expect(options.beforeBreadcrumb?.({ message: 'Bearer private' }, {})).toBeNull();
});

it('giver afvisninger uden Error en fast besked', () => {
  captureError({ token: 'private' }, 'query');
  expect(captureException).toHaveBeenCalledWith(new Error('Non-Error rejection'), { tags: { source: 'query', code: undefined } });
});

it('frasorterer mistet butiksforbindelse', () => {
  jest.mocked(captureException).mockClear();
  captureError(Object.assign(new Error('Store problem'), { code: '2', userInfo: { underlyingErrorMessage: '' } }), 'query');
  expect(captureException).not.toHaveBeenCalled();
});

it('rapporterer uventede fejl fra butikken', () => {
  const error = Object.assign(new Error('Invalid billing setup'), { code: '23', userInfo: { underlyingErrorMessage: '' } });
  captureError(error, 'query');
  expect(captureException).toHaveBeenCalledWith(error, { tags: { source: 'query', code: 'STORE_23' } });
});

it.each([
  [{ data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } }, 'INTERNAL_SERVER_ERROR'],
  [{ data: { code: 'private', httpStatus: 502 } }, 'HTTP_502'],
  [{ status: 503 }, 'HTTP_503'],
  [{ code: '23', userInfo: { underlyingErrorMessage: 'private' } }, 'STORE_23'],
  [{ code: 'private', underlyingErrorMessage: 'private' }, undefined],
  [{ code: '23' }, undefined],
  [{ status: 'private' }, undefined],
  [new Error('private'), undefined],
  [{ data: { code: 'TIMEOUT' }, status: Symbol('private') }, undefined],
  [{ get data() { throw new Error('private'); } }, undefined],
  [null, undefined],
])('oversætter kun kendte fejl til en fast kode (%#)', (error, code) => {
  expect(errorCode(error)).toBe(code);
});

it('viser kaldested og kode i rapporten', async () => {
  const event = await monitoringOptions().beforeSend!({
    type: undefined,
    tags: { source: 'mutation', code: 'INTERNAL_SERVER_ERROR', note: 'private' },
    exception: { values: [
      { type: 'TypeError', value: 'private' },
      { type: 'TRPCClientError', value: 'private', mechanism: { type: 'generic', handled: true } },
    ] },
  }, {});
  expect(event?.tags).toEqual({ brand: 'timetrack', source: 'mutation', code: 'INTERNAL_SERVER_ERROR' });
  expect(event?.exception?.values?.map(e => e.value)).toEqual([
    'mutation: INTERNAL_SERVER_ERROR',
    'mutation: INTERNAL_SERVER_ERROR',
  ]);
  expect(JSON.stringify(event)).not.toContain('private');
});

it('sender ikke ukendte kaldesteder eller koder', async () => {
  const beforeSend = monitoringOptions().beforeSend!;
  const exception = { values: [{ type: 'Error', value: 'private' }] };
  const unknownCode = await beforeSend({ type: undefined, tags: { source: 'drain', code: 'private' }, exception }, {});
  expect(unknownCode).toMatchObject({ exception: { values: [{ value: 'drain: unknown' }] } });
  const thrownObject = { values: [{ type: 'Error', value: 'Non-Error rejection' }] };
  expect(await beforeSend({ type: undefined, tags: { source: 'drain' }, exception: thrownObject }, {}))
    .toMatchObject({ exception: { values: [{ value: 'drain: unknown' }] } });
  const unknownSource = await beforeSend({ type: undefined, tags: { source: 'private', code: 'HTTP_500' }, exception }, {});
  expect(unknownSource).toMatchObject({ tags: { brand: 'timetrack' }, exception: { values: [{ value: 'JavaScript error' }] } });
  expect(JSON.stringify([unknownCode, unknownSource])).not.toContain('private');
});
