import dns, { lookup } from "node:dns";
import dnsPromises from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertNoExternalCalls,
  databaseHosts,
  takeExternalCalls,
} from "./no-external-calls";

/** Reserveret til eksempler (RFC 2606), så den findes heller ikke uden spærring. */
const HOST = "service.invalid";

const failed = (request: http.ClientRequest) =>
  new Promise<string>((resolve) =>
    request.on("error", (err) => resolve(err.message)),
  );

const connected = (options: net.NetConnectOpts) =>
  new Promise<string>((resolve) => {
    const socket = net.connect(options);
    socket.on("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.on("error", (err) => resolve(err.message));
  });

describe("kald ud af maskinen", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [
      "fetch",
      () =>
        fetch(`https://${HOST}/kunde?id=1`).then(
          () => "svar",
          (err: Error) => String((err.cause as Error).message),
        ),
    ],
    ["http", () => failed(http.get(`http://${HOST}/`))],
    ["https", () => failed(https.get(`https://${HOST}/`))],
    [
      "tls",
      () =>
        new Promise<string>((resolve) =>
          tls
            .connect({ host: HOST, port: 465 })
            .on("error", (err) => resolve(err.message)),
        ),
    ],
  ])(
    "%s afvises, og testen fejler, også når koden sluger fejlen",
    async (_name, call) => {
      expect(await call()).toBe(`External call to ${HOST} is blocked in tests`);
      expect(assertNoExternalCalls).toThrow(HOST);
      // Meldt én gang, så den næste test ikke får skylden.
      expect(assertNoExternalCalls).not.toThrow();
    },
  );

  it("en adresse uden navn afvises også", async () => {
    // 192.0.2.0/24 er reserveret til dokumentation (RFC 5737).
    await expect(fetch("http://192.0.2.1/")).rejects.toThrow();
    // Et navn, der kun ligner en adresse på maskinen.
    await expect(fetch("http://127.0.0.1.invalid/")).rejects.toThrow();
    expect(takeExternalCalls()).toEqual(["192.0.2.1", "127.0.0.1.invalid"]);
  });

  it("et navneopslag, ingen har efterlignet, afvises", async () => {
    const error = `External call to ${HOST} is blocked in tests`;
    const viaCallback = (call: typeof dns.lookup) =>
      new Promise((resolve) => call(HOST, (err) => resolve(err?.message)));
    expect(await viaCallback(dns.lookup)).toBe(error);
    expect(await viaCallback(lookup)).toBe(error);
    await expect(dnsPromises.lookup(HOST)).rejects.toThrow(error);
    expect(takeExternalCalls()).toEqual([HOST, HOST, HOST]);
  });

  it.each([
    ["maskinen selv", "127.0.0.1", "ok", []],
    ["en adresse udenfor", "192.0.2.1", "afvist", [HOST]],
  ])(
    "peger testen selv navnet på %s, afgør adressen det",
    async (_name, address, answer, blocked) => {
      const server = http.createServer((_req, res) => res.end("ok"));
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      try {
        const { port } = server.address() as AddressInfo;
        const said = await new Promise((resolve) => {
          http
            .get(
              {
                host: HOST,
                port,
                agent: false,
                lookup: (_host, options, done) =>
                  options.all
                    ? done(null, [{ address, family: 4 }])
                    : done(null, address, 4),
              },
              (res) => {
                res.resume();
                resolve("ok");
              },
            )
            .on("error", () => resolve("afvist"));
        });
        expect(said).toBe(answer);
      } finally {
        server.close();
      }
      expect(takeExternalCalls()).toEqual(blocked);
    },
  );

  it("localhost, der peges ud af maskinen, afvises, også med databasen dér", async () => {
    vi.stubEnv(
      "TEST_DATABASE_URL",
      "postgresql://postgres@localhost:5432/postgres",
    );
    vi.resetModules();
    await import("./no-external-calls");
    const request = http.get({
      host: "localhost",
      agent: false,
      lookup: (_host, options, done) =>
        options.all
          ? done(null, [{ address: "192.0.2.1", family: 4 }])
          : done(null, "192.0.2.1", 4),
    });
    await failed(request);
    expect(takeExternalCalls()).toEqual(["localhost"]);
  });

  it("uses the socket file and ignores the host next to it", async () => {
    const path = join(tmpdir(), "tt-no-such.sock");
    expect(await connected({ path, host: HOST })).not.toContain("blocked");
    expect(takeExternalCalls()).toEqual([]);
  });

  it.each(["0:0:0:0:0:0:0:1", "::ffff:7f00:1", "0:0:0:0:0:ffff:127.0.0.1"])(
    "knows %s as this machine",
    async (host) => {
      // Nothing has to listen there: only the refusal counts.
      expect(await connected({ host, port: 1 })).not.toContain("blocked");
      expect(takeExternalCalls()).toEqual([]);
    },
  );

  it("refuses an outside address written as IPv6", async () => {
    // 192.0.2.1, reserved for documentation (RFC 5737).
    const host = "::ffff:c000:201";
    expect(await connected({ host, port: 1 })).toContain("blocked");
    expect(takeExternalCalls()).toEqual([host]);
  });

  it("allows the host in DATABASE_URL only in the model tests", () => {
    const env = {
      TEST_DATABASE_URL: "postgresql://u@test-db.invalid/test",
      DATABASE_URL: "postgresql://u@dev-db.invalid/dev",
    };
    expect(databaseHosts(env)).toEqual(["test-db.invalid"]);
    expect(databaseHosts({ ...env, TT_DB_TESTS: "1" })).toEqual([
      "test-db.invalid",
      "dev-db.invalid",
    ]);
  });

  it("refuses the database in DATABASE_URL in other tests", async () => {
    vi.stubEnv("TT_DB_TESTS", "");
    vi.stubEnv("DATABASE_URL", "postgresql://u@shell-db.invalid/dev");
    vi.resetModules();
    await import("./no-external-calls");
    await expect(dnsPromises.lookup("shell-db.invalid")).rejects.toThrow(
      "blocked",
    );
    expect(takeExternalCalls()).toEqual(["shell-db.invalid"]);
  });

  it("en server på maskinen kan stadig kaldes", async () => {
    const server = http.createServer((_req, res) => res.end("ok"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as AddressInfo;
      for (const host of ["127.0.0.1", "localhost"]) {
        const res = await fetch(`http://${host}:${port}/`);
        expect(await res.text()).toBe("ok");
      }
    } finally {
      server.close();
    }
    expect(takeExternalCalls()).toEqual([]);
  });
});
