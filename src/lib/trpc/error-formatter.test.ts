import * as Sentry from "@sentry/nextjs";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
  captureEvent: vi.fn(),
  setUser: vi.fn(),
  setTag: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: {} }));

const { publicProcedure, router } = await import("./trpc");

const app = router({
  invoices: router({
    boom: publicProcedure.query(() => {
      throw new DrizzleQueryError(
        "select 1 where email = $1",
        ["someone@example.com"],
        new Error("connection terminated"),
      );
    }),
  }),
});

async function call(): Promise<string> {
  const response = await fetchRequestHandler({
    endpoint: "/api/trpc",
    req: new Request("http://localhost/api/trpc/invoices.boom"),
    router: app,
    createContext: () => ({
      session: null,
      db: {} as never,
      headers: null,
    }),
  });
  return response.text();
}

describe("tRPC-fejlsvar", () => {
  beforeEach(() => {
    vi.mocked(Sentry.captureException).mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("indeholder hverken SQL eller værdier, og rapporten har procedurens navn", async () => {
    const body = await call();

    // Stakken sendes kun uden for produktion
    const message = JSON.parse(body).error.json.message as string;
    expect(message).not.toMatch(/Failed query|params|someone@/);
    expect(Sentry.captureException).toHaveBeenCalledOnce();
    const [, hint] = vi.mocked(Sentry.captureException).mock.calls[0];
    const { tags } = hint as { tags: Record<string, string> };
    expect(tags).toMatchObject({ path: "invoices.boom", type: "query" });
    expect(message).toContain(tags.error_id);
  });
});
