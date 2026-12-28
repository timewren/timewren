import type { Event } from "@sentry/nextjs";
import { scrubUrl, scrubUrlsInText } from "@/lib/sentry/scrub-urls";
import { redactValue } from "@/lib/utils/redact-error";

/** A field that cannot be cleaned is left out; the report itself is still sent. */
function clean<T>(value: T): T | undefined {
  try {
    return redactValue(value);
  } catch {
    return undefined;
  }
}

function cleanContexts(event: Event): Event["contexts"] {
  const contexts = clean(event.contexts);
  if (!contexts) return undefined;
  const { nextjs, feedback } = contexts;
  if (typeof nextjs?.request_path === "string") {
    contexts.nextjs = {
      ...nextjs,
      request_path: scrubUrl(nextjs.request_path),
    };
  }
  if (feedback) {
    const { name: _name, contact_email: _email, ...rest } = feedback;
    for (const key of ["message", "url"]) {
      const text = rest[key];
      if (typeof text === "string") rest[key] = scrubUrlsInText(text);
    }
    contexts.feedback = rest;
  }
  return contexts;
}

/**
 * A report names the user by internal id only, whatever a caller put on the
 * scope, and contexts, extra fields, tags and breadcrumbs are cleaned like
 * error texts. As an integration this runs for every kind of event; feedback
 * never reaches `beforeSend`.
 */
export const idOnlyIntegration = () => ({
  name: "IdOnly",
  processEvent<T extends Event>(event: T): T {
    if (event.user) {
      const { id } = event.user;
      event.user = id === undefined ? undefined : { id };
    }
    if (event.contexts) event.contexts = cleanContexts(event);
    if (event.extra) event.extra = clean(event.extra);
    if (event.tags) event.tags = clean(event.tags);
    if (event.breadcrumbs) event.breadcrumbs = clean(event.breadcrumbs);
    return event;
  },
});
