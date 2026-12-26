import type dns from "node:dns";
import net, { type AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSafeLookup } from "@/lib/utils/pinned-fetch";
import { ImapClientService } from "./imap-client";

// En "IMAP-server" på loopback, der kun tæller forbindelser og lukker efter
// hilsenen. SSRF-værnet skal afvise, før der overhovedet forbindes.
let server: net.Server;
let port: number;
let hits = 0;

beforeAll(async () => {
  server = net.createServer((socket) => {
    hits++;
    socket.end("* BYE test\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  hits = 0;
});

/** Et "offentligt" navn, hvis DNS-svar nu peger på loopback (rebinding) */
const rebindingLookup = ((
  _hostname: string,
  _options: dns.LookupOptions,
  callback: (err: null, addresses: dns.LookupAddress[]) => void,
) => {
  callback(null, [{ address: "127.0.0.1", family: 4 }]);
}) as unknown as typeof dns.lookup;

const config = (host: string) => ({
  host,
  port,
  user: "u",
  password: "p",
  tls: false,
  mailbox: "INBOX",
});

describe("ImapClientService: SSRF-værn ved forbindelsen (#1304)", () => {
  it("afviser et navn, der ved forbindelsen resolver til en intern adresse", async () => {
    const client = new ImapClientService(config("imap.example"), {
      lookup: createSafeLookup(undefined, rebindingLookup, "IMAP host"),
    });
    await expect(client.testConnection()).rejects.toThrow(/internal address/);
    expect(hits).toBe(0);
  });

  it("standardkonstruktøren værner også: localhost afvises ved opslaget", async () => {
    // Ingen test-lookup: det er standardværnet, sync-workeren bruger
    const client = new ImapClientService(config("localhost"));
    await expect(client.testConnection()).rejects.toMatchObject({
      code: "ESSRFBLOCKED",
      message: expect.stringMatching(/internal address/),
    });
    expect(hits).toBe(0);
  });

  it("afviser en intern IP-literal uden opslag", async () => {
    const client = new ImapClientService(config("127.0.0.1"));
    await expect(client.testConnection()).rejects.toMatchObject({
      code: "ESSRFBLOCKED",
      message: expect.stringMatching(/internal address/),
    });
    expect(hits).toBe(0);
  });

  it("forbinder, når adressen er tilladt (kontrol: serveren nås)", async () => {
    const client = new ImapClientService(config("imap.example"), {
      lookup: createSafeLookup(() => false, rebindingLookup, "IMAP host"),
    });
    // Serveren siger BYE, så forbindelsen fejler, men den blev oprettet
    await expect(client.testConnection()).rejects.toThrow();
    expect(hits).toBe(1);
  });
});
