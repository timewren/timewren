// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Den rigtige opsætning og det rigtige SDK. Kun transporten skiftes ud, så intet
// forlader maskinen, og prøven ser det, udvidelsen ville sende.
type Envelope = [unknown, [{ type: string }, Record<string, unknown>][]];
const envelopes = vi.hoisted(() => [] as unknown[]);

vi.mock("@sentry/browser", async (original) => {
  const actual = await original<typeof import("@sentry/browser")>();
  return {
    ...actual,
    init: (options: Parameters<typeof actual.init>[0]) =>
      actual.init({
        ...options,
        transport: () => ({
          send: async (envelope: unknown) => {
            envelopes.push(envelope);
            return { statusCode: 200 };
          },
          flush: async () => true,
        }),
      }),
  };
});

let sdk: typeof import("@sentry/browser");
let ApiError: typeof import("./api-error").ApiError;
beforeAll(async () => {
  vi.stubEnv("VITE_SENTRY_DSN", "https://public@sentry.invalid/1");
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => ({ version: "2.9.1" }) },
    storage: { local: { get: async () => ({}) } },
  });
  sdk = await import("@sentry/browser");
  ({ ApiError } = await import("./api-error"));
  const { initSentry } = await import("./sentry");
  initSentry("popup");
  await vi.waitFor(() => expect(sdk.getClient()).toBeDefined());
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  envelopes.length = 0;
});

async function sent() {
  await sdk.flush(2000);
  const events = (envelopes as Envelope[])
    .flatMap(([, items]) => items)
    .filter(([header]) => header.type === "event");
  expect(events).toHaveLength(1);
  const everything = JSON.stringify(envelopes);
  for (const value of ["example.org", "Opdigtet"]) {
    expect(everything).not.toContain(value);
  }
  return events[0][1];
}

it("klik, konsollinjer og brugerens oplysninger følger ikke med", async () => {
  const button = document.createElement("button");
  button.setAttribute("aria-label", "Opdigtet Kunde");
  document.body.append(button);
  button.click();
  console.info("Opdigtet Kunde");
  sdk.setUser({ id: "user-1", email: "opdigtet@example.org" });
  sdk.captureException(new Error("Kunne ikke sende til en@example.org"));
  const event = await sent();
  expect(event.user).toEqual({ id: "user-1" });
  expect(event.tags).toMatchObject({ extensionContext: "popup" });
});

it("mailadresser i ekstra felter, tags og spor følger ikke med", async () => {
  sdk.addBreadcrumb({ category: "api", message: "til en@example.org" });
  sdk.captureException(new Error("Fejl"), {
    tags: { kilde: "fra en@example.org", procedure: "time.create" },
    extra: { forsoeg: 2, svar: { til: ["Se linje\nen@example.org"] } },
  });
  const event = await sent();
  expect(event.tags).toMatchObject({
    kilde: "fra [email]",
    procedure: "time.create",
  });
  expect(event.extra).toMatchObject({
    forsoeg: 2,
    svar: { til: ["Se linje\n[email]"] },
  });
  expect(JSON.stringify(event.breadcrumbs)).toContain("til [email]");
});

it("en afvist værdi, der ikke er en fejl, sendes uden sit indhold", async () => {
  sdk.captureException({ navn: "Opdigtet Kunde" });
  const event = await sent();
  expect(event.exception).toBeDefined();
  expect(event.extra ?? {}).not.toHaveProperty("__serialized__");
});

it("et felt, der ikke kan læses, udelades, og rapporten sendes", async () => {
  sdk.captureException(new Error("Fejl"), { extra: { tal: 1n } });
  const event = await sent();
  expect(event.exception).toBeDefined();
});

it("teksten i et svar fra serveren følger ikke med, men stakken gør", async () => {
  sdk.captureException(
    new ApiError("Projektet Opdigtet findes ikke", "http", 404),
    { tags: { procedure: "time.create" } },
  );
  const event = await sent();
  const [exception] = (
    event.exception as {
      values: { type: string; value: string; stacktrace?: object }[];
    }
  ).values;
  expect(exception).toMatchObject({ type: "ApiError", value: "API error" });
  expect(exception.stacktrace).toBeDefined();
  expect(event.tags).toMatchObject({ procedure: "time.create" });
});
