// @vitest-environment happy-dom
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AD_LANDINGS } from "@/lib/marketing/ad-landings";
import { SEGMENTS } from "@/lib/marketing/segments";
import { signupRef } from "@/lib/marketing/signup-refs";
import { trackLink, trackSignup } from "./umami-events";

vi.mock("./umami-site", () => ({
  marketingSite: (host: string) =>
    host === "timewren.com" ? "tw" : host === "timetrack.dk" ? "tt" : undefined,
}));

// Tilmeldingen på timetrack.dk ligger på app-hosten, som ikke kan læse et
// fravalg gemt på marketing-hosten. Klikket på signup-linket bærer derfor en
// fast markør, men kun når statistik er tilladt på siden, man kom fra.

const cookie = { value: "" };
let send: ReturnType<typeof vi.fn>;
let track: ReturnType<typeof vi.fn>;
beforeEach(() => {
  cookie.value = "";
  vi.spyOn(document, "cookie", "get").mockImplementation(() => cookie.value);
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  send = vi.fn().mockResolvedValue({});
  track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("umami", { track });
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  localStorage.clear();
});

function click(page: string, href: string, location?: string) {
  vi.stubGlobal("location", new URL(page));
  const a = document.createElement("a");
  a.href = href;
  if (location) a.dataset.signupLocation = location;
  a.addEventListener("click", (e) => {
    e.preventDefault();
    trackLink(e);
  });
  a.click();
  return a.href;
}
const names = () => track.mock.results.map((r) => r.value.name);
const sent = () => send.mock.calls.map(([, r]) => JSON.parse(r.body).payload);

const PRICING = "https://timetrack.dk/pricing";
const REGISTER = "https://app.timetrack.dk/register?plan=team";

describe("signup fra timetrack.dk til app-hosten", () => {
  it.each(["email", "sms"] as const)(
    "tæller start og gennemførelse med %s, når statistik er tilladt",
    (method) => {
      const target = click(PRICING, REGISTER);
      vi.stubGlobal("location", new URL(target));
      trackSignup("signup_started", method);
      trackSignup("signup_completed", method);
      expect(sent().map((p) => p.name)).toEqual([
        "signup_started",
        "signup_completed",
      ]);
      // Markøren selv sendes aldrig.
      expect(JSON.stringify(sent())).not.toContain("statistik");
    },
  );

  it("et direkte besøg uden markør sender intet", () => {
    vi.stubGlobal("location", new URL(REGISTER));
    trackSignup("signup_started", "email");
    trackSignup("signup_completed", "email");
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [
      "statistik slået fra",
      () => {
        cookie.value = "tt_statistics=off";
      },
    ],
    [
      "et tidligere fravalg",
      () => {
        cookie.value = `tt_consent=${encodeURIComponent(JSON.stringify({ analytics: false, marketing: true }))}`;
      },
    ],
    [
      "Do Not Track",
      () => {
        vi.stubGlobal("navigator", { doNotTrack: "1" });
      },
    ],
    [
      "Global Privacy Control",
      () => {
        vi.stubGlobal("navigator", { globalPrivacyControl: true });
      },
    ],
  ])("%s: ingen markør, og en medbragt markør afvises", (_n, refuse) => {
    refuse();
    expect(click(PRICING, REGISTER)).toBe(REGISTER);
    vi.stubGlobal("location", new URL(`${REGISTER}&statistik=1`));
    trackSignup("signup_started", "email");
    trackSignup("signup_completed", "oauth");
    expect(send).not.toHaveBeenCalled();
  });

  it("andre links og andre hosts får ingen markør", () => {
    for (const [page, href] of [
      [PRICING, "https://app.timetrack.dk/login"],
      [PRICING, "https://example.com/register"],
      ["https://timewren.com/pricing", "https://timewren.com/register"],
      ["https://tid.example.com/", "https://app.tid.example.com/register"],
    ])
      expect(click(page, href)).toBe(href);
  });
});

describe("placering, plan og kilde", () => {
  it("top og bund på en side tælles hver for sig, og egen app-host er ikke udgående", () => {
    const page = "https://timetrack.dk/clockify-alternativ";
    click(page, "https://app.timetrack.dk/register?ref=clockify-alt", "hero");
    click(page, "https://app.timetrack.dk/register?ref=clockify-alt", "bottom");
    expect(
      track.mock.results
        .map((r) => r.value)
        .filter((e) => e.name === "cta_signup_click")
        .map((e) => e.data.location),
    ).toEqual(["hero", "bottom"]);
    expect(names()).not.toContain("Outbound Link");
    click(page, "https://clockify.me/pricing");
    expect(names()).toContain("Outbound Link");
  });

  it.each([
    ["plan=team&ref=clockify-alt", { plan: "team", ref: "clockify-alt" }],
    [
      "ref=segment-virksomheder",
      { plan: "business", ref: "segment-virksomheder" },
    ],
    ["plan=gratis&ref=fri-tekst&email=a@b.dk", {}],
    ["", {}],
  ])("signup_completed med %j bærer kun kendte værdier", (query, extra) => {
    vi.stubGlobal(
      "location",
      new URL(`https://app.timetrack.dk/register?statistik=1&${query}`),
    );
    trackSignup("signup_started", "email");
    trackSignup("signup_completed", "email");
    expect(sent().map((p) => p.data)).toEqual([
      { method: "email" },
      { method: "email", ...extra },
    ]);
  });

  it("kender alle ref-værdier, som marketing-siderne bruger", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [path] : [];
      });
    const used = [
      ...files("src/app/(marketing)"),
      ...files("src/components/marketing"),
    ].flatMap((path) =>
      [
        ...readFileSync(path, "utf8").matchAll(
          /\/register\?(?:[^"'`]*&)?ref=([a-z0-9-]+)(?=["'`&])/g,
        ),
      ].map((m) => m[1]),
    );
    const competitors = readdirSync("src/app/(marketing)")
      .filter((d) => d.endsWith("-alternativ"))
      .map((d) => d.replace(/ernativ$/, ""));
    const all = [
      ...used,
      ...competitors,
      ...AD_LANDINGS.map((l) => `lp-${l.slug}`),
      ...SEGMENTS.map((s) => `segment-${s.slug}`),
    ];
    expect(all.length).toBeGreaterThan(15);
    expect(all.filter((ref) => signupRef(ref) !== ref)).toEqual([]);
    expect(signupRef("fri-tekst")).toBeUndefined();
    expect(signupRef("constructor")).toBeUndefined();
  });
});
