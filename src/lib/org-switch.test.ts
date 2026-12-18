import { beforeEach, describe, expect, it, vi } from "vitest";

const setActive = vi.fn();
const clearPrivateCaches = vi.fn(async () => {});
vi.mock("@/lib/auth-client", () => ({
  authClient: { organization: { setActive } },
}));
vi.mock("@/lib/pwa/private-caches", () => ({ clearPrivateCaches }));

const { switchActiveOrganization } = await import("./org-switch");

describe("switchActiveOrganization", () => {
  const replace = vi.fn();
  const reload = vi.fn();
  const removeItem = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("window", { location: { replace, reload } });
    vi.stubGlobal("localStorage", { removeItem });
  });

  it("skifter, rydder stores og går til næste adresse", async () => {
    setActive.mockResolvedValueOnce({ data: { id: "org_a" }, error: null });
    await switchActiveOrganization("org_a", "/dashboard/settings/subscription");
    expect(setActive).toHaveBeenCalledWith({ organizationId: "org_a" });
    expect(removeItem).toHaveBeenCalledWith("timer-storage");
    expect(clearPrivateCaches).toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith("/dashboard/settings/subscription");
  });

  it("manual switch drops the email organization but keeps the rest of the URL", async () => {
    vi.stubGlobal("window", {
      location: {
        replace,
        reload,
        href: "https://timewren.com/dashboard/settings/subscription?org=A&tab=plan#price",
      },
    });
    setActive.mockResolvedValueOnce({ error: null });
    await switchActiveOrganization("B");
    expect(replace).toHaveBeenCalledWith(
      "https://timewren.com/dashboard/settings/subscription?tab=plan#price",
    );
  });

  it("Better Auths returnerede fejl kastes: ingen oprydning, ingen genindlæsning", async () => {
    // better-fetch kaster ikke; fejlen kommer som { error }.
    setActive.mockResolvedValueOnce({
      data: null,
      error: { status: 403, message: "not a member" },
    });
    await expect(
      switchActiveOrganization("org_a", "/dashboard/settings/subscription"),
    ).rejects.toThrow();
    expect(removeItem).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
