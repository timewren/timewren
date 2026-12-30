import type { Event } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import {
  scrubBreadcrumb,
  scrubEventUrls,
  scrubUrl,
  scrubUrlsInText,
} from "./scrub-urls";

const TOKEN = "test-token-000000000000000000000";

describe("scrubUrl", () => {
  it.each([
    [
      "https://timetrack.dk/dashboard/clients?search=Hansens%20VVS#top",
      "https://timetrack.dk/dashboard/clients?[Filtered]",
    ],
    [
      `https://timetrack.dk/portal/t/${TOKEN}`,
      "https://timetrack.dk/portal/t/[Filtered]",
    ],
    [`/r/${TOKEN}?ref=mail`, "/r/[Filtered]?[Filtered]"],
    [
      `https://timetrack.dk/api/data-export/${TOKEN}/download`,
      "https://timetrack.dk/api/data-export/[Filtered]/download",
    ],
    [
      `https://timetrack.dk/api/auth/reset-password/${TOKEN}?callbackURL=/x`,
      "https://timetrack.dk/api/auth/reset-password/[Filtered]?[Filtered]",
    ],
    [
      "https://cvr.mahoje.dk/v1/telefon/22334455",
      "https://cvr.mahoje.dk/v1/telefon/[Filtered]",
    ],
    [
      "https://cvr.mahoje.dk/v1/virksomhed/22334455",
      "https://cvr.mahoje.dk/v1/virksomhed/[Filtered]",
    ],
    // Et ukendt sted med en nøgle-lignende sti
    [
      `https://timewren.com/invite/${TOKEN}`,
      "https://timewren.com/invite/[Filtered]",
    ],
    [`GET /portal/t/${TOKEN}`, "GET /portal/t/[Filtered]"],
    // Uden cifre fanger den generelle regel ikke tokenet; præfikset gør.
    [`/portal/timeseddel/${"a".repeat(43)}`, "/portal/timeseddel/[Filtered]"],
    // Fejlskrevne links: store bogstaver, kodede tegn og tegn fra kopiering
    [`/Portal/T/${"a".repeat(43)}`, "/Portal/T/[Filtered]"],
    [`/Portal/x/${TOKEN}),`, "/Portal/x/[Filtered]"],
    [`/portal%2Ft%2F${TOKEN}`, "/[Filtered]"],
    [`/portal%252Ft%252F${TOKEN}`, "/[Filtered]"],
    [`/invite/%20${TOKEN}`, "/invite/[Filtered]"],
    // Kodede tegn midt i nøglen, som ellers deler den i korte stykker
    ["/invite/ab1cd2ef3gh4%5Fij5kl6mn7op8%2Dqr", "/invite/[Filtered]"],
    ["/invite/ab1cd2ef3gh4%255Fij5kl6mn7op8", "/invite/[Filtered]"],
    // To links sat sammen: ingen af nøglerne må stå tilbage
    [
      `https://timetrack.dk/r/${TOKEN}https://timetrack.dk/portal/t/${TOKEN}`,
      "https://timetrack.dk/r/[Filtered]//timetrack.dk/portal/t/[Filtered]",
    ],
    [
      `/portal/timeseddel/${"a".repeat(43)}https:/timetrack.dk/portal/t/${TOKEN}`,
      "/portal/timeseddel/[Filtered]/timetrack.dk/portal/t/[Filtered]",
    ],
    // Ingen af de to ligner en nøgle; kun præfikset fanger dem
    [
      `/portal/timeseddel/${"a".repeat(43)}/r/${"b".repeat(43)}`,
      "/portal/timeseddel/[Filtered]/r/[Filtered]",
    ],
    [`/invite/${TOKEN}/r/x`, "/invite/[Filtered]/r/[Filtered]"],
    [`/r//x/r/${"a".repeat(43)}`, "/r//x/r/[Filtered]"],
    // En nøgle uden tal
    ["/invite/qWeRTyuIOpASdfGHjkLzXcVBnm_-qWe", "/invite/[Filtered]"],
  ])("%s", (input, expected) => {
    expect(scrubUrl(input)).toBe(expected);
  });

  it("beholder id'er og almindelige stier", () => {
    const id = "3f2a9c1e-8b7d-4e6f-a5c4-1d2e3f4a5b6c";
    expect(scrubUrl(`https://timetrack.dk/dashboard/projects/${id}`)).toBe(
      `https://timetrack.dk/dashboard/projects/${id}`,
    );
    expect(scrubUrl("/dashboard/time")).toBe("/dashboard/time");
    for (const path of [
      "/api/trpc/clientPortalAccess.regenerateToken,timeEntries.getRunning",
      "/api/trpc/organizationSettings",
      "/blog/en-meget-lang-overskrift-uden-tal",
    ])
      expect(scrubUrl(path)).toBe(path);
    expect(scrubUrl("/blog/freelancer-timepris-2026")).toBe(
      "/blog/freelancer-timepris-2026",
    );
    // Kun ord og et årstal til sidst; alt andet langt med tal er en nøgle.
    for (const key of [
      "abcd-efgh-ijkl-mnop-qrst-1234",
      "freelancer-t1mepris-abcd-2026",
      "Freelancer-timepris-xx-2026",
      "abcdefghijklmnopqrstuvwxyz2026",
    ])
      expect(scrubUrl(`/invite/${key}`)).toBe("/invite/[Filtered]");
    expect(scrubUrl("Ikke en URL?")).toBe("Ikke en URL?");
  });

  it("klipper URL'er i fri tekst", () => {
    expect(
      scrubUrlsInText("fetch failed: https://timetrack.dk/x?email=a@b.dk"),
    ).toBe("fetch failed: https://timetrack.dk/x?[Filtered]");
  });

  it.each([
    ["GET /portal/t/secret123?q=test", "GET /portal/t/[Filtered]?[Filtered]"],
    [
      'fejl ved "/dashboard/clients?search=Hansen"',
      'fejl ved "/dashboard/clients?[Filtered]"',
    ],
    [`(/r/${TOKEN})`, "(/r/[Filtered])"],
    ["url=/x?email=a@b.dk", "url=/x?[Filtered]"],
    // Klammer, protokol-relative URL'er og parenteser i query'en (review 2)
    [
      "Failed [/portal/t/secret123?q=test]",
      "Failed [/portal/t/[Filtered]?[Filtered]",
    ],
    [
      "GET //timetrack.dk/portal/t/secret123?q=test",
      "GET //timetrack.dk/portal/t/[Filtered]?[Filtered]",
    ],
    ["GET /search?q=foo(bar)secret123", "GET /search?[Filtered]"],
    [
      "se https://timetrack.dk/x?q=a(b)c og /r/secret123",
      "se https://timetrack.dk/x?[Filtered] og /r/[Filtered]",
    ],
    [`fejl:/r/${TOKEN}`, "fejl:/r/[Filtered]"],
    // Punktsegmenter, apostrof i søgeteksten og IPv6 med port (review 3)
    ["GET ./portal/t/secret123?q=test", "GET ./portal/t/[Filtered]?[Filtered]"],
    [
      "GET ../portal/t/secret123?q=test",
      "GET ../portal/t/[Filtered]?[Filtered]",
    ],
    ["GET /search?q=foo'secret123", "GET /search?[Filtered]"],
    [
      "GET https://[2001:db8::1]:8443/portal/t/secret123?q=test",
      "GET https://[2001:db8::1]:8443/portal/t/[Filtered]?[Filtered]",
    ],
    // Ikke stier: brøker, protokol-relative værter og almindelig tekst
    ["1/2 time og a/b", "1/2 time og a/b"],
    ["Ikke en URL?", "Ikke en URL?"],
  ])("klipper relative stier i fri tekst: %s", (input, expected) => {
    expect(scrubUrlsInText(input)).toBe(expected);
    // Fejl renses både i beforeSend og i sidste led.
    expect(scrubUrlsInText(expected)).toBe(expected);
  });
});

describe("scrubEventUrls", () => {
  it("fjerner query fra request, Referer, transaction og breadcrumbs", () => {
    const event: Event = {
      transaction: `/portal/t/${TOKEN}`,
      request: {
        url: "https://timetrack.dk/dashboard?q=Hansen",
        query_string: "q=Hansen",
        headers: {
          Referer: "https://timetrack.dk/dashboard/clients?search=Hansen",
          host: "timetrack.dk",
        },
      },
      breadcrumbs: [
        {
          category: "fetch",
          data: {
            url: "/api/trpc/client.list?input=%7B%22search%22%3A%22Hansen%22%7D",
          },
        },
      ],
    };
    const out = scrubEventUrls(event);
    expect(JSON.stringify(out)).not.toContain("Hansen");
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out.request?.headers?.host).toBe("timetrack.dk");
    expect(out.request).not.toHaveProperty("query_string");
  });

  it("fjerner Next-Router-State-Tree og relative stier i beskeder", () => {
    const tree = encodeURIComponent(
      JSON.stringify([
        "",
        { children: [["token", TOKEN, "d", null], {}, null, null] },
      ]),
    );
    const event: Event = {
      message: `GET /portal/t/${TOKEN}?q=Hansen`,
      request: {
        url: "https://timetrack.dk/portal",
        headers: { host: "timetrack.dk", "Next-Router-State-Tree": tree },
      },
      exception: {
        values: [{ type: "Error", value: `kald mod /r/${TOKEN}?q=Hansen` }],
      },
      breadcrumbs: [{ message: `navigerer til /portal/t/${TOKEN}` }],
    };
    const out = scrubEventUrls(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(JSON.stringify(out)).not.toContain("Hansen");
    expect(out.request?.headers).toEqual({ host: "timetrack.dk" });
  });

  it("renser klammer, protokol-relative URL'er og parenteser i hele eventet", () => {
    const forms = [
      "Failed [/portal/t/secret123?q=Hansen]",
      "GET //timetrack.dk/portal/t/secret123?q=Hansen",
      "GET /search?q=foo(bar)Hansen",
      "GET ./portal/t/secret123?q=Hansen",
      "GET ../portal/t/secret123?q=Hansen",
      "GET /search?q=foo'secret123Hansen",
      "GET https://[2001:db8::1]:8443/portal/t/secret123?q=Hansen",
    ];
    for (const text of forms) {
      const event: Event = {
        message: text,
        exception: { values: [{ type: "Error", value: text }] },
        breadcrumbs: [
          { message: text, data: { url: text.replace(/^\S+ /, "") } },
          { category: "fetch", data: { url: text } },
        ],
      };
      const serialized = JSON.stringify(scrubEventUrls(event));
      expect(serialized).not.toContain("secret123");
      expect(serialized).not.toContain("Hansen");
    }
  });

  it("renser stien, som Next lægger på en serverfejl", () => {
    // Samme form som Sentry.captureRequestError
    const event: Event = {
      transaction: "GET /r/[token]",
      contexts: {
        nextjs: {
          request_path: `/r/${TOKEN}?q=Hansen`,
          router_kind: "App Router",
          route_type: "render",
        },
        trace: { trace_id: "0af7651916cd43dd8448eb211c80319c", span_id: "a1" },
      },
      extra: { nested: [{ url: `https://timetrack.dk/portal/t/${TOKEN}` }] },
      tags: { from: `/portal/timeseddel/${TOKEN}`, count: 2 },
    };
    const out = scrubEventUrls(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(JSON.stringify(out)).not.toContain("Hansen");
    expect(out.contexts).toEqual({
      nextjs: {
        request_path: "/r/[Filtered]?[Filtered]",
        router_kind: "App Router",
        route_type: "render",
      },
      trace: { trace_id: "0af7651916cd43dd8448eb211c80319c", span_id: "a1" },
    });
    expect(out.tags?.count).toBe(2);
  });

  it("renser sidens adresse i stakken og beholder egne filnavne", () => {
    const page = `https://timetrack.dk/Portal/t/${TOKEN}`;
    const files = [
      "https://timetrack.dk/_next/static/chunks/0a1b2c3d4e5f6a7b8c9d0e1f2a3b.js",
      "/app/.next/server/chunks/ssr/0a1b2c3d4e5f6a7b8c9d0e1f2a3b.js",
      "app:///_next/server/chunks/0a1b2c3d4e5f6a7b8c9d0e1f2a3b.js",
    ];
    const event: Event = {
      exception: {
        values: [
          { type: "Error", stacktrace: { frames: [{ filename: page }] } },
          {
            type: "Error",
            value: "x",
            stacktrace: {
              frames: [
                { filename: page, abs_path: page, lineno: 7 },
                ...files.map((filename) => ({ filename })),
              ],
            },
          },
        ],
      },
    };
    const out = scrubEventUrls(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    const cleaned = "https://timetrack.dk/Portal/t/[Filtered]";
    expect(out.exception?.values?.[1]?.stacktrace?.frames).toEqual([
      { filename: cleaned, abs_path: cleaned, lineno: 7 },
      ...files.map((filename) => ({ filename })),
    ]);
  });

  it("navigation-breadcrumbs mister query og token", () => {
    expect(
      scrubBreadcrumb({
        category: "navigation",
        data: { from: `/r/${TOKEN}`, to: "/dashboard?search=Hansen" },
      }).data,
    ).toEqual({ from: "/r/[Filtered]", to: "/dashboard?[Filtered]" });
  });
});
