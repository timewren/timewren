import type { ErrorEvent, Exception, StackFrame } from '@sentry/react-native';

const BUNDLE_FILES = new Set(['app:///index.android.bundle', 'app:///main.jsbundle']);
const EXCEPTION_TYPES = new Set([
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'TRPCClientError',
]);
const DEBUG_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function isBundleFile(filename: unknown): filename is string {
  return typeof filename === 'string' && BUNDLE_FILES.has(filename);
}

function cleanFrame(frame: StackFrame): StackFrame[] {
  if (!isBundleFile(frame.filename))
    return [];
  return [{ filename: frame.filename, lineno: frame.lineno, colno: frame.colno }];
}

// Kun faste kategorier. Selv kendte fejl kan indeholde URL'er og tokens efter præfikset.
function errorLabel(exception: Exception): string {
  const message = exception.value ?? '';
  if (message.startsWith('timer.stop: claim_failed'))
    return 'timer.stop: claim_failed';
  if (message.startsWith('timer.stop: saved_unconfirmed'))
    return 'timer.stop: saved_unconfirmed';
  if (message.startsWith('timer.start:'))
    return 'Timer start failed';
  if (message === 'Auth initialization failed' || message === 'Non-Error rejection')
    return message;
  if (exception.mechanism?.type === 'onunhandledrejection')
    return 'Unhandled promise rejection';
  return exception.mechanism?.handled === false ? 'Unhandled JavaScript error' : 'JavaScript error';
}

function cleanException(exception: Exception): Exception {
  const frames = exception.stacktrace?.frames?.flatMap(cleanFrame);
  const handled = exception.mechanism?.handled;
  const type = exception.type && EXCEPTION_TYPES.has(exception.type) ? exception.type : 'Error';
  return {
    type,
    ...(type === 'Error' && { value: errorLabel(exception) }),
    ...(typeof handled === 'boolean' && { mechanism: { type: 'generic', handled } }),
    ...(frames?.length && { stacktrace: { frames } }),
  };
}

export function cleanErrorEvent(event: ErrorEvent, build: { environment: string; release: string; tags: { brand: string } }): ErrorEvent | null {
  const exceptions = event.exception?.values?.map(cleanException);
  if (!exceptions?.length)
    return null;

  const images = event.debug_meta?.images?.flatMap((image) => {
    if (image.type !== 'sourcemap' || !isBundleFile(image.code_file) || !DEBUG_ID.test(image.debug_id))
      return [];
    return [{ type: image.type, code_file: image.code_file, debug_id: image.debug_id }];
  });

  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    ...build,
    platform: 'javascript',
    ...(event.level === 'fatal' && { level: event.level }),
    exception: { values: exceptions },
    ...(images?.length && { debug_meta: { images } }),
  };
}
