import { createECDH, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import webpush from "web-push";

vi.mock("@/lib/db", () => ({ db: {} }));

/** Counts connections. TLS never completes, so a call that gets here fails too. */
let connections = 0;
const server = net.createServer((socket) => {
  connections++;
  socket.destroy();
});
let port = 0;
let send: typeof import("../push").sendPushNotification;

beforeAll(async () => {
  const vapid = webpush.generateVAPIDKeys();
  vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", vapid.publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", vapid.privateKey);
  vi.stubEnv("VAPID_EMAIL", "mailto:push@example.com");
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  send = (await import("../push")).sendPushNotification;
});

afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
});

const push = (endpoint: string) => {
  const ecdh = createECDH("prime256v1");
  return send({
    title: "Test",
    body: "Test",
    locale: "en",
    subscription: {
      endpoint,
      keys: {
        p256dh: ecdh.generateKeys("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    },
  });
};

describe("push endpoints", () => {
  it.each(["127.0.0.1", "localhost", "2130706433", "[::ffff:127.0.0.1]"])(
    "never connects to %s",
    async (host) => {
      connections = 0;
      await expect(push(`https://${host}:${port}/send`)).rejects.toThrow(
        /Push endpoint blocked/,
      );
      expect(connections).toBe(0);
    },
  );

  // url.parse, which web-push uses, reads these as 127.0.0.1
  it.each([";", "*", "`", "$"])(
    "never connects when a host name hides an address behind %s",
    async (sign) => {
      connections = 0;
      await expect(
        push(`https://127.0.0.1${sign}.example.com:${port}/send`),
      ).rejects.toThrow(/Push endpoint blocked|Invalid URL/);
      expect(connections).toBe(0);
    },
  );

  it("refuses http", async () => {
    await expect(push("http://push.example.com/send")).rejects.toThrow(
      /Push endpoint blocked/,
    );
  });

  it("hands a public address to web-push", async () => {
    const spy = vi
      .spyOn(webpush, "sendNotification")
      .mockResolvedValue({ statusCode: 201, body: "", headers: {} });
    await push("https://push.example.com/send");
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
