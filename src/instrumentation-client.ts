// Initialiserer Sentry i browseren. Next indlæser instrumentation-client.ts
// selv, også når Docker bygger uden Sentry-token og springer pluginet over.
//
// NEXT_PUBLIC_SENTRY_DSN bages ind ved build — den skal gives som build-arg
// (se Dockerfile og ci.yml), Dokploys runtime-env når ikke klienten.
// NEXT_PUBLIC_SENTRY_BROWSER_ENABLED=false slår browser-Sentry fra (default til).
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import {
  BrowserClient,
  dedupeIntegration,
  defaultStackParser,
  getCurrentScope,
  globalHandlersIntegration,
  httpContextIntegration,
  linkedErrorsIntegration,
  makeFetchTransport,
} from "@sentry/browser";

import { isChunkLoadError, reloadOnChunkError } from "@/lib/pwa/chunk-reload";
import { hardNavigateIfStale } from "@/lib/pwa/stale-build";
import { SENTRY_DATA_COLLECTION } from "@/lib/sentry/data-collection";
import { idOnlyIntegration } from "@/lib/sentry/id-only";
import {
  scrubBeforeSending,
  scrubBreadcrumb,
  scrubEventUrls,
} from "@/lib/sentry/scrub-urls";
import { resolveSentryEnvironment } from "@/lib/utils/sentry-environment";
import {
  sentryBrand,
  shouldDropLinkScannerEvent,
  shouldDropLocalhostEvent,
  shouldDropThirdPartyScriptEvent,
  shouldDropUnhandledTrpcRejection,
  shouldDropViewTransitionAbort,
  withRedactedText,
} from "@/lib/utils/sentry-filter";
import { installViewTransitionGuard } from "@/lib/view-transition-guard";

// Before React mounts: <ViewTransition> in a background tab (TIMETRACK-2E).
installViewTransitionGuard();

// Recover even without a DSN, before React mounts an error boundary.
window.addEventListener?.("error", (event) => {
  reloadOnChunkError(event.error ?? { message: event.message });
});
window.addEventListener?.("unhandledrejection", (event) => {
  reloadOnChunkError(event.reason);
});

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
const browserEnabled =
  process.env.NEXT_PUBLIC_SENTRY_BROWSER_ENABLED !== "false";

const client = new BrowserClient({
  transport: makeFetchTransport,
  stackParser: defaultStackParser,
  integrations: [
    globalHandlersIntegration(),
    dedupeIntegration(),
    linkedErrorsIntegration(),
    httpContextIntegration(),
    idOnlyIntegration(),
  ],
  dsn,
  enabled: browserEnabled && Boolean(dsn),

  // Beta og prod kører begge med NODE_ENV=production (#764). I browseren
  // afgør hostnavnet, medmindre NEXT_PUBLIC_SENTRY_ENVIRONMENT er bagt ind.
  environment: resolveSentryEnvironment({
    explicit: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    hostname: window.location.hostname,
    nodeEnv: process.env.NODE_ENV,
  }),

  // Kun fejl: ingen tracing (tracesSampleRate udeladt, så v11's span-
  // streaming optager intet), ingen trace-headere på udgående kald, ingen
  // session replay og ingen persondata.
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
  dataCollection: SENTRY_DATA_COLLECTION,
  sendClientReports: false,
  tracePropagationTargets: [],

  beforeSend(event, hint) {
    const exception = event.exception?.values?.at(-1);
    const error = isChunkLoadError(hint.originalException)
      ? hint.originalException
      : { name: exception?.type, message: exception?.value };
    if (isChunkLoadError(error)) {
      reloadOnChunkError(error);
      return null;
    }

    if (
      shouldDropLocalhostEvent(event) ||
      shouldDropThirdPartyScriptEvent(event, window.location.origin) ||
      shouldDropViewTransitionAbort(event) ||
      shouldDropLinkScannerEvent(event) ||
      shouldDropUnhandledTrpcRejection(event, hint)
    ) {
      return null;
    }

    event.tags = {
      ...event.tags,
      brand: sentryBrand(event, window.location.hostname),
    };
    // Query-strenge og token-stier i URL'er og Referer (lib/sentry/scrub-urls.ts).
    return withRedactedText(scrubEventUrls(event));
  },
  beforeBreadcrumb: scrubBreadcrumb,

  debug: false,
});

scrubBeforeSending(client);
getCurrentScope().setClient(client);
client.init();

// Fanen kører en gammel build (se lib/pwa/stale-build.ts): navigér med en
// fuld sideindlæsning i stedet for et RSC-kald, som den nye server måske
// ikke kan læse (Sentry TIMETRACK-1S).
export function onRouterTransitionStart(
  url: string,
  navigationType: "push" | "replace" | "traverse",
) {
  hardNavigateIfStale(url, navigationType);
}
