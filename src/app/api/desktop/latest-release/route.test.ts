import { afterEach, beforeEach, expect, it, vi } from "vitest";

const REPO = "example/desktop";
const DOWNLOADS = `https://github.com/${REPO}/releases/download/v1.2.3`;
const fetchSpy = vi.fn();

function githubRelease(
  win = `${DOWNLOADS}/TimeTrack_1.2.3_x64-setup.exe`,
  mac = `${DOWNLOADS}/TimeTrack_1.2.3.dmg`,
) {
  return {
    tag_name: "v1.2.3",
    body: "Notes",
    assets: [
      { name: "latest.json", browser_download_url: `${DOWNLOADS}/latest.json` },
      { name: "TimeTrack_1.2.3_x64-setup.exe", browser_download_url: win },
      { name: "TimeTrack_1.2.3.dmg", browser_download_url: mac },
    ],
  };
}

/** Ruten med en tom cache. */
async function freshRoute() {
  vi.resetModules();
  return (await import("./route")).GET;
}

beforeEach(() => {
  fetchSpy.mockReset();
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubEnv("NEXT_PUBLIC_DESKTOP_RELEASES_REPO", REPO);
  vi.stubEnv("GITHUB_TOKEN", "secret-token");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("answers with only the version and the two download links", async () => {
  fetchSpy.mockResolvedValue(Response.json(githubRelease()));
  const response = await (await freshRoute())();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    version: "1.2.3",
    winUrl: `${DOWNLOADS}/TimeTrack_1.2.3_x64-setup.exe`,
    macUrl: `${DOWNLOADS}/TimeTrack_1.2.3.dmg`,
  });
  const [url, init] = fetchSpy.mock.calls[0];
  expect(url).toBe(`https://api.github.com/repos/${REPO}/releases/latest`);
  expect(new Headers(init.headers).has("authorization")).toBe(false);
  expect(JSON.stringify(init)).not.toContain("secret-token");
});

it("asks GitHub once an hour, also for requests at the same time", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  fetchSpy.mockImplementation(async () => Response.json(githubRelease()));
  const GET = await freshRoute();
  await Promise.all([GET(), GET()]);
  vi.setSystemTime(Date.now() + 59 * 60_000);
  expect((await GET()).status).toBe(200);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 2 * 60_000);
  await GET();
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it("waits five minutes after an error before it asks again", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  fetchSpy.mockResolvedValueOnce(new Response("limit", { status: 403 }));
  const GET = await freshRoute();
  expect((await GET()).status).toBe(503);
  vi.setSystemTime(Date.now() + 4 * 60_000);
  expect((await GET()).status).toBe(503);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 2 * 60_000);
  fetchSpy.mockResolvedValueOnce(Response.json(githubRelease()));
  expect((await GET()).status).toBe(200);
});

it("keeps the last known version when GitHub fails", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  fetchSpy.mockResolvedValueOnce(Response.json(githubRelease()));
  const GET = await freshRoute();
  const known = await (await GET()).json();

  // To fejl i træk: den kendte version må heller ikke forsvinde ved den næste
  for (const minutes of [61, 6]) {
    vi.setSystemTime(Date.now() + minutes * 60_000);
    fetchSpy.mockResolvedValueOnce(new Response("limit", { status: 403 }));
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(known);
  }
  await GET();
  expect(fetchSpy).toHaveBeenCalledTimes(3);

  vi.setSystemTime(Date.now() + 6 * 60_000);
  const next = { ...githubRelease(), tag_name: "v1.2.4" };
  fetchSpy.mockResolvedValueOnce(Response.json(next));
  expect((await (await GET()).json()).version).toBe("1.2.4");
});

it.each([
  ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
  ["an answer that is not JSON", async () => new Response("<html>")],
  ["an answer without a release", async () => Response.json(null)],
])("answers 503 on %s", async (_name, answer) => {
  fetchSpy.mockImplementation(answer);
  expect((await (await freshRoute())()).status).toBe(503);
});

it("gives up when GitHub does not answer in time", async () => {
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  fetchSpy.mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new Error("timeout")),
        );
      }),
  );
  const answer = (await freshRoute())();
  await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
  timeout.abort();
  expect((await answer).status).toBe(503);
});

it.each([
  "https://example.com/example/desktop/releases/download/v1/a-setup.exe",
  "http://github.com/example/desktop/releases/download/v1/a-setup.exe",
  "https://github.com/other/desktop/releases/download/v1/a-setup.exe",
  "https://github.com/example/desktop/releases/../../../other/a-setup.exe",
  "https://github.com@example.com/example/desktop/releases/a-setup.exe",
  "https://user@github.com/example/desktop/releases/a-setup.exe",
  "not a url",
])("leaves out a link outside the releases: %s", async (win) => {
  fetchSpy.mockResolvedValue(Response.json(githubRelease(win)));
  const response = await (await freshRoute())();
  expect(await response.json()).toEqual({
    version: "1.2.3",
    winUrl: null,
    macUrl: `${DOWNLOADS}/TimeTrack_1.2.3.dmg`,
  });
});

it("does not contact GitHub without a repo", async () => {
  vi.stubEnv("NEXT_PUBLIC_DESKTOP_RELEASES_REPO", "");
  vi.stubEnv("NEXT_PUBLIC_BRAND", "timewren");
  expect((await (await freshRoute())()).status).toBe(503);
  expect(fetchSpy).not.toHaveBeenCalled();
});
