// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://timetrack.dk/dashboard"}
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Kører den rigtige opsætning fra instrumentation-client.ts. Kun DSN og
// transport skiftes ud, så intet forlader maskinen, og prøven ser det,
// browseren ville sende.
type Envelope = [unknown, [{ type: string }, Record<string, unknown>][]];
const envelopes = vi.hoisted(() => [] as unknown[]);

vi.mock("@sentry/browser", async (original) => ({
  ...(await original<typeof import("@sentry/browser")>()),
  makeFetchTransport: () => ({
    send: async (envelope: unknown) => {
      envelopes.push(envelope);
      return { statusCode: 200 };
    },
    flush: async () => true,
  }),
}));

const EMAIL = "opdigtet@example.org";
const PERSON = {
  id: "user-1",
  email: EMAIL,
  username: "Opdigtet Person",
  phone: "+4512345678",
  address: "Opdigtet Vej 1",
};

let Sentry: typeof import("@sentry/browser");
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@sentry.invalid/1");
  Sentry = await import("@sentry/browser");
  await import("../../instrumentation-client");
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  envelopes.length = 0;
  Sentry.setUser(null);
});

async function sent(type: string) {
  await Sentry.flush(2000);
  const items = (envelopes as Envelope[]).flatMap(([, list]) => list);
  const found = items.filter(([header]) => header.type === type);
  expect(found).toHaveLength(1);
  // Hele forsendelsen, også hovedet.
  const everything = JSON.stringify(envelopes);
  for (const value of ["example.org", "Opdigtet", "12345678"]) {
    expect(everything).not.toContain(value);
  }
  return found[0][1];
}

it("en fejl sendes kun med brugerens id", async () => {
  Sentry.setUser(PERSON);
  Sentry.setTag("kontakt", EMAIL);
  Sentry.setExtra("svar", { til: [EMAIL] });
  Sentry.addBreadcrumb({ category: "ui", message: `Sendt til ${EMAIL}` });
  Sentry.captureException(new Error(`Kunne ikke sende til ${EMAIL}`));
  expect((await sent("event")).user).toEqual({ id: "user-1" });
});

it("det samme for feedback, der går uden om beforeSend", async () => {
  Sentry.setUser(PERSON);
  Sentry.addBreadcrumb({ category: "ui", message: `Sendt til ${EMAIL}` });
  Sentry.captureFeedback({ message: "Feedback 1234" });
  expect((await sent("feedback")).user).toEqual({ id: "user-1" });
});

it("en bruger uden id sendes ikke", async () => {
  Sentry.setUser({ email: EMAIL });
  Sentry.captureException(new Error("fejl"));
  expect((await sent("event")).user).toBeUndefined();
});
