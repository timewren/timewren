// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { trackLink, trackVisit } from "@/lib/umami-events";
import { publicPath, UNKNOWN_PATH } from "./public-path";

vi.mock("@/lib/umami-site", () => ({ marketingSite: () => "site" }));

// Made up, in the format of our links.
const KEY = ["Zq7-pL2xV_9", "sKd4TbN1mRw", "8YcF3hJ6gAe", "5uXo0QiPzE"].join(
  "",
);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.body.innerHTML = "";
});

const at = (url: string) =>
  vi.stubGlobal("location", new URL(url, "https://timetrack.dk"));

it.each([
  `/portal/t/${KEY}`,
  `/Portal/T/${KEY}`,
  `/PORTAL/t/${KEY}`,
  `/portal/t/${KEY}/`,
  `/portal/t/${KEY}/mere`,
  `/portal/t/${KEY})`,
  `/portal/t/${KEY},`,
  `/portal/${KEY}`,
  `//portal/t/${KEY}`,
  `/portal//t/${KEY}`,
  `/portal%2Ft%2F${KEY}`,
  `/portal/t/%20${KEY}`,
  `/da/portal/t/${KEY}`,
  `/en/r/${KEY}`,
  `/r/${KEY}/print`,
  `/R/${KEY}`,
  `/portal/timeseddel/${KEY}/x`,
  `/auth/accept-invitation/${KEY}`,
  `/invite/${KEY}`,
  `/reset-password/${KEY}`,
  `/${KEY}`,
  "/invite/3f2a9c1e-8b7d-4e6f-a5c4-1d2e3f4a5b6c",
  "/navn@firma.dk",
])("sends a fixed name instead of %s", (path) => {
  vi.stubGlobal("location", {
    ...new URL("https://timetrack.dk"),
    hostname: "timetrack.dk",
    origin: "https://timetrack.dk",
    pathname: path,
    search: `?token=${KEY}`,
  });
  const track = vi.fn((update: (defaults: object) => object) =>
    // What the tracker would have sent by itself.
    update({ url: path, referrer: `https://timetrack.dk${path}` }),
  );
  vi.stubGlobal("umami", { track });
  document.body.innerHTML =
    '<a href="https://app.timetrack.dk/register">Opret</a>' +
    '<a href="https://github.com/timewren/timewren">GitHub</a>';
  expect(publicPath()).toBe(UNKNOWN_PATH);
  trackVisit();
  for (const link of document.querySelectorAll("a")) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      trackLink(event);
    });
    link.click();
  }
  const sent = track.mock.results.map((result) => result.value);
  expect(sent.length).toBeGreaterThan(3);
  expect(sent[0]).toMatchObject({ url: UNKNOWN_PATH });
  expect(JSON.stringify(sent)).not.toContain(KEY.slice(0, 8));
  expect(JSON.stringify(sent)).not.toContain(path);
});

it("sends a fixed name from the 404 page, also when the path is only words", () => {
  at("/portal/t/hansen-byg");
  expect(publicPath()).toBe("/portal/t/hansen-byg");
  document.body.innerHTML = "<main data-not-found></main>";
  expect(publicPath()).toBe(UNKNOWN_PATH);
});

it("uses the fixed name in the landing page and in copy events", async () => {
  vi.resetModules();
  const events = await import("@/lib/umami-events");
  at("/hansen-byg/faktura");
  const track = vi.fn((update: (defaults: object) => object) => update({}));
  vi.stubGlobal("umami", { track });
  document.body.innerHTML =
    "<main data-not-found></main>" +
    '<button data-install-copy="docker">Copy</button>' +
    '<a href="https://app.timetrack.dk/register">Opret</a>';
  events.trackVisit();
  document.querySelector("button")?.addEventListener("click", (event) => {
    events.trackInstallCopy(event);
  });
  document.querySelector("button")?.click();
  const link = document.querySelector("a");
  link?.addEventListener("click", (event) => {
    event.preventDefault();
    events.trackLink(event);
  });
  link?.click();
  const sent = track.mock.results.map((result) => result.value);
  expect(sent).toContainEqual(
    expect.objectContaining({
      name: "install_copy",
      data: { method: "docker", location: UNKNOWN_PATH },
    }),
  );
  expect(sent).toContainEqual(
    expect.objectContaining({
      name: "cta_signup_click",
      data: { location: UNKNOWN_PATH, lp: UNKNOWN_PATH, kilde: "direct" },
    }),
  );
  expect(JSON.stringify(sent) + link?.href).not.toContain("hansen-byg");
});

it("marks the 404 page", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { default: NotFound } = await import(
    "@/components/instance-pages/NotFound"
  );
  document.body.innerHTML = renderToStaticMarkup(createElement(NotFound));
  at("/priser");
  expect(publicPath()).toBe(UNKNOWN_PATH);
});

it("keeps every public page on both sites", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
  vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
  const { default: sitemap } = await import("@/app/sitemap");
  const timewren = await import("@/app/(timewren)/timewren-site/sitemap/route");
  const xml = await (await timewren.GET()).text();
  const paths = [
    ...sitemap().map((entry) => entry.url),
    ...[...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url),
  ].map((url) => new URL(url).pathname);
  expect(paths.length).toBeGreaterThan(300);
  expect(
    paths.filter((path) => {
      at(path);
      return !path.endsWith(".txt") && publicPath() !== path;
    }),
  ).toEqual([]);
});
