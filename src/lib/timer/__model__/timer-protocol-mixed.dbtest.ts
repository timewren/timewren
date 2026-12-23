/**
 * Tilfældige sekvenser: ældre extension og mobil sammen med web.
 * Se protocol-model.ts. Delt i to filer, så de kan køre samtidig: hver
 * property tager lige lang tid, og tilsammen er de suitens længste del.
 */

import fc from "fast-check";
import { afterAll, beforeAll, describe, it, vi } from "vitest";

vi.mock("@sentry/nextjs", () => ({
  setUser: vi.fn(),
  setTag: vi.fn(),
  startSpan: vi.fn((_o: unknown, fn: () => unknown) => fn()),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  captureEvent: vi.fn(),
  withScope: vi.fn((_: unknown, fn: (s: unknown) => unknown) => fn({})),
}));
// Velkomstmail ved første post må ikke forsøge at sende noget
vi.mock("@/lib/email/engagement", () => ({
  sendFirstTimeEntryEmail: vi.fn(async () => undefined),
}));

import {
  assertOpts,
  ENABLED,
  loadHarness,
  property,
  SKEWS,
} from "./protocol-model";

describe.skipIf(!ENABLED)("timer-protokollen — modelbaseret (Postgres)", () => {
  beforeAll(async () => {
    await loadHarness();
    vi.useFakeTimers({ toFake: ["Date"] });
    process.env.CRON_SECRET ||= "model-cron-secret";
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it("web + extension 2.6.0 + ældre extension 2.5.x: invarianterne holder", async () => {
    await fc.assert(
      property([
        { id: "web1", kind: "web", skewMs: SKEWS[1] },
        { id: "ext", kind: "ext", skewMs: SKEWS[2] },
        { id: "ext25", kind: "ext", skewMs: SKEWS[3], legacy: true },
      ]),
      assertOpts,
    );
  });

  it("web + extension + mobil (Expo-app): invarianterne holder", async () => {
    await fc.assert(
      property([
        { id: "web1", kind: "web", skewMs: SKEWS[0] },
        { id: "ext", kind: "ext", skewMs: SKEWS[1] },
        { id: "mobil", kind: "mobile", skewMs: SKEWS[2] },
      ]),
      assertOpts,
    );
  });

  it("web + mobil (ny) + ældre mobil (build 5): invarianterne holder", async () => {
    await fc.assert(
      property([
        { id: "web1", kind: "web", skewMs: SKEWS[3] },
        { id: "mobil", kind: "mobile", skewMs: SKEWS[4] },
        { id: "mobil5", kind: "mobile", skewMs: SKEWS[1], legacy: true },
      ]),
      assertOpts,
    );
  });
});
