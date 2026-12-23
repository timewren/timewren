import { beforeEach, describe, expect, it, vi } from "vitest";

const received = vi.hoisted(() => ({
  requests: [] as Request[],
  error: null as Error | null,
}));

vi.mock("@/lib/auth", () => ({
  authForHost: () => ({
    handler: async (req: Request) => {
      if (received.error) throw received.error;
      received.requests.push(req);
      return new Response("ok");
    },
  }),
}));

import { POST } from "./route";

const url = "https://app.example.com/api/auth/sign-in/email";
const LIMIT = 64 * 1024;

function post(body: BodyInit | null, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: "POST",
    headers: { host: "app.example.com", ...headers },
    body,
    duplex: "half",
  } as RequestInit);
}

/** A body without Content-Length that counts the chunks read from it. */
function stream(chunkSize: number, count: number) {
  const seen = { chunks: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.chunks === count) return controller.close();
      seen.chunks++;
      controller.enqueue(new Uint8Array(chunkSize).fill(97));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { body, seen };
}

beforeEach(() => {
  received.requests = [];
  received.error = null;
});

describe("POST /api/auth/*", () => {
  it("passes url, method, headers and body on unchanged", async () => {
    const body = JSON.stringify({ name: "Søren Ærø", password: "🔑" });
    const res = await POST(
      post(body, {
        "content-type": "application/json",
        cookie: "a=b",
        origin: "https://app.example.com",
      }),
    );
    expect(res.status).toBe(200);
    const [req] = received.requests;
    expect(req.url).toBe(url);
    expect(req.method).toBe("POST");
    expect(req.headers.get("content-type")).toBe("application/json");
    expect(req.headers.get("cookie")).toBe("a=b");
    expect(req.headers.get("origin")).toBe("https://app.example.com");
    expect(await req.text()).toBe(body);
  });

  it("accepts a body at the limit", async () => {
    expect((await POST(post("a".repeat(LIMIT)))).status).toBe(200);
  });

  it("passes a request without a body on", async () => {
    expect((await POST(post(null))).status).toBe(200);
    expect(received.requests).toHaveLength(1);
  });

  // Next gives an empty POST a stream, not null.
  it("adds no Content-Type to an empty body", async () => {
    expect((await POST(post(stream(1, 0).body))).status).toBe(200);
    const [req] = received.requests;
    expect(req.headers.get("content-type")).toBeNull();
    expect(await req.text()).toBe("");
  });

  it("answers a dropped upload without reporting an error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = new ReadableStream({
      pull(controller) {
        controller.error(new Error("aborted"));
      },
    });
    expect((await POST(post(body))).status).toBe(400);
    expect(received.requests).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("still reports a lost connection in the auth handler", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    received.error = Object.assign(new Error("read"), { code: "ECONNRESET" });
    await expect(POST(post("{}"))).rejects.toThrow("read");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("refuses a declared length over the limit without reading", async () => {
    const { body, seen } = stream(1, 5);
    const res = await POST(post(body, { "content-length": `${LIMIT + 1}` }));
    expect(res.status).toBe(413);
    expect(seen.chunks).toBeLessThanOrEqual(1);
    expect(received.requests).toHaveLength(0);
  });

  it.each([{}, { "content-length": "2" }])(
    "stops reading a larger body at the limit (%o)",
    async (headers) => {
      const { body, seen } = stream(16 * 1024, 1000);
      const res = await POST(post(body, headers as Record<string, string>));
      expect(res.status).toBe(413);
      expect(seen.chunks).toBeLessThan(10);
      expect(seen.cancelled).toBe(true);
      expect(received.requests).toHaveLength(0);
    },
  );
});
