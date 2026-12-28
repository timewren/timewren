import { beforeAll, describe, expect, it, vi } from "vitest";

// Kører den rigtige Sentry.init fra sentry.server.config.ts. Kun DSN og
// transport skiftes ud, så intet forlader maskinen, og testen ser præcis de
// envelopes, serveren ville sende.
type Envelope = [unknown, [{ type: string }, unknown][]];
const envelopes: Envelope[] = [];

vi.mock("@sentry/nextjs", async (importOriginal) => {
  // Node's CJS-lexer ser ikke SDK'ets videreeksporter fra @sentry/node, så
  // det fulde API ligger kun på default.
  type Sdk = typeof import("@sentry/nextjs");
  const module = await importOriginal<Sdk & { default?: Sdk }>();
  const actual = module.default ?? module;
  return {
    ...actual,
    init: (options: Parameters<typeof actual.init>[0]) =>
      actual.init({
        ...options,
        dsn: "https://public@sentry.invalid/1",
        transport: () => ({
          send: async (envelope: Envelope) => {
            envelopes.push(envelope);
            return { statusCode: 200 };
          },
          flush: async () => true,
        }),
      }),
  };
});

const Sentry = await import("@sentry/nextjs");

const PORTAL_TOKEN = "test-token-000000000000000000000";
const ROUTER_TREE = encodeURIComponent(
  JSON.stringify([
    "",
    { children: [["token", PORTAL_TOKEN, "d", null], {}, null, null] },
  ]),
);

// Request, som Next-SDK'et lægger den på scopet (wrapRouteHandlerWithSentry,
// captureRequestError), med alt det, v11 ellers sender med: cookies, en body,
// query-parametre og identificerende headere.
const NORMALIZED_REQUEST = {
  method: "POST",
  url: "https://timetrack.dk/api/trpc/time.create?email=someone%40example.org",
  query_string: "email=someone%40example.org",
  headers: {
    host: "timetrack.dk",
    rsc: "1",
    // Fra en navigation væk fra /portal/t/[token]: tokenet står i træet.
    "next-router-state-tree": ROUTER_TREE,
    cookie: "theme=dark; locale=da",
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64)",
    "x-forwarded-for": "203.0.113.7",
    referer: "https://timetrack.dk/dashboard?client=acme",
  },
  cookies: { theme: "dark", locale: "da" },
  data: '{"description":"Møde med kunden"}',
};

// Værdien opstår først ved runtime. Kildelinjerne omkring en frame sendes
// (frameContextLines), så en strenglitteral her ville altid dukke op.
const LOCAL_VALUE = `lokal-${process.pid}`;

function failWithLocals(): never {
  const description = LOCAL_VALUE.toUpperCase();
  throw new Error(`kunne ikke gemme (${description.length})`);
}

type SentItem = { type: string; payload: Record<string, unknown> };

function sentItems(): SentItem[] {
  return envelopes.flatMap(([, items]) =>
    items.map(([header, payload]) => ({
      type: header.type,
      payload: payload as Record<string, unknown>,
    })),
  );
}

/** De to fejl kan blive sendt i vilkårlig rækkefølge. */
function sentEvent(text = "kunne ikke gemme"): Record<string, unknown> {
  const event = sentItems().find(
    ({ type, payload }) =>
      type === "event" && JSON.stringify(payload.exception).includes(text),
  )?.payload;
  if (!event) throw new Error("Sentry sendte intet event");
  return event;
}

describe("Sentry på serveren", () => {
  beforeAll(async () => {
    await import("../../../sentry.server.config");

    Sentry.withIsolationScope((scope) => {
      scope.setSDKProcessingMetadata({
        normalizedRequest: NORMALIZED_REQUEST,
        ipAddress: "203.0.113.7",
      });
      Sentry.setUser({
        id: "user-1",
        email: "opdigtet@example.org",
        username: "Opdigtet Person",
        phone: "+4512345678",
      });
      Sentry.setTag("kontakt", "opdigtet@example.org");
      Sentry.setExtra("svar", { til: ["opdigtet@example.org"] });
      // Selv kode, der beder om et span, må ikke give tracing-data.
      Sentry.startSpan(
        { name: "trpc.time.create", op: "trpc.mutation" },
        () => {
          try {
            failWithLocals();
          } catch (error) {
            Sentry.captureException(error);
          }
        },
      );
    });

    // Sådan melder Next en fejl under en sidevisning (instrumentation.ts).
    Sentry.captureRequestError(
      new Error("fejl under visning"),
      {
        path: `/portal/t/${PORTAL_TOKEN}?q=1`,
        method: "GET",
        headers: { host: "timetrack.dk" },
      },
      {
        routerKind: "App Router",
        routePath: "/portal/t/[token]",
        routeType: "render",
      },
    );

    // Feedback går uden om beforeSend.
    Sentry.captureFeedback({
      message: "Feedback ABC",
      url: `/r/${PORTAL_TOKEN}?q=1`,
    });

    // close tømmer også sessioner og client reports, så de kommer med her.
    await Sentry.close(2000);
  });

  it("sender kun fejl og feedback", () => {
    // En release-health-session pr. proces kommer med, når SDK'et finder et
    // release (fx GITHUB_SHA i CI); den bærer ingen request- eller brugerdata.
    const types = sentItems()
      .map((item) => item.type)
      .filter((type) => type !== "session")
      .sort();
    expect(types).toEqual(["event", "event", "feedback"]);
  });

  it("sender ikke adgangslinks i serverfejl og feedback", () => {
    const body = JSON.stringify(envelopes);
    expect(body).toContain("fejl under visning");
    expect(body).toContain('"url":"/r/[Filtered]?[Filtered]"');
    expect(body).not.toContain(PORTAL_TOKEN);
    expect(body).not.toContain("example.org");
  });

  it("sender ingen cookies, body eller query-parametre", () => {
    const request = sentEvent().request as Record<string, unknown>;

    expect(request.method).toBe("POST");
    expect(request).not.toHaveProperty("cookies");
    expect(request).not.toHaveProperty("data");
    expect(request.query_string).toBeUndefined();
    expect(String(request.url)).not.toContain("example.org");
  });

  it("sender kun de headere, støjfiltrene skal bruge", () => {
    const request = sentEvent().request as Record<string, unknown>;
    const headers = request.headers as Record<string, string>;

    expect(headers.host).toBe("timetrack.dk");
    expect(headers.rsc).toBe("1");
    expect(headers).not.toHaveProperty("next-router-state-tree");
    for (const name of ["cookie", "user-agent", "x-forwarded-for", "referer"]) {
      expect([undefined, "[Filtered]"]).toContain(headers[name]);
    }
  });

  it("sender ikke adgangslinks i stien, når Next melder en fejl", () => {
    const event = sentEvent("fejl under visning");
    const contexts = event.contexts as Record<string, unknown>;
    expect(contexts.nextjs).toMatchObject({
      request_path: "/portal/t/[Filtered]",
      // Også rutens skabelon renses. Siden kan stadig genkendes.
      router_path: "/portal/t/[Filtered]",
    });
    expect(JSON.stringify(event)).not.toContain(PORTAL_TOKEN);
  });

  it("sender ingen lokale variabler, IP eller persondata", () => {
    const event = sentEvent();
    const frames = (
      event.exception as {
        values: { stacktrace?: { frames?: Record<string, unknown>[] } }[];
      }
    ).values.flatMap((value) => value.stacktrace?.frames ?? []);

    expect(frames.length).toBeGreaterThan(0);
    expect(frames.filter((frame) => "vars" in frame)).toEqual([]);
    // Brugerens id sætter appen selv (trpc.ts); IP'en må ikke udledes.
    expect(event.user).toEqual({ id: "user-1" });

    const serialized = JSON.stringify(event);
    for (const secret of [
      LOCAL_VALUE.toUpperCase(),
      "example.org",
      "203.0.113.7",
      "theme",
      "Mozilla",
      "acme",
      "Møde med kunden",
      "Opdigtet Person",
      "12345678",
      PORTAL_TOKEN,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });
});
