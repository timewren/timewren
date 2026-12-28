import type { ErrorSource } from './error-code';
import * as Sentry from '@sentry/react-native';
import Env from 'env';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { errorCode } from './error-code';
import { cleanErrorEvent } from './monitoring-privacy';
import { isStoreDisconnected } from './store-disconnected';

export const PUSH_FIREBASE_WARNING = 'Android-push er utilgængelig, fordi Firebase ikke er konfigureret i buildet.';

function isTimeWren(): boolean {
  return Boolean(Constants.expoConfig?.extra?.timewren);
}

function sentryDsn() {
  if (isTimeWren())
    return Platform.OS === 'android' ? Env.EXPO_PUBLIC_SENTRY_DSN_TIMEWREN : undefined;
  return Env.EXPO_PUBLIC_SENTRY_DSN;
}

export function initMonitoring(): void {
  const dsn = sentryDsn();
  if (!dsn)
    return;
  const warningOnly = isTimeWren();
  const brand = warningOnly ? 'timewren' : 'timetrack';
  const version = Application.nativeApplicationVersion ?? Env.EXPO_PUBLIC_VERSION;
  const buildNumber = Application.nativeBuildVersion;
  const build = {
    environment: Env.EXPO_PUBLIC_APP_ENV,
    release: `${brand}-app@${version}${buildNumber ? `+${buildNumber}` : ''}`,
    tags: { brand },
  };
  Sentry.init({
    dsn,
    environment: build.environment,
    release: build.release,
    // Native events can bypass the JavaScript beforeSend hook.
    enableNative: false,
    enableAutoSessionTracking: false,
    ...(warningOnly && { defaultIntegrations: false }),
    sendClientReports: false,
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    sendDefaultPii: false,
    // Kun fejl: ingen performance-traces (mindre data i App Privacy/Data safety).
    beforeSend(event, hint) {
      hint.attachments = [];
      if (isStoreDisconnected(hint.originalException))
        return null;
      if (Platform.OS === 'android' && event.message === PUSH_FIREBASE_WARNING) {
        return {
          type: undefined,
          event_id: event.event_id,
          timestamp: event.timestamp,
          ...build,
          platform: 'javascript',
          level: 'warning',
          message: PUSH_FIREBASE_WARNING,
        };
      }
      return warningOnly ? null : cleanErrorEvent(event, build);
    },
  });
}

export function capturePushFirebaseWarning(): void {
  if (sentryDsn())
    Sentry.captureMessage(PUSH_FIREBASE_WARNING, 'warning');
  else
    console.warn(`[push] ${PUSH_FIREBASE_WARNING}`);
}

/** `source` og fejlkoden er faste ord, så en rapport kan placeres uden fejltekst eller persondata. */
export function captureError(error: unknown, source: ErrorSource): void {
  if (isTimeWren() || !Env.EXPO_PUBLIC_SENTRY_DSN)
    return;
  if (isStoreDisconnected(error))
    return;
  Sentry.captureException(error instanceof Error ? error : new Error('Non-Error rejection'), {
    tags: { source, code: errorCode(error) },
  });
}
