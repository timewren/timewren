// This file configures the initialization of Sentry for edge features (middleware, edge routes, and so on).
// The config you add here will be used whenever one of the edge features is loaded.
// Note that this config is unrelated to the Vercel Edge Runtime and is also required when running locally.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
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
  shouldDropLocalhostEvent,
  withoutExtensionTokens,
  withoutRequestBody,
  withRedactedText,
} from "@/lib/utils/sentry-filter";

// Opslag via et alias i stedet for process.env.X, så Next ikke bager
// build-tidens værdi ind: beta og prod skal kunne skilles ad ved runtime.
const runtimeEnv = process.env;

const client = Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  // Beta og prod kører begge med NODE_ENV=production (#764)
  environment: resolveSentryEnvironment({
    explicit: runtimeEnv.SENTRY_ENVIRONMENT,
    appUrl: runtimeEnv.NEXT_PUBLIC_APP_URL,
    nodeEnv: process.env.NODE_ENV,
  }),

  // Kun fejl, ingen tracing (tracesSampleRate udeladt) som i browseren.
  // Transaktionerne gav Sentry-performance-issues som "Degraded HTTP
  // Operation" (TIMETRACK-16), som ikke er fejl og ikke kan handles på.
  // Uden tracesSampleRate/tracesSampler optager v11's span-streaming intet.

  // Ingen persondata, se lib/sentry/data-collection.ts.
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
  dataCollection: SENTRY_DATA_COLLECTION,
  // Lægges til standardintegrationerne.
  integrations: [idOnlyIntegration()],
  // Ingen client reports (optællinger af droppede spans m.m.): kun fejl.
  sendClientReports: false,

  beforeSend(event) {
    if (shouldDropLocalhostEvent(event)) {
      return null;
    }

    event.tags = { ...event.tags, brand: sentryBrand(event) };
    return withRedactedText(
      scrubEventUrls(withoutExtensionTokens(withoutRequestBody(event))),
    );
  },

  // Konsol-linjer kan indeholde kunders data og sendes aldrig med. Resten
  // mister query-strenge og token-stier i URL'er (lib/sentry/scrub-urls.ts).
  beforeBreadcrumb: (breadcrumb) =>
    breadcrumb.category === "console" ? null : scrubBreadcrumb(breadcrumb),

  // Setting this option to true will print useful information to the console while you're setting up Sentry.
  debug: false,
});

scrubBeforeSending(client);
