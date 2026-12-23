import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stampClientLiveness: vi.fn(async () => {}),
}));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/timer/client-liveness", () => ({
  stampClientLiveness: mocks.stampClientLiveness,
}));

// Modul-opslaget er ikke det, der testes her
vi.mock("@/lib/trpc/routers/enterprise/middleware", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/trpc/routers/enterprise/middleware")
    >();
  return {
    ...actual,
    resolveModules: async () => actual.makePermissiveModules(),
  };
});

import { extensionRouter } from "@/lib/trpc/routers/extension";
import { timerSyncRouter } from "@/lib/trpc/routers/timerSync";
import { router } from "@/lib/trpc/trpc";

/**
 * Klienter, der holder deres kørende timer i live ved at LÆSE den — extension
 * (hvert minut) og mobilappen (hvert 30. s i forgrunden) — skal stemple
 * `timer_states.client_seen_at` ved læsningen, ellers ville serverens
 * auto-pause (server-auto-pause.ts) pause en timer, klienten stadig kører.
 * Stemplet gælder brugeren (timerrækken), ikke tokenet.
 */
function makeDb() {
  return {
    update: () => ({ set: () => ({ where: async () => [] }) }),
    query: {
      extensionTokens: {
        findFirst: async () => ({
          id: "ext-token-1",
          userId: "ext-user",
          usageCount: 0,
          expiresAt: null,
        }),
      },
      timerStates: { findFirst: async () => undefined },
      members: { findFirst: async () => ({ organizationId: "org-1" }) },
    },
  };
}

const testRouter = router({
  extension: extensionRouter,
  timerSync: timerSyncRouter,
});

const caller = (
  db: ReturnType<typeof makeDb>,
  userId?: string,
  headers: Headers | null = null,
) =>
  testRouter.createCaller({
    session: userId ? { user: { id: userId }, session: {} } : null,
    db,
    headers,
  } as never);

beforeEach(() => mocks.stampClientLiveness.mockClear());

describe("livstegn ved læsning af timeren", () => {
  it("extension.getTimerStateWithVersion stempler brugerens timer", async () => {
    const db = makeDb();
    await caller(db).extension.getTimerStateWithVersion({ token: "tok" });
    expect(mocks.stampClientLiveness).toHaveBeenCalledWith(db, "ext-user");
  });

  it("extension.getTimerState stempler brugerens timer", async () => {
    const db = makeDb();
    await caller(db).extension.getTimerState({ token: "tok" });
    expect(mocks.stampClientLiveness).toHaveBeenCalledWith(db, "ext-user");
  });

  it.each([
    ["mobile/1.0.0+6", "mobile"],
    ["web/abc123", "web"],
  ])(
    "timerSync.getStateWithVersion fra %s stempler brugerens timer som %s",
    async (client, source) => {
      const db = makeDb();
      const headers = new Headers({ "x-timetrack-client": client });
      await caller(db, "app-user", headers).timerSync.getStateWithVersion();
      expect(mocks.stampClientLiveness).toHaveBeenCalledWith(
        db,
        "app-user",
        expect.any(Date),
        source,
      );
    },
  );

  it("et fejlet stempel vælter ikke læsningen", async () => {
    mocks.stampClientLiveness.mockRejectedValueOnce(new Error("db nede"));
    await expect(
      caller(makeDb()).extension.getTimerStateWithVersion({ token: "tok" }),
    ).resolves.toMatchObject({ isRunning: false });
  });
});
