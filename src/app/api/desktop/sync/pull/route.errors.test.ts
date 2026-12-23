import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { GET } from "./route";

const captureException = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({ captureException }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/desktop-auth", () => ({
  authenticateDevice: vi.fn(async () => {
    throw new Error("Failed query: select 1\nparams: hemmelig-token");
  }),
  deviceAuthErrorResponse: () => null,
}));
vi.mock("@/lib/desktop-rate-limit", () => ({
  checkRateLimit: () => true,
  getClientIp: () => "test-ip",
  rateLimitResponse: vi.fn(),
}));

it("rapporterer en serverfejl i pull-synkroniseringen", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});

  const response = await GET(
    new NextRequest("http://t/api/desktop/sync/pull?since=2026-01-01"),
  );

  expect(response.status).toBe(500);
  expect(captureException).toHaveBeenCalledOnce();
  const [error, context] = captureException.mock.calls[0];
  expect(error.message).toBe("Failed query: select 1");
  expect(context.tags.route).toBe("/api/desktop/sync/pull");
});
