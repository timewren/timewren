// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { trackLink, trackSignup, trackVisit } from "./umami-events";

vi.mock("./umami-site", () => ({
  marketingSite: (host: string) =>
    host === "timewren.com" ? "tw" : host === "timetrack.dk" ? "tt" : undefined,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  // biome-ignore lint/suspicious/noDocumentCookie: reset the test cookie
  document.cookie = "tt_attr=; path=/; max-age=0";
});
it.each([
  ["https://apps.apple.com/app/id123", "app_store_click"],
  ["https://play.google.com/store", "google_play_click"],
  ["https://example.com/file.apk?secret", "download_click"],
  ["https://timewren.com/register", "cta_signup_click"],
])("counts %s without forwarding the link", (href, name) => {
  vi.stubGlobal("location", new URL("https://timewren.com/download?private"));
  const track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("umami", { track });
  const a = document.createElement("a");
  a.href = href;
  a.addEventListener("click", (e) => {
    e.preventDefault();
    trackLink(e);
  });
  a.click();
  const payloads = track.mock.results.map((r) => r.value);
  expect(payloads).toContainEqual(
    expect.objectContaining({ name, url: "/download" }),
  );
  expect(JSON.stringify(payloads)).not.toMatch(/secret|private/);
  expect(payloads.map((p) => p.name)).toContain(
    name === "cta_signup_click" ? "CTA Click" : "Outbound Link",
  );
});
it("sends a fixed signup path without loading a script and respects DNT", () => {
  vi.spyOn(document, "cookie", "get").mockReturnValue("tt_statistics=on");
  vi.stubGlobal(
    "location",
    new URL("https://app.timewren.com/dashboard?signup=oauth"),
  );
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  const send = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", send);
  trackSignup("signup_completed", "oauth");
  expect(JSON.parse(send.mock.calls[0][1].body).payload).toEqual({
    website: "tw",
    hostname: "timewren.com",
    url: "/register",
    name: "signup_completed",
    data: { method: "oauth" },
  });
  vi.stubGlobal("navigator", { doNotTrack: "1" });
  trackSignup("signup_started", "email");
  expect(send).toHaveBeenCalledOnce();
});
it("tolerates a blocked script", () => {
  vi.stubGlobal("location", new URL("https://timewren.com/"));
  expect(() => trackVisit("contact_submit")).not.toThrow();
});
it.each(["timetrack.dk", "timewren.com"])(
  "honours a shared legacy refusal on marketing and app hosts for %s",
  (host) => {
    const preference = encodeURIComponent(
      JSON.stringify({
        analytics: false,
        marketing: true,
      }),
    );
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      `tt_consent=${preference}`,
    );
    vi.stubEnv(
      "NEXT_PUBLIC_UMAMI_SCRIPT_URL",
      "https://stats.example/script.js",
    );
    const send = vi.fn().mockResolvedValue({});
    const track = vi.fn();
    vi.stubGlobal("fetch", send);
    vi.stubGlobal("umami", { track });
    vi.stubGlobal("location", new URL(`https://${host}/pricing`));
    trackVisit();
    vi.stubGlobal("location", new URL(`https://app.${host}/register`));
    trackSignup("signup_started", "email");
    trackSignup("signup_completed", "oauth");
    expect(track).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  },
);
it("never treats Google Ads consent as permission for an app signup event", () => {
  vi.stubGlobal("location", new URL("https://app.timetrack.dk/register"));
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  const ads = encodeURIComponent(JSON.stringify({ marketing: true }));
  const cookie = vi.spyOn(document, "cookie", "get");
  cookie.mockReturnValue(`tt_consent=${ads}`);
  const send = vi.fn().mockResolvedValue({});
  vi.stubGlobal("fetch", send);
  trackSignup("signup_started", "email");
  cookie.mockReturnValue(`tt_consent=${ads}; tt_statistics=off`);
  trackSignup("signup_completed", "oauth");
  expect(send).not.toHaveBeenCalled();
  cookie.mockReturnValue(`tt_consent=${ads}; tt_statistics=on`);
  trackSignup("signup_completed", "oauth");
  expect(send).toHaveBeenCalledOnce();
});

it.each([
  ["Do Not Track", () => vi.stubGlobal("navigator", { doNotTrack: "1" })],
  [
    "Global Privacy Control",
    () => vi.stubGlobal("navigator", { globalPrivacyControl: true }),
  ],
  ["umami.disabled", () => localStorage.setItem("umami.disabled", "1")],
])("honours %s for visits and both signup events", (_name, optOut) => {
  vi.stubGlobal("location", new URL("https://timewren.com/register"));
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  const send = vi.fn().mockResolvedValue({});
  const track = vi.fn();
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("umami", { track });
  optOut();
  try {
    trackVisit();
    trackSignup("signup_started", "email");
    trackSignup("signup_completed", "oauth");
    expect([send.mock.calls, track.mock.calls]).toEqual([[], []]);
  } finally {
    localStorage.removeItem("umami.disabled");
  }
});

it("carries no personal data in a signup event", () => {
  vi.spyOn(document, "cookie", "get").mockReturnValue("tt_statistics=on");
  vi.stubGlobal(
    "location",
    new URL(
      "https://app.timetrack.dk/register?email=a%40b.dk&name=Jens&q=fri+tekst&kilde=minutter-til-timer",
    ),
  );
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  const send = vi.fn().mockResolvedValue({});
  vi.stubGlobal("fetch", send);
  trackSignup("signup_completed", "email");
  const request = send.mock.calls[0][1];
  expect(request.credentials).toBe("omit");
  expect(request.referrerPolicy).toBe("no-referrer");
  expect(JSON.parse(request.body).payload).toEqual({
    website: "tt",
    hostname: "timetrack.dk",
    url: "/register",
    name: "signup_completed",
    data: { method: "email", kilde: "minutter-til-timer" },
  });
  expect(request.body).not.toMatch(/a%40b|@|Jens|fri/);
});

it("reports the landing and CTA position once, without campaign identifiers", () => {
  vi.stubGlobal(
    "location",
    new URL("https://timewren.com/lp/tidsregistrering?gclid=private"),
  );
  const track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("umami", { track });
  const a = document.createElement("a");
  a.href =
    "https://app.timewren.com/register?ref=lp-tidsregistrering&gclid=private";
  a.dataset.signupLocation = "hero";
  a.addEventListener("click", (e) => {
    e.preventDefault();
    trackLink(e);
  });
  a.click();
  const events = track.mock.results.map((r) => r.value);
  expect(
    events.filter((e) => e.name === "cta_signup_click").map((e) => e.data),
  ).toEqual([{ location: "hero", lp: "tidsregistrering", kilde: "google" }]);
  expect(JSON.stringify(events)).not.toContain("private");
});

it("names the traffic source in kilde: utm, then click id, then the saved attribution", () => {
  const track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("umami", { track });
  const clickSignup = (page: string) => {
    vi.stubGlobal("location", new URL(page));
    const a = document.createElement("a");
    a.href = "https://app.timewren.com/register";
    a.addEventListener("click", (e) => {
      e.preventDefault();
      trackLink(e);
    });
    a.click();
    return track.mock.results
      .map((r) => r.value)
      .filter((e) => e.name === "cta_signup_click")
      .at(-1)?.data;
  };

  expect(
    clickSignup(
      "https://timewren.com/lp/klippekort?utm_source=newsletter&gclid=private",
    ),
  ).toEqual({
    location: "/lp/klippekort",
    lp: "klippekort",
    kilde: "newsletter",
  });

  // biome-ignore lint/suspicious/noDocumentCookie: simulate an untrusted attribution cookie
  document.cookie = `tt_attr=${encodeURIComponent(
    JSON.stringify({ source: "free text", capturedAt: "2026-12-18" }),
  )}; path=/`;
  expect(clickSignup("https://timewren.com/pricing")?.kilde).toBe("direct");

  // biome-ignore lint/suspicious/noDocumentCookie: set the test cookie
  document.cookie = `tt_attr=${encodeURIComponent(
    JSON.stringify({ source: "comparison", capturedAt: "2026-12-18" }),
  )}; path=/`;
  expect(clickSignup("https://timewren.com/pricing")).toEqual({
    location: "/pricing",
    lp: "/pricing",
    kilde: "comparison",
  });

  expect(
    clickSignup(
      "https://timewren.com/guides/track-retainer-hours?utm_source=sample%40example.invalid",
    )?.kilde,
  ).toBe("comparison");

  // biome-ignore lint/suspicious/noDocumentCookie: reset the test cookie
  document.cookie = "tt_attr=; path=/; max-age=0";
  expect(clickSignup("https://timewren.com/pricing")).toMatchObject({
    kilde: "direct",
  });
  expect(JSON.stringify(track.mock.results)).not.toContain("private");
});

it.each(["email", "sms", "oauth"] as const)(
  "attributes %s completion only to a known calculator",
  (method) => {
    vi.spyOn(document, "cookie", "get").mockReturnValue("tt_statistics=on");
    vi.stubEnv(
      "NEXT_PUBLIC_UMAMI_SCRIPT_URL",
      "https://stats.example/script.js",
    );
    const send = vi.fn().mockResolvedValue({});
    vi.stubGlobal("fetch", send);
    for (const source of ["minutter-til-timer", "secret", "constructor"]) {
      vi.stubGlobal(
        "location",
        new URL(
          `https://app.timewren.com/${method === "oauth" ? "dashboard?signup=oauth&" : "register?"}kilde=${source}&private=secret`,
        ),
      );
      trackSignup("signup_completed", method);
    }
    expect(
      send.mock.calls.map(
        ([, request]) => JSON.parse(request.body).payload.data,
      ),
    ).toEqual([
      { method, kilde: "minutter-til-timer" },
      { method },
      { method },
    ]);
    expect(JSON.stringify(send.mock.calls)).not.toContain("secret");
  },
);

it("counts a calculator click with just the calculator name", () => {
  vi.stubGlobal("location", new URL("https://timewren.com/timepris-beregner"));
  const track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("umami", { track });
  const a = document.createElement("a");
  a.href =
    "https://app.timewren.com/register?kilde=timepris-beregner&private=secret";
  a.addEventListener("click", (e) => {
    e.preventDefault();
    trackLink(e);
  });
  a.click();
  expect(track.mock.results.map((r) => r.value)).not.toContainEqual(
    expect.objectContaining({ name: "calculator_cta_click" }),
  );
  a.setAttribute("data-calculator-result", "");
  a.click();
  expect(track.mock.results.map((r) => r.value)).toContainEqual(
    expect.objectContaining({
      name: "calculator_cta_click",
      data: { tool: "timepris-beregner" },
    }),
  );
});

it("records the selected signup plan once without copying query parameters", () => {
  vi.stubGlobal("location", new URL("https://timewren.com/pricing"));
  const track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("umami", { track });
  const link = document.createElement("a");
  link.href = "/register?plan=team&private=secret";
  link.dataset.signupPlan = "team";
  link.onclick = (event) => {
    event.preventDefault();
    trackLink(event);
  };
  link.click();
  const events = track.mock.results
    .map((r) => r.value)
    .filter((e) => e.name === "cta_signup_click");
  expect(events).toEqual([
    expect.objectContaining({
      data: {
        location: "/pricing",
        plan: "team",
        lp: "/pricing",
        kilde: "direct",
      },
    }),
  ]);
});
