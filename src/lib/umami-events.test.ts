// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { trackLink, trackSignup, trackVisit } from "./umami-events";

vi.mock("./umami-site", () => ({
  marketingSite: (host: string) => (host === "timewren.com" ? "tw" : undefined),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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
it("honours a saved TimeWren refusal for visits and both signup events", () => {
  vi.stubGlobal("location", new URL("https://timewren.com/register"));
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  const send = vi.fn().mockResolvedValue({});
  const track = vi.fn();
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("umami", { track });
  localStorage.setItem(
    "timetrack_cookie_consent",
    JSON.stringify({ analytics: false }),
  );
  try {
    trackVisit();
    trackSignup("signup_started", "email");
    trackSignup("signup_completed", "oauth");
    expect([send.mock.calls, track.mock.calls]).toEqual([[], []]);
  } finally {
    localStorage.removeItem("timetrack_cookie_consent");
  }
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

  // biome-ignore lint/suspicious/noDocumentCookie: set the test cookie
  document.cookie = `tt_attr=${encodeURIComponent(
    JSON.stringify({ source: "comparison", capturedAt: "2026-12-18" }),
  )}; path=/`;
  expect(clickSignup("https://timewren.com/pricing")).toEqual({
    location: "/pricing",
    lp: "/pricing",
    kilde: "comparison",
  });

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
      data: expect.objectContaining({ location: "/pricing", plan: "team" }),
    }),
  ]);
});
