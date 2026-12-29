import { beforeEach, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/s3", () => ({
  getPublicUrl: (key: string) => `http://storage.test/bucket/${key}`,
  prefixKey: (key: string) => `prefix/${key}`,
}));
vi.mock("@/lib/storage/objects", () => ({ getObjectStream: storage.get }));
const pinned = vi.hoisted(() => ({
  fetch: vi.fn(),
  options: [] as unknown[],
}));
vi.mock("@/lib/utils/pinned-fetch", () => ({
  createPinnedFetch: (...options: unknown[]) => {
    pinned.options = options;
    return pinned.fetch;
  },
}));

import { loadAvatar } from "./load-avatar";

const GOOGLE = "https://lh3.googleusercontent.com/a/x=s96-c";
const PNG = Buffer.from("\x89PNG\r\n\x1a\n0000", "latin1");
const MB = 1024 * 1024;

const answer = (body: Buffer | string, init?: ResponseInit) =>
  vi.fn(async () => new Response(new Uint8Array(Buffer.from(body)), init));

beforeEach(() => {
  storage.get.mockReset();
  pinned.fetch.mockReset();
});

it("uses the fetch that only reaches public addresses", async () => {
  pinned.fetch.mockResolvedValue(new Response(new Uint8Array(PNG)));
  expect((await loadAvatar(GOOGLE))?.mime).toBe("image/png");
  expect(pinned.fetch).toHaveBeenCalledOnce();
  expect(String(pinned.fetch.mock.calls[0][0])).toBe(GOOGLE);
  // Standardopslaget (kun offentlige adresser) og loftet på 1 MB
  expect(pinned.options.slice(0, 2)).toEqual([undefined, MB]);
});

it.each([
  GOOGLE,
  "https://avatars.githubusercontent.com/u/1?v=4",
  "https://cdn.discordapp.com/avatars/1/a.png",
])("fetches %s without following redirects", async (url) => {
  const fetchAvatar = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(new Uint8Array(PNG)),
  );
  const avatar = await loadAvatar(url, fetchAvatar);
  expect(avatar?.mime).toBe("image/png");
  expect(avatar?.data.equals(PNG)).toBe(true);
  expect(fetchAvatar).toHaveBeenCalledOnce();
  const [input, init] = fetchAvatar.mock.calls[0];
  expect(String(input)).toBe(url);
  expect(init?.redirect).toBe("error");
  expect(init?.signal).toBeInstanceOf(AbortSignal);
});

it.each([
  "http://lh3.googleusercontent.com/a/x",
  "https://lh3.googleusercontent.com:8443/a/x",
  "https://user@lh3.googleusercontent.com/a/x",
  "https://lh3.googleusercontent.com.example.com/a/x",
  "https://evil.lh3.googleusercontent.com/a/x",
  "https://example.com/a.png",
  "https://127.0.0.1/a.png",
  "file:///etc/passwd",
  "not a url",
])("never contacts %s", async (url) => {
  const fetchAvatar = answer(PNG);
  expect(await loadAvatar(url, fetchAvatar)).toBeNull();
  expect(fetchAvatar).not.toHaveBeenCalled();
});

it("refuses a redirect and an error status", async () => {
  const location = "https://example.com/a.png";
  const redirect = answer(PNG, { status: 302, headers: { location } });
  expect(await loadAvatar(GOOGLE, redirect)).toBeNull();
  expect(redirect).toHaveBeenCalledOnce();
  expect(await loadAvatar(GOOGLE, answer(PNG, { status: 403 }))).toBeNull();
});

it("gives up when the provider does not answer in time", async () => {
  const timeout = new AbortController();
  const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  const fetchAvatar = vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("timeout")),
        );
      }),
  );
  const avatar = loadAvatar(GOOGLE, fetchAvatar);
  await vi.waitFor(() => expect(fetchAvatar).toHaveBeenCalled());
  timeout.abort();
  expect(await avatar).toBeNull();
  spy.mockRestore();
});

it("stops reading at 1 MB, also without a length", async () => {
  const exact = Buffer.concat([PNG, Buffer.alloc(MB - PNG.length)]);
  expect((await loadAvatar(GOOGLE, answer(exact)))?.data.length).toBe(MB);

  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1;
      controller.enqueue(sent === 1 ? new Uint8Array(PNG) : new Uint8Array(MB));
      // Så en læser uden loft også stopper
      if (sent === 20) controller.close();
    },
  });
  const fetchEndless = vi.fn(async () => new Response(endless));
  expect(await loadAvatar(GOOGLE, fetchEndless)).toBeNull();
  expect(sent).toBeLessThan(5);
});

it.each([
  ["image/png", PNG],
  ["image/jpeg", Buffer.from("\xff\xd8\xff\xe0", "latin1")],
  ["image/gif", Buffer.from("GIF89a")],
  ["image/webp", Buffer.from("RIFF0000WEBPVP8 ")],
])("reads the type %s from the file", async (mime, body) => {
  const headers = { "content-type": "text/html" };
  const avatar = await loadAvatar(GOOGLE, answer(body, { headers }));
  expect(avatar?.mime).toBe(mime);
});

it.each([
  '<svg xmlns="http://www.w3.org/2000/svg"/>',
  "<html></html>",
  "RIFF0000WAVE",
  "",
])("refuses %j, also when it says it is a png", async (body) => {
  const headers = { "content-type": "image/png" };
  expect(await loadAvatar(GOOGLE, answer(body, { headers }))).toBeNull();
});

it("reads our own uploads from storage", async () => {
  storage.get.mockResolvedValue({
    stream: new Response(new Uint8Array(PNG)).body,
    metadata: {},
  });
  const fetchAvatar = answer(PNG);
  const url = "http://storage.test/bucket/profile/u1/1.webp";
  expect((await loadAvatar(url, fetchAvatar))?.mime).toBe("image/png");
  expect(storage.get).toHaveBeenCalledWith("prefix/profile/u1/1.webp");
  expect(fetchAvatar).not.toHaveBeenCalled();
});

it("reads our own uploads up to 8 MB", async () => {
  const url = "http://storage.test/bucket/profile/u1/1.webp";
  const stored = (size: number) => ({
    stream: new Response(
      new Uint8Array(Buffer.concat([PNG, Buffer.alloc(size - PNG.length)])),
    ).body,
    metadata: {},
  });
  storage.get.mockResolvedValueOnce(stored(8 * MB));
  expect((await loadAvatar(url))?.data.length).toBe(8 * MB);
  storage.get.mockResolvedValueOnce(stored(8 * MB + 1));
  expect(await loadAvatar(url)).toBeNull();
});

it("reads only profile pictures from storage", async () => {
  const fetchAvatar = answer(PNG);
  for (const key of ["org-files/x.png", "profile/../org-files/x.png"]) {
    const url = `http://storage.test/bucket/${key}`;
    expect(await loadAvatar(url, fetchAvatar)).toBeNull();
  }
  expect(storage.get).not.toHaveBeenCalled();
  expect(fetchAvatar).not.toHaveBeenCalled();
});
