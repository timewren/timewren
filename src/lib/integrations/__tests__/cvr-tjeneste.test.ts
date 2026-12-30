import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Valkey-cachen er tom i hver test, så opslag uden nøgle altid kalder cvrapi.dk.
vi.mock("@/lib/valkey", () => {
  const m = {
    getValkey: () => ({ get: async () => null, set: async () => "OK" }),
  };
  return { ...m, getReadyValkey: m.getValkey };
});

const { captureEvent } = vi.hoisted(() => ({ captureEvent: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureEvent }));

import { lookupCVR, searchCVR, searchCVRMany } from "../cvr";

const mahope = {
  cvr: "39413892",
  navn: "Mahope",
  adresse: {
    vej: "Testvej",
    husnummer: "1",
    etage: "2",
    sidedoer: "tv",
    postnr: "8000",
    by: "Aarhus C",
  },
  branche: { kode: "620100", tekst: "Computerprogrammering" },
  status: "NORMAL",
  aktiv: true,
  stiftet: "2018-04-01",
  kontakt: { email: "info@example.dk", telefon: "12345678" },
};

const cvrapi = {
  vat: 39413892,
  name: "Mahope (cvrapi)",
  address: "Testvej 1",
  city: "Aarhus C",
  zipcode: "8000",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CVR_SERVICE_API_KEY", "test-noegle");
  vi.stubEnv("CVR_SERVICE_URL", "https://cvr.test");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const calledUrl = (n = 0) => String(fetchMock.mock.calls[n]?.[0]);

describe("CVR via Mahopes CVR-tjeneste", () => {
  it("slår et CVR-nummer op i tjenesten med nøglen og mapper felterne", async () => {
    fetchMock.mockResolvedValueOnce(json(mahope));
    const r = await lookupCVR("39 41 38 92");
    expect(calledUrl()).toBe("https://cvr.test/v1/virksomhed/39413892");
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("authorization"),
    ).toBe("Bearer test-noegle");
    expect(r).toMatchObject({
      cvrNumber: "39413892",
      name: "Mahope",
      address: "Testvej 1, 2 tv",
      city: "Aarhus C",
      postalCode: "8000",
      industry: "620100",
      status: "Aktiv",
      phoneNumber: "12345678",
      startDate: "2018-04-01",
    });
  });

  it("404 fra tjenesten betyder ikke fundet, uden fallback", async () => {
    fetchMock.mockResolvedValueOnce(json({ fejl: "Ikke fundet" }, 404));
    await expect(lookupCVR("12345678")).rejects.toThrow(
      "Ingen virksomhed fundet",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("bruger cvrapi.dk, når nøglen ikke er sat", async () => {
    vi.stubEnv("CVR_SERVICE_API_KEY", "");
    fetchMock.mockResolvedValueOnce(json(cvrapi));
    await lookupCVR("39413892");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calledUrl()).toContain("cvrapi.dk");
  });

  it("navnesøgning bruger tjenestens søgning og returnerer det bedste træf", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ resultater: [{ virksomhed: { ...mahope, aktiv: false } }] }),
    );
    const r = await searchCVR("mahope");
    expect(calledUrl()).toBe("https://cvr.test/v1/soeg?q=mahope&limit=1");
    expect(r).toMatchObject({ name: "Mahope", status: "Ophørt" });
  });

  it("navnesøgning uden træf giver null", async () => {
    fetchMock.mockResolvedValueOnce(json({ resultater: [] }));
    expect(await searchCVR("findes ikke")).toBeNull();
  });

  it("uden nøgle går telefonsøgning til cvrapi.dk", async () => {
    vi.stubEnv("CVR_SERVICE_API_KEY", "");
    fetchMock.mockResolvedValueOnce(json(cvrapi));
    await searchCVR("12 34 56 78 90");
    expect(calledUrl()).toContain("cvrapi.dk/api?phone=1234567890");
  });

  it("uden nøgle er 8 cifre et CVR-nummer hos cvrapi.dk, og intet andet spørges", async () => {
    vi.stubEnv("CVR_SERVICE_API_KEY", "");
    fetchMock.mockImplementation(async () => json({ error: "NOT_FOUND" }, 404));
    expect(await searchCVR("22334455")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calledUrl()).toContain("cvrapi.dk/api?vat=22334455");
  });
});

describe("searchCVRMany (navneforslag)", () => {
  it("returnerer flere mappede forslag fra tjenesten, kun aktive", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        resultater: [
          { virksomhed: mahope },
          {
            virksomhed: { ...mahope, cvr: "11111111", navn: "Mahope Hosting" },
          },
        ],
      }),
    );
    const r = await searchCVRMany("mahope", 5);
    expect(calledUrl()).toBe(
      "https://cvr.test/v1/soeg?q=mahope&limit=5&aktiv=true",
    );
    expect(r.map((c) => [c.cvrNumber, c.name])).toEqual([
      ["39413892", "Mahope"],
      ["11111111", "Mahope Hosting"],
    ]);
    expect(r[0]).toMatchObject({
      address: "Testvej 1, 2 tv",
      postalCode: "8000",
    });
  });

  it("giver tom liste uden træf og for tom søgetekst", async () => {
    fetchMock.mockResolvedValueOnce(json({ resultater: [] }));
    expect(await searchCVRMany("findes ikke")).toEqual([]);
    expect(await searchCVRMany("   ")).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uden nøgle giver den højst ét træf fra cvrapi.dk", async () => {
    vi.stubEnv("CVR_SERVICE_API_KEY", "");
    fetchMock.mockImplementation(async () => json(cvrapi));
    expect(await searchCVRMany("mahope")).toHaveLength(1);
    expect(calledUrl()).toContain("cvrapi.dk/api?search=mahope");
    expect(await searchCVRMany("12 34 56 78 90")).toHaveLength(1);
    expect(calledUrl(1)).toContain("cvrapi.dk/api?phone=1234567890");
  });

  it("en ophørt virksomhed er ophørt i både opslag og søgning hos cvrapi.dk", async () => {
    vi.stubEnv("CVR_SERVICE_API_KEY", "");
    const closed = { ...cvrapi, enddate: "31/12 - 2024" };
    fetchMock.mockImplementation(async () => json(closed));
    expect((await lookupCVR("39413892"))?.status).toBe("Ophørt");
    expect((await searchCVR("Mahope"))?.status).toBe("Ophørt");
    fetchMock.mockImplementation(async () => json(cvrapi));
    expect((await lookupCVR("39413892"))?.status).toBe("Aktiv");
  });

  it.each([
    [401, "CVR service rejected CVR_SERVICE_API_KEY", 1],
    [503, "CVR service failed", 2],
  ])(
    "%s: %s, som fejl efter %i forsøg, og igen efter en time, uden søgeteksten",
    async (status, message, attempts) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      captureEvent.mockClear();
      vi.spyOn(console, "error").mockImplementation(() => {});
      const fail = async () => {
        fetchMock.mockImplementation(async () => json({}, status));
        await expect(searchCVR("Opdigta Prøvesen")).rejects.toThrow();
      };
      for (let i = 1; i < attempts; i++) await fail();
      expect(captureEvent).not.toHaveBeenCalled();
      await fail();
      await fail();
      expect(captureEvent.mock.calls).toEqual([
        [
          {
            message,
            level: "error",
            extra: { reason: String(status) },
            fingerprint: ["cvr-service", message],
          },
        ],
      ]);
      vi.setSystemTime(Date.now() + 61 * 60_000);
      await fail();
      expect(captureEvent).toHaveBeenCalledTimes(2);
      fetchMock.mockImplementation(async () => json({ resultater: [] }));
      await searchCVR("Opdigta Prøvesen");
      vi.useRealTimers();
    },
  );

  it("enkelte udfald med svar imellem meldes ikke", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    captureEvent.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const answer of [
      () => json({ resultater: [] }),
      () => json({}, 404),
      () => json({ resultater: [] }),
    ]) {
      fetchMock.mockImplementation(async () => json({}, 503));
      await expect(searchCVR("mahope")).rejects.toThrow();
      fetchMock.mockImplementation(async () => answer());
      expect(await searchCVR("mahope")).toBeNull();
    }
    expect(captureEvent).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("telefonnumre i CVR-tjenesten", () => {
  /** Tjenesten kender ét nummer og intet CVR-nummer. */
  const phoneOnly = async (url: unknown) =>
    String(url).endsWith("/v1/telefon/22334455")
      ? json({
          nummer: "+45 22 33 44 55",
          antal: 2,
          virksomheder: [
            mahope,
            { ...mahope, cvr: "11111111", navn: "Mahope Hosting" },
          ],
        })
      : json({ fejl: "Ikke fundet" }, 404);

  it.each(["22334455", "22 33 44 55", "+45 22 33 44 55", "0045 22334455"])(
    "finder virksomheden på %s",
    async (query) => {
      fetchMock.mockImplementation(phoneOnly);
      expect((await searchCVR(query))?.name).toBe("Mahope");
      expect((await searchCVRMany(query)).map((c) => c.name)).toEqual([
        "Mahope",
        "Mahope Hosting",
      ]);
      expect(await searchCVRMany(query, 1)).toHaveLength(1);
    },
  );

  it("8 cifre, der er et CVR-nummer, slås ikke op som telefon", async () => {
    fetchMock.mockImplementation(async () => json(mahope));
    expect((await searchCVR("39413892"))?.cvrNumber).toBe("39413892");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("et tal, der hverken er CVR- eller telefonnummer, giver intet træf", async () => {
    fetchMock.mockImplementation(async () => json({ fejl: "ugyldigt" }, 400));
    expect(await searchCVR("12345678")).toBeNull();
    fetchMock.mockClear();
    expect(await searchCVR("12 34 56 78 90")).toBeNull();
    expect(await searchCVRMany("+46 70 123 45 67")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("med nøgle spørges cvrapi.dk aldrig", () => {
  const failures: [string, () => Promise<Response>, string][] = [
    ["500", async () => json({}, 500), "virker ikke lige nu"],
    ["401", async () => json({}, 401), "virker ikke lige nu"],
    ["429", async () => json({}, 429), "midlertidigt begrænset"],
    ["ulæseligt svar", async () => new Response("<html>"), "virker ikke"],
    [
      "timeout",
      async () => {
        throw new DOMException("timeout", "TimeoutError");
      },
      "svarer ikke lige nu",
    ],
    [
      "intet netværk",
      async () => {
        throw new TypeError("fetch failed");
      },
      "virker ikke lige nu",
    ],
  ];

  it.each(failures)(
    "%s: brugeren kan prøve igen eller skrive selv",
    async (_, answer, text) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      fetchMock.mockImplementation(answer);
      for (const lookup of [
        () => lookupCVR("39413892"),
        () => searchCVR("39413892"),
        () => searchCVR("+45 22 33 44 55"),
        () => searchCVR("004512345678"),
        () => searchCVR("mahope"),
        () => searchCVRMany("mahope"),
        () => searchCVRMany("22334455"),
      ]) {
        const error = await lookup().then(
          () => null,
          (e: Error) => e,
        );
        expect(error?.name).toBe("CvrLookupError");
        expect(error?.message).toContain(text);
        expect(error?.message).toContain("udfyld felterne selv");
      }
      const urls = fetchMock.mock.calls.map(([url]) => String(url));
      expect(urls).toHaveLength(7);
      expect(
        urls.filter((url) => !url.startsWith("https://cvr.test/")),
      ).toEqual([]);
    },
  );

  it("falder telefonopslaget ud, meldes det som en fejl og ikke som intet træf", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation(async (url) =>
      String(url).includes("/virksomhed/") ? json({}, 404) : json({}, 503),
    );
    await expect(searchCVR("22334455")).rejects.toThrow("virker ikke lige nu");
  });
});
