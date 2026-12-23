import { expect, it, vi } from "vitest";
import { GET } from "./route";

const captureException = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({
  captureException,
  setTag: vi.fn(),
  setUser: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: async () => {
        throw new Error("Failed query: select 1\nparams: hemmelig-token");
      },
    },
  },
}));
vi.mock("@/lib/trpc/routers", () => ({ appRouter: {} }));
vi.mock("@/lib/db", () => ({ db: {} }));

it("rapporterer en fejl før selve tRPC-kaldet", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});

  const response = await GET(new Request("http://t/api/trpc/user.getProfile"));

  expect(response.status).toBe(500);
  expect(captureException).toHaveBeenCalledOnce();
  const [error, context] = captureException.mock.calls[0];
  expect(error.message).toBe("Failed query: select 1");
  expect(context.tags.route).toBe("/api/trpc");
  // Heller ikke serverloggen må få query-værdierne.
  const [, logged] = log.mock.calls[0];
  expect(logged.message).toBe("Failed query: select 1");
});
