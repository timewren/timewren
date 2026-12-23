import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { verifyRelease } from "./verify.mjs";

const NEW = "0.41.0-abc1234";
const OLD = "0.40.1-2328f7d";

type Answer = { version?: string; status?: number; body?: string };
const healthy = (version: string): Answer => ({ version, status: 200 });
const unhealthy = (version: string): Answer => ({ version, status: 503 });

let server: Server | undefined;
afterEach(async () => {
  await new Promise((done) => (server ? server.close(done) : done(null)));
  server = undefined;
});

/** A fake deployment that answers with `answers` in order; the last repeats. */
async function deployment(answers: Answer[]) {
  const methods: string[] = [];
  let i = 0;
  server = createServer((request, response) => {
    methods.push(request.method ?? "");
    const answer = answers[Math.min(i++, answers.length - 1)];
    response.writeHead(answer.status ?? 200, {
      "content-type": "application/json",
      connection: "close",
    });
    response.end(
      answer.body ??
        JSON.stringify({
          status: answer.status === 200 ? "healthy" : "unhealthy",
          version: answer.version,
        }),
    );
  });
  await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/api/health`, methods };
}

/** Virtual time: a wait moves the clock, so minutes pass in milliseconds. */
function verify(url: string) {
  let time = 0;
  return verifyRelease({
    url,
    expected: NEW,
    timeoutMs: 600_000,
    stableMs: 180_000,
    intervalMs: 10_000,
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
    log: () => {},
  });
}

describe("verifyRelease", () => {
  it("passes when the new version takes over and stays healthy", async () => {
    const { url, methods } = await deployment([
      healthy(OLD),
      healthy(OLD),
      healthy(NEW),
    ]);
    expect(await verify(url)).toMatchObject({ ok: true });
    // 2 samples of the old version, then 180 s at one sample per 10 s.
    expect(methods).toHaveLength(2 + 19);
    expect(new Set(methods)).toEqual(new Set(["GET"]));
  });

  it("fails when the previous version keeps serving", async () => {
    const { url } = await deployment([healthy(OLD)]);
    const result = await verify(url);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain(NEW);
    expect(result.reason).toContain(OLD);
  });

  it("fails when the new version is rolled back inside the watch window", async () => {
    const { url } = await deployment([
      ...Array.from({ length: 10 }, () => healthy(NEW)),
      healthy(OLD),
    ]);
    const result = await verify(url);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/rolled back/i);
  });

  it("fails when the new version answers but is unhealthy", async () => {
    const { url } = await deployment([unhealthy(NEW)]);
    const result = await verify(url);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("503");
  });

  it("fails when health flaps and never stays good for the whole window", async () => {
    const { url } = await deployment(
      Array.from({ length: 100 }, (_, i) =>
        i % 10 === 9 ? unhealthy(NEW) : healthy(NEW),
      ),
    );
    expect((await verify(url)).ok).toBe(false);
  });

  it("starts the window over after one bad answer, then passes", async () => {
    const { url, methods } = await deployment([
      healthy(NEW),
      healthy(OLD),
      healthy(NEW),
    ]);
    expect((await verify(url)).ok).toBe(true);
    expect(methods).toHaveLength(2 + 19);
  });

  it("fails on answers without a version and on unreachable servers", async () => {
    const { url } = await deployment([{ status: 200, body: "<html>" }]);
    expect((await verify(url)).ok).toBe(false);
    expect((await verify("http://127.0.0.1:1/api/health")).ok).toBe(false);
  });
});
