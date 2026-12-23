import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  otherBrand: vi.fn(async () => false),
  profile: vi.fn(async (): Promise<unknown> => ({ id: "u1" })),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: "session=x", host: "app.test" }),
}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.getSession } } }));
vi.mock("@/lib/auth/request-brand", () => ({
  isSessionOnOtherBrand: h.otherBrand,
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/trpc/routers", () => ({
  appRouter: {
    createCaller: () => ({
      user: { getProfile: h.profile },
      organization: {
        getCurrent: async () => ({ id: "o1" }),
        getMyRole: async () => ({ role: "owner" }),
      },
      rolePermissions: {
        getMyPermissions: async () => [],
        getMyRole: async () => ({ role: "owner" }),
      },
      subscription: {
        getDetails: async () => null,
        billingEnabled: async () => ({ enabled: false }),
      },
    }),
  },
}));

import { loadInitialShell } from "./initial-shell";

const SESSION = {
  user: { id: "u1" },
  session: { id: "s1", token: "hemmelig" },
};

describe("loadInitialShell", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("DASHBOARD_SERVER_SHELL", "1");
    h.getSession.mockReset().mockResolvedValue(SESSION);
    h.otherBrand.mockResolvedValue(false);
    h.profile.mockReset().mockResolvedValue({ id: "u1" });
  });

  it("er slået fra uden flaget og slår så ikke sessionen op", async () => {
    vi.stubEnv("DASHBOARD_SERVER_SHELL", "");
    expect(await loadInitialShell()).toBeNull();
    expect(h.getSession).not.toHaveBeenCalled();
  });

  it("henter session og skallens opslag uden at forny sessionen", async () => {
    const shell = await loadInitialShell();
    expect(shell?.session).toMatchObject({
      user: { id: "u1" },
      session: { id: "s1" },
    });
    expect(JSON.stringify(shell)).not.toContain("hemmelig");
    expect(shell?.queries.map(([path]) => path)).toEqual([
      "user.getProfile",
      "organization.getCurrent",
      "organization.getMyRole",
      "rolePermissions.getMyPermissions",
      "rolePermissions.getMyRole",
      "subscription.getDetails",
      // Uden den ville en org uden abonnement se betalingsmuren et øjeblik.
      "subscription.billingEnabled",
    ]);
    expect(h.getSession).toHaveBeenCalledWith(
      expect.objectContaining({ query: { disableRefresh: true } }),
    );
  });

  it("sender intet for en udløbet session eller en konto på et andet brand", async () => {
    h.getSession.mockResolvedValue(null);
    expect(await loadInitialShell()).toBeNull();
    h.getSession.mockResolvedValue(SESSION);
    h.otherBrand.mockResolvedValue(true);
    expect(await loadInitialShell()).toBeNull();
    expect(h.profile).not.toHaveBeenCalled();
  });

  it("sender intet, når blot ét opslag fejler", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.profile.mockRejectedValue(new Error("nede"));
    expect(await loadInitialShell()).toBeNull();
    h.getSession.mockRejectedValue(new Error("nede"));
    expect(await loadInitialShell()).toBeNull();
  });

  it("venter højst et sekund", async () => {
    vi.useFakeTimers();
    h.profile.mockReturnValue(new Promise(() => {}));
    const shell = loadInitialShell();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await shell).toBeNull();
    vi.useRealTimers();
  });
});
