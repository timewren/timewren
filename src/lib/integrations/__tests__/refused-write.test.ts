import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDefiniteSendFailure } from "@/lib/invoices/provider-export-state";
import { BaseIntegration } from "../base";
import { BillyIntegration } from "../billy";
import { DineroIntegration } from "../dinero";

/**
 * After a write, only the provider's own refusal means that nothing was made
 * or sent. Something in between can replace any answer.
 */
const REFUSALS = [400, 401, 403, 404, 409, 422, 429];
const PAGE = "<!DOCTYPE html><html><h1>Error</h1></html>";
const UNKNOWN: [string, string | null][] = [
  ["a web page", PAGE],
  ["nothing", null],
  ["half an answer", '{"code":4'],
  ["an empty object", "{}"],
  ["a gateway's own words", '{"message":"Forbidden"}'],
  ["a code that is empty", '{"code":null,"errorCode":"","message":"No"}'],
];

const CLIENTS = {
  billy: () => new BillyIntegration("key"),
  dinero: () => new DineroIntegration("key", "org"),
};
const OWN: Record<keyof typeof CLIENTS, (status: number) => object> = {
  billy: () => ({ meta: { success: false }, errorMessage: "Afvist" }),
  dinero: (status: number) => ({
    code: status === 404 ? 40 : 42,
    message: "Afvist",
  }),
};
type Client = ReturnType<(typeof CLIENTS)[keyof typeof CLIENTS]>;
const WRITES: [string, (client: Client) => Promise<unknown>][] = [
  ["a draft", (client) => client.createInvoice({} as never)],
  [
    "a mail",
    (client) =>
      client instanceof BillyIntegration
        ? client.sendInvoice("i", {
            contactPersonId: "p",
            subject: "s",
            body: "b",
          })
        : client.sendInvoice("i", "kunde@example.test"),
  ],
];

const fetchMock = vi.fn();
const answer = (status: number, body: string | null) =>
  fetchMock.mockImplementation(async () => new Response(body, { status }));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  vi.spyOn(
    BaseIntegration.prototype as unknown as { delay: () => Promise<void> },
    "delay",
  ).mockResolvedValue();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a booking in Billy, which is a PUT", () => {
  const failure = () =>
    CLIENTS.billy()
      .approveInvoice("i")
      .then(
        () => {
          throw new Error("the booking should have failed");
        },
        (error: unknown) => error,
      );

  it.each(REFUSALS)("%i in Billy's words means not booked", async (status) => {
    answer(status, JSON.stringify(OWN.billy(status)));
    expect(isDefiniteSendFailure(await failure())).toBe(true);
  });

  it.each(
    REFUSALS.flatMap((status) =>
      UNKNOWN.map(([name, body]) => [status, name, body] as const),
    ),
  )("%i with %s may be booked", async (status, _name, body) => {
    answer(status, body);
    expect(isDefiniteSendFailure(await failure())).toBe(false);
  });

  it.each([
    ["a 429 from something in between", 429, "{}"],
    ["its own 503", 503, JSON.stringify(OWN.billy(503))],
  ])(
    "may be booked by the first call when the second is refused: %s",
    async (_, status, body) => {
      answer(400, JSON.stringify(OWN.billy(400)));
      fetchMock.mockImplementationOnce(
        async () => new Response(body, { status }),
      );
      expect(isDefiniteSendFailure(await failure())).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      fetchMock.mockClear();
      fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
      expect(isDefiniteSendFailure(await failure())).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("is not booked when both calls are refused", async () => {
    answer(400, JSON.stringify(OWN.billy(400)));
    fetchMock.mockImplementationOnce(
      async () => new Response(JSON.stringify(OWN.billy(429)), { status: 429 }),
    );
    expect(isDefiniteSendFailure(await failure())).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("is still sent again after any 429", async () => {
    answer(429, "{}");
    await failure();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("waits as long as a 429 asks before it is sent again", async () => {
    const delay = vi.spyOn(
      BaseIntegration.prototype as unknown as {
        delay: (ms: number) => Promise<void>;
      },
      "delay",
    );
    fetchMock.mockImplementation(
      async () =>
        new Response("{}", { status: 429, headers: { "Retry-After": "7" } }),
    );
    await failure();
    expect(delay.mock.calls).toEqual([[7000], [7000]]);
  });
});

describe("a renewed login in Dinero", () => {
  const CALLS: [
    string,
    string | null,
    (client: DineroIntegration) => Promise<unknown>,
  ][] = [
    ["a read", null, (client) => client.ensureLogin()],
    [
      "a refused draft",
      JSON.stringify(OWN.dinero(401)),
      (client) => client.createInvoice({} as never),
    ],
  ];
  it.each(CALLS)("is used when %s is sent again", async (_, body, call) => {
    answer(200, "{}");
    fetchMock.mockImplementationOnce(
      async () => new Response(body, { status: 401 }),
    );
    const client = CLIENTS.dinero();
    client.setAuthRefresh(async () => {
      client.updateApiKey("new");
      return true;
    });
    // Only what was sent matters here, not how the answer is read.
    await call(client).catch(() => undefined);
    const sent = fetchMock.mock.calls.map(
      ([, init]) => new Headers(init.headers),
    );
    expect(sent.map((h) => h.get("Authorization"))).toEqual([
      "Bearer key",
      "Bearer new",
    ]);
    expect(sent[1].get("Content-Type")).toBe("application/json");
  });
});

describe.each(["billy", "dinero"] as const)("%s", (provider) => {
  describe.each(WRITES)("%s", (_, write) => {
    const failure = (client: Client = CLIENTS[provider]()) =>
      write(client).then(
        () => {
          throw new Error("the write should have failed");
        },
        (error: unknown) => error,
      );

    it.each(REFUSALS)("%i in its own words is a refusal", async (status) => {
      answer(status, JSON.stringify(OWN[provider](status)));
      expect(isDefiniteSendFailure(await failure())).toBe(true);
    });

    it.each(
      REFUSALS.flatMap((status) =>
        UNKNOWN.map(([name, body]) => [status, name, body] as const),
      ),
    )(
      "%i with %s is uncertain and is not sent again",
      async (status, _name, body) => {
        answer(status, body);
        expect(isDefiniteSendFailure(await failure())).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it.each([408, 500, 502, 503, 504])(
      "%i is uncertain, also in its own words",
      async (status) => {
        answer(status, JSON.stringify(OWN[provider](status)));
        expect(isDefiniteSendFailure(await failure())).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );

    it("a web page with 200 and a timeout are uncertain", async () => {
      answer(200, PAGE);
      expect(isDefiniteSendFailure(await failure())).toBe(false);
      fetchMock.mockRejectedValue(new DOMException("aborted", "AbortError"));
      expect(isDefiniteSendFailure(await failure())).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("is only sent again with a new login after its own 401", async () => {
      const renewed = () => {
        const client = CLIENTS[provider]();
        const refresh = vi.fn(async () => true);
        client.setAuthRefresh(refresh);
        return { client, refresh };
      };
      answer(401, null);
      const unknown = renewed();
      expect(isDefiniteSendFailure(await failure(unknown.client))).toBe(false);
      expect(unknown.refresh).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      fetchMock.mockClear();
      answer(401, JSON.stringify(OWN[provider](401)));
      const own = renewed();
      expect(isDefiniteSendFailure(await failure(own.client))).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ["an empty answer", null],
    ["half an answer", '{"invoices":['],
  ])("a draft that got 200 with %s is uncertain", async (_, body) => {
    answer(200, body);
    const [, create] = WRITES[0];
    const error = await create(CLIENTS[provider]()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(isDefiniteSendFailure(error)).toBe(false);
  });
});
