// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ID = "AW-123456789";
const CODE = "Abc123Def456Ghi789Jkl012Mno345Pqr678Stu901v";
const SIGNUP = `${ID}/6_jICPC_rrgcEIrd0t5D`;

const account = vi.hoisted(() => vi.fn());
vi.mock("@/lib/google-ads", () => ({ getGoogleAdsId: () => account() }));
const consent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/consent", () => ({
  hasMarketingConsent: () => consent()?.marketing === true,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
}));

const YES = { analytics: false, marketing: true };
const NO = { analytics: false, marketing: false };
let ads: typeof import("./GoogleAds");
let root: Root;
let idle: Array<(() => void) | undefined>;
let scripts: HTMLScriptElement[];

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  idle = [];
  vi.stubGlobal("requestIdleCallback", (run: () => void) => idle.push(run));
  vi.stubGlobal("cancelIdleCallback", (id: number) => {
    idle[id - 1] = undefined;
  });
  // The download itself: a test decides when it finishes.
  scripts = [];
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    scripts.push(...(nodes as HTMLScriptElement[]));
  });
  Reflect.deleteProperty(window, "gtag");
  Reflect.deleteProperty(window, "dataLayer");
  account.mockReturnValue(ID);
  consent.mockReturnValue(null);
  vi.resetModules();
  ads = await import("./GoogleAds");
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const visit = async (path: string, marketing = false) => {
  window.history.replaceState(null, "", path);
  await act(async () => root.render(<ads.GoogleAds marketing={marketing} />));
};
const choose = async (choice: unknown) => {
  consent.mockReturnValue(choice);
  window.dispatchEvent(new Event("cookie-consent-updated"));
};
const runIdle = () => {
  for (const run of idle.splice(0)) run?.();
};
const finishDownload = () => scripts.at(-1)?.onload?.(new Event("load"));
const queue = () =>
  (window.dataLayer ?? []).map((args) => [...(args as unknown[])]);
/** Everything that can make the tag send. A denied default cannot. */
const active = () =>
  queue().filter(
    ([command, , value]) =>
      command !== "consent" ||
      (value as Record<string, string>).ad_storage === "granted",
  );

it.each([
  ["no choice yet", null],
  ["only necessary cookies", NO],
  ["a legacy statistics-only choice", { analytics: true, marketing: false }],
])("loads and queues nothing with %s", async (_name, choice) => {
  consent.mockReturnValue(choice);
  await visit("/register");
  await visit("/pricing", true);
  ads.trackGoogleConversion("signup");
  runIdle();
  expect(scripts).toEqual([]);
  expect(window.gtag).toBeUndefined();
  expect(window.dataLayer).toBeUndefined();
});

it.each([
  `/portal/t/${CODE}`,
  `/r/${CODE}`,
  `/auth/accept-invitation?token=${CODE}`,
  `/register?redirect=%2Fauth%2Faccept-invitation%3Ftoken%3D${CODE}`,
])("loads nothing on %s, also with consent", async (path) => {
  consent.mockReturnValue(YES);
  await visit(path);
  ads.trackGoogleConversion("signup");
  runIdle();
  expect(scripts).toEqual([]);
  expect(window.dataLayer).toBeUndefined();
});

it("starts once the script is ready and never names the page", async () => {
  consent.mockReturnValue(YES);
  await visit(`/register?gclid=${CODE}`);
  expect(scripts).toEqual([]);
  runIdle();
  expect(scripts.map((script) => script.src)).toEqual([
    `https://www.googletagmanager.com/gtag/js?id=${ID}`,
  ]);
  ads.trackGoogleConversion("signup");
  expect(active()).toEqual([]);

  finishDownload();
  const origin = `${window.location.origin}/`;
  expect(active()).toEqual([
    ["consent", "update", expect.objectContaining({ ad_storage: "granted" })],
    ["js", expect.any(Date)],
    ["config", ID, { page_location: origin, page_referrer: origin }],
    ["event", "conversion", expect.objectContaining({ send_to: SIGNUP })],
  ]);
  expect(JSON.stringify(queue())).not.toContain(CODE);
});

it("starts when consent is given on the page", async () => {
  await visit("/pricing", true);
  await choose(YES);
  runIdle();
  finishDownload();
  expect(active().map(([command]) => command)).toContain("config");
});

it("downloads right away for a conversion, and only once", async () => {
  consent.mockReturnValue(YES);
  await visit("/register");
  ads.trackGoogleConversion("signup");
  runIdle();
  expect(scripts).toHaveLength(1);
});

it("does not download when consent is withdrawn before the page is idle", async () => {
  consent.mockReturnValue(YES);
  await visit("/pricing", true);
  await choose(NO);
  runIdle();
  expect(scripts).toEqual([]);
});

it("sends nothing when consent is withdrawn during the download", async () => {
  consent.mockReturnValue(YES);
  await visit("/register");
  runIdle();
  ads.trackGoogleConversion("signup");
  await choose(NO);
  finishDownload();
  expect(active()).toEqual([]);

  // Yes again: the tag starts, but not with what was measured before the no.
  await choose(YES);
  expect(active().map(([command]) => command)).toEqual([
    "consent",
    "js",
    "config",
  ]);
});

it("waits with everything while a personal link is open", async () => {
  consent.mockReturnValue(YES);
  await visit("/register");
  runIdle();
  await visit(`/auth/accept-invitation?token=${CODE}`);
  finishDownload();
  ads.trackGoogleConversion("signup");
  expect(active()).toEqual([]);

  await visit("/dashboard");
  expect(active().at(-1)).toEqual([
    "event",
    "conversion",
    expect.objectContaining({ send_to: SIGNUP }),
  ]);
  expect(JSON.stringify(queue())).not.toContain(CODE);
});

it("stops a running tag when consent is withdrawn", async () => {
  consent.mockReturnValue(YES);
  await visit("/register");
  runIdle();
  finishDownload();
  await choose(NO);
  const before = queue();
  expect(before.at(-1)).toEqual([
    "consent",
    "update",
    {
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    },
  ]);
  ads.trackGoogleConversion("signup");
  expect(queue()).toEqual(before);
});

it("tries again on the next page when the download fails", async () => {
  consent.mockReturnValue(YES);
  await visit("/register");
  runIdle();
  scripts[0]?.onerror?.(new Event("error"));
  await visit("/dashboard");
  runIdle();
  expect(scripts).toHaveLength(2);
});

it("does nothing when self-hosted without an account", async () => {
  account.mockReturnValue(undefined);
  vi.resetModules();
  ads = await import("./GoogleAds");
  consent.mockReturnValue(YES);
  await visit("/register");
  ads.trackGoogleConversion("signup");
  runIdle();
  expect(scripts).toEqual([]);
  expect(window.dataLayer).toBeUndefined();
});
