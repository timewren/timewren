/**
 * Forbindelsesfejlene skal nå brugeren på deres sprog, også når AI-SDK'et har
 * pakket dem ind (#1406).
 */
import type dns from "node:dns";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithLocale } from "@/i18n/server-text";
import { createAIClient } from "@/lib/ai/provider";
import { endpointErrorMessage } from "./endpoint-message";
import { createPinnedFetch, createSafeLookup } from "./pinned-fetch";

let server: http.Server;
let port: number;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url?.startsWith("/redirect")) {
      res.writeHead(302, { location: "http://169.254.169.254/" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end("x".repeat(4096));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const loopback = ((
  _hostname: string,
  _options: dns.LookupOptions,
  callback: (err: null, addresses: dns.LookupAddress[]) => void,
) => {
  callback(null, [{ address: "127.0.0.1", family: 4 }]);
}) as unknown as typeof dns.lookup;

async function failure(path: string, blocked: boolean): Promise<unknown> {
  const client = createAIClient(
    {
      provider: "openai-compatible",
      model: "m",
      apiKey: null,
      baseUrl: `http://models.example:${port}${path}`,
      source: "org",
    },
    {
      fetch: createPinnedFetch(
        createSafeLookup(() => blocked, loopback),
        1024,
      ),
    },
  );
  return client
    .complete({ messages: [{ role: "user", content: "hej" }] })
    .then(() => {
      throw new Error("forventede en fejl");
    })
    .catch((error: unknown) => error);
}

describe("endpointErrorMessage", () => {
  it.each([
    ["/v1", true, /intern adresse/, /internal address/],
    ["/redirect", false, /omdirigering/, /redirect/],
    ["/v1", false, /for stort/, /too large/],
  ])(
    "%s (blokeret: %s) oversættes",
    async (path, blocked, da, en) => {
      const error = await failure(path, blocked);
      expect(
        await runWithLocale("da", () => endpointErrorMessage(error)),
      ).toMatch(da);
      expect(
        await runWithLocale("en", () => endpointErrorMessage(error)),
      ).toMatch(en);
    },
    60_000,
  );

  it("andre fejl oversættes ikke", async () => {
    expect(await endpointErrorMessage(new Error("boom"))).toBeNull();
    expect(await endpointErrorMessage(null)).toBeNull();
  });
});
