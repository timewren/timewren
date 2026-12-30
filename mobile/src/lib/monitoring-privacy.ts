import type { ErrorEvent, Exception, StackFrame } from '@sentry/react-native';
import { isErrorCode, isErrorSource } from './error-code';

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
function errorLabel(exception: Exception, place: string | undefined): string {
  const message = exception.value ?? '';
  if (message.startsWith('timer.stop: claim_failed'))
    return 'timer.stop: claim_failed';
  if (message.startsWith('timer.stop: saved_unconfirmed'))
    return 'timer.stop: saved_unconfirmed';
  if (message.startsWith('timer.start:'))
    return 'Timer start failed';
  if (message === 'Auth initialization failed')
    return message;
  if (message === 'Non-Error rejection')
    return place ?? message;
  if (exception.mechanism?.type === 'onunhandledrejection')
    return 'Unhandled promise rejection';
  if (exception.mechanism?.handled === false)
    return 'Unhandled JavaScript error';
  return place ?? 'JavaScript error';
}

function cleanException(exception: Exception, place: string | undefined): Exception {
  const frames = exception.stacktrace?.frames?.flatMap(cleanFrame);
  const handled = exception.mechanism?.handled;
  const type = exception.type && EXCEPTION_TYPES.has(exception.type) ? exception.type : 'Error';
  return {
    type,
    ...((type === 'Error' || place) && { value: errorLabel(exception, place) }),
    ...(typeof handled === 'boolean' && { mechanism: { type: 'generic', handled } }),
    ...(frames?.length && { stacktrace: { frames } }),
  };
}

export function cleanErrorEvent(event: ErrorEvent, build: { environment: string; release: string; tags: { brand: string } }): ErrorEvent | null {
  const source = isErrorSource(event.tags?.source) ? event.tags.source : undefined;
  const code = source && isErrorCode(event.tags?.code) ? event.tags.code : undefined;
  const place = source && `${source}: ${code ?? 'unknown'}`;
  const exceptions = event.exception?.values?.map(exception => cleanException(exception, place));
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
    ...(source && { tags: { ...build.tags, source, ...(code && { code }) } }),
    platform: 'javascript',
    ...(event.level === 'fatal' && { level: event.level }),
    exception: { values: exceptions },
    ...(images?.length && { debug_meta: { images } }),
  };
}
