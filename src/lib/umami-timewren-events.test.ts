// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  rememberCampaign,
  trackDocsSearch,
  trackInstallCopy,
  trackLink,
  trackSignup,
} from "./umami-events";

vi.mock("./umami-site", () => ({
  marketingSite: (host: string) =>
    host === "timewren.com" ? "tw" : host === "timetrack.dk" ? "tt" : undefined,
}));

beforeEach(() => {
  sessionStorage.clear();
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.body.innerHTML = "";
});

function tracker() {
  const track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("umami", { track });
  const events = () =>
    track.mock.results.map((r) => r.value as Record<string, unknown>);
  return { events };
}

function clickLink(href: string, data: Record<string, string> = {}) {
  const link = document.createElement("a");
  link.href = href;
  Object.assign(link.dataset, data);
  link.onclick = (event) => {
    event.preventDefault();
    trackLink(event);
  };
  document.body.append(link);
  link.click();
}

it("github_click: every link to the timewren repo, nothing else on github.com", () => {
  vi.stubGlobal("location", new URL("https://timewren.com/self-hosting"));
  const { events } = tracker();
  clickLink("https://github.com/timewren/timewren");
  clickLink("https://github.com/timewren/timewren/blob/main/LICENSE?secret=1");
  clickLink("https://github.com/someone-else/timewren");
  const clicks = events().filter((e) => e.name === "github_click");
  expect(clicks).toHaveLength(2);
  expect(clicks[0]).toMatchObject({ data: { location: "/self-hosting" } });
  expect(JSON.stringify(clicks)).not.toMatch(/secret/);
});

it("cta_signup_click: carries the plan and the placement", () => {
  vi.stubGlobal("location", new URL("https://timewren.com/pricing"));
  const { events } = tracker();
  clickLink("https://timewren.com/register?plan=solo", {
    signupPlan: "solo",
    signupLocation: "pricing_plan",
  });
  expect(events()).toContainEqual(
    expect.objectContaining({
      name: "cta_signup_click",
      data: {
        location: "pricing_plan",
        plan: "solo",
        lp: "/pricing",
        kilde: "direct",
      },
    }),
  );
});

it("reports both the guide placement and the signup source", () => {
  const slug = "track-retainer-hours";
  vi.stubGlobal("location", new URL(`https://timewren.com/guides/${slug}`));
  const { events } = tracker();
  const article = document.createElement("article");
  article.dataset.guideSlug = slug;
  const link = document.createElement("a");
  link.href = "https://timewren.com/register";
  link.dataset.guideCta = "box-signup";
  link.dataset.signupLocation = "guide";
  article.append(link);
  document.body.append(article);
  link.onclick = (event) => {
    event.preventDefault();
    trackLink(event);
  };
  link.click();
  expect(events()).toContainEqual(
    expect.objectContaining({
      name: "guide_cta_click",
      data: { slug, placement: "box-signup" },
    }),
  );
  expect(events()).toContainEqual(
    expect.objectContaining({
      name: "cta_signup_click",
      data: { location: "guide", lp: `/guides/${slug}`, kilde: "direct" },
    }),
  );
});

function copyButton(attrs: Record<string, string>, block = "figure") {
  const wrap = document.createElement(block);
  const pre = document.createElement("pre");
  pre.textContent = attrs.command ?? "";
  const button = document.createElement("button");
  for (const [k, v] of Object.entries(attrs)) {
    if (k !== "command") button.setAttribute(k, v);
  }
  wrap.append(pre, button);
  document.body.append(wrap);
  button.addEventListener("click", trackInstallCopy);
  return button;
}

it("install_copy: our copy button reports its install method and page", () => {
  vi.stubGlobal("location", new URL("https://timewren.com/self-hosting"));
  const { events } = tracker();
  copyButton({ "data-install-copy": "one-liner" }).click();
  expect(events()).toEqual([
    expect.objectContaining({
      name: "install_copy",
      data: { method: "one-liner", location: "/self-hosting" },
    }),
  ]);
});

it("install_copy: docs code blocks count when they hold an install command", () => {
  vi.stubGlobal(
    "location",
    new URL("https://timewren.com/docs/install/docker"),
  );
  const { events } = tracker();
  copyButton({
    "aria-label": "Copy Text",
    command: "docker compose up -d",
  }).click();
  copyButton({ "aria-label": "Copy Text", command: "SELECT 1;" }).click();
  // The LLM prompt box has no install marker and is not a docs code block.
  copyButton({ command: "Read https://timewren.com/docs.md" }).click();
  expect(events()).toEqual([
    expect.objectContaining({
      name: "install_copy",
      data: { method: "docs", location: "/docs/install/docker" },
    }),
  ]);
});

it("docs_search: sends only the result count, never the search text", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("https://timewren.com/docs/install"));
  const { events } = tracker();
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify([{ id: "a" }, { id: "b" }, { id: "c" }])),
  );
  vi.stubGlobal("fetch", fetchMock);
  const stop = trackDocsSearch("/docs-search", 1000);
  await fetch("/docs-search?query=my%20secret%20term&locale=en");
  await fetch("/docs-search?query=my%20secret%20terms&locale=en");
  await fetch("/docs-search?query=&locale=en");
  await fetch("/something-else?query=abc");
  await vi.advanceTimersByTimeAsync(1100);
  stop();
  const searches = events().filter((e) => e.name === "docs_search");
  expect(searches).toEqual([expect.objectContaining({ data: { results: 3 } })]);
  expect(JSON.stringify(events())).not.toMatch(/secret|term/);
  expect(globalThis.fetch).toBe(fetchMock);
});

function lastSignup(send: ReturnType<typeof vi.fn>) {
  return JSON.parse(send.mock.calls.at(-1)?.[1].body).payload;
}

it("signup_completed: placement, plan and utm from the marketing visit", () => {
  vi.stubGlobal(
    "location",
    new URL("https://timewren.com/pricing?utm_source=hn"),
  );
  tracker();
  rememberCampaign("?utm_source=hn&utm_medium=post&utm_campaign=<script>");
  clickLink("https://timewren.com/register?plan=team", {
    signupPlan: "team",
    signupLocation: "pricing_plan",
  });
  vi.stubGlobal("location", new URL("https://timewren.com/register"));
  const send = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", send);
  trackSignup("signup_completed", "email");
  expect(lastSignup(send)).toMatchObject({
    name: "signup_completed",
    url: "/register",
    data: {
      method: "email",
      kilde: "pricing_plan",
      plan: "team",
      utm_source: "hn",
      utm_medium: "post",
    },
  });
  // The unsafe utm_campaign value is dropped, never forwarded.
  expect(JSON.stringify(lastSignup(send))).not.toMatch(/script|utm_campaign/);
});

it.each([
  [{ signupLocation: "guide" }, { kilde: "guide" }],
  [{}, {}],
] as const)(
  "replaces both signup fields on a later click %j",
  (attrs, expected) => {
    vi.stubGlobal("location", new URL("https://timewren.com/pricing"));
    tracker();
    rememberCampaign("?utm_source=hn");
    clickLink("https://timewren.com/register?plan=team", {
      signupPlan: "team",
      signupLocation: "pricing_plan",
    });
    vi.stubGlobal(
      "location",
      new URL("https://timewren.com/guides/track-retainer-hours"),
    );
    clickLink("https://timewren.com/register", attrs);
    vi.stubGlobal("location", new URL("https://timewren.com/register"));
    const send = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", send);
    trackSignup("signup_completed", "email");
    expect(lastSignup(send).data).toEqual({
      method: "email",
      utm_source: "hn",
      ...expected,
    });
  },
);

it("signup_started carries no attribution, and TimeTrack is unchanged", () => {
  sessionStorage.setItem(
    "timewren.signup-source",
    JSON.stringify({ kilde: "hero", utm_source: "hn" }),
  );
  const send = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("location", new URL("https://timewren.com/register"));
  trackSignup("signup_started", "email");
  expect(lastSignup(send).data).toEqual({ method: "email" });
  vi.stubGlobal("location", new URL("https://timetrack.dk/register"));
  trackSignup("signup_completed", "email");
  expect(lastSignup(send).data).toEqual({ method: "email" });
});

it("keeps the localized landing path separate from the signup placement", () => {
  vi.stubGlobal(
    "location",
    new URL("https://timewren.com/de/for/agencies?utm_source=directory"),
  );
  const { events } = tracker();
  clickLink("https://timewren.com/register", { signupLocation: "hero" });
  expect(events()).toContainEqual(
    expect.objectContaining({
      name: "cta_signup_click",
      data: { location: "hero", lp: "/de/for/agencies", kilde: "directory" },
    }),
  );
});

it.each(["email", "oauth"] as const)(
  "attributes %s completion to the landing page separately from placement",
  (method) => {
    vi.stubGlobal(
      "location",
      new URL("https://timewren.com/de/alternatives/hubstaff"),
    );
    tracker();
    clickLink("https://timewren.com/register?kilde=alternatives-hubstaff", {
      signupLocation: "hero",
    });
    const path = method === "oauth" ? "/dashboard?signup=oauth&" : "/register?";
    const send = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", send);
    for (const source of ["alternatives-hubstaff", "alternatives-unknown"]) {
      vi.stubGlobal(
        "location",
        new URL(`https://timewren.com${path}kilde=${source}`),
      );
      trackSignup("signup_completed", method);
      expect(lastSignup(send).data).toEqual({
        method,
        kilde: "hero",
        ...(source === "alternatives-hubstaff" ? { page: source } : {}),
      });
    }
  },
);
