import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Et fjernet medlem, hvis session stadig peger på den gamle
 * `activeOrganizationId`, må ikke få et Electric-shape filtreret på den org
 * (issue fundet af CodeRabbit på PR #848). Ruten skal bruge den samme
 * medlemskabs-verificerede `resolveActiveOrgId` som tRPC, ikke læse
 * `activeOrganizationId` direkte.
 */

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveActiveOrgId: vi.fn(),
  canViewAllOrgTime: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/auth/active-org", () => ({
  resolveActiveOrgId: mocks.resolveActiveOrgId,
}));
vi.mock("@/lib/permissions/server", () => ({
  canViewAllOrgTime: mocks.canViewAllOrgTime,
}));
vi.mock("@/lib/db", () => ({ db: {} }));

const { GET } = await import("../route");

function request() {
  return GET(new NextRequest("http://localhost/api/shapes/time-entries"), {
    params: Promise.resolve({ resource: "time-entries" }),
  });
}

describe("GET /api/shapes/[resource]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ELECTRIC_URL", "https://electric.example.test");
    vi.stubEnv("ELECTRIC_SECRET", "s3cr3t");
    mocks.getSession.mockResolvedValue({
      user: { id: "user-1" },
      activeOrganizationId: "org-old",
    });
  });

  it("afviser med 403 uden at kalde Electric, når brugeren ikke er medlem af sessionens org (fjernet medlem)", async () => {
    mocks.resolveActiveOrgId.mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await request();
    expect(res.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mocks.resolveActiveOrgId).toHaveBeenCalledWith({
      db: {},
      userId: "user-1",
      session: { user: { id: "user-1" }, activeOrganizationId: "org-old" },
    });
  });

  it("bruger det verificerede medlemskabs-fallback som where-filter, ikke sessionens rå activeOrganizationId", async () => {
    mocks.resolveActiveOrgId.mockResolvedValue("org-fallback");
    mocks.canViewAllOrgTime.mockResolvedValue(true);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("{}", { status: 200 }));
    await request();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const upstreamUrl = new URL(String(fetchSpy.mock.calls[0][0]));
    expect(upstreamUrl.searchParams.get("params[1]")).toBe("org-fallback");
  });

  it("giver kun egne tidsposter til et medlem uden indsigt i teamets tid", async () => {
    mocks.resolveActiveOrgId.mockResolvedValue("org-1");
    mocks.canViewAllOrgTime.mockResolvedValue(false);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("{}", { status: 200 }));
    await request();
    const { searchParams } = new URL(String(fetchSpy.mock.calls[0][0]));
    expect(searchParams.get("where")).toBe(
      '"user_id" = $1 AND "organization_id" = $2',
    );
    expect(searchParams.get("params[1]")).toBe("user-1");
    expect(searchParams.get("params[2]")).toBe("org-1");
  });
});
