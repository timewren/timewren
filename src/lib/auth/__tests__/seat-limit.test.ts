import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEAT_LIMIT_CODE } from "@/lib/billing/seat-limit";

/**
 * Den rigtige invitations-hook fra auth.ts på en fuld organisation (#1307). Et rent Error bliver en tom 500 i invitationsdialogen, og uden
 * koden viser organisationssiden ingen knap til planerne.
 */

const seats = vi.hoisted(() => ({ members: 3, isFree: true }));

vi.mock("@/lib/db", () => {
  // Hvert select er tomt: ingen eksisterende bruger, medlem eller invitation.
  const rows = () =>
    Object.assign(Promise.resolve([]), {
      from: rows,
      innerJoin: rows,
      where: rows,
      limit: rows,
    });
  const none = { findFirst: async () => undefined };
  return {
    db: {
      select: rows,
      query: { invitations: none, users: none, organizations: none },
    },
  };
});
vi.mock("@/lib/org-seats", () => ({
  resolveOrgSeatPolicy: async () => ({ maxSeats: 3, isFree: seats.isFree }),
  resolveOrgMaxSeats: async () => 3,
  countOrgMembers: async () => seats.members,
}));

vi.mock("@/lib/billing/auto-seats", () => ({
  resumeSeatsInUse: vi.fn(async () => {}),
  syncSeatsToUsage: vi.fn(),
  tryAutoExpandSeats: async () => ({ expanded: false, reason: "test" }),
}));

import { auth } from "@/lib/auth";

type InviteHook = (data: {
  invitation: { organizationId: string; email: string };
  organization: { metadata: null };
}) => Promise<unknown>;

function invite() {
  const plugin = auth.options.plugins.find((p) => p.id === "organization") as
    | {
        options: { organizationHooks: { beforeCreateInvitation: InviteHook } };
      }
    | undefined;
  if (!plugin) throw new Error("organization plugin is missing");
  return plugin.options.organizationHooks.beforeCreateInvitation({
    invitation: { organizationId: "org-1", email: "new@example.com" },
    organization: { metadata: null },
  });
}

beforeEach(() => {
  seats.members = 3;
  seats.isFree = true;
});

describe("invitation to a full organisation (#1307)", () => {
  it("rejects with 403, the code the page matches on, and a message", async () => {
    await expect(invite()).rejects.toMatchObject({
      statusCode: 403,
      body: { code: SEAT_LIMIT_CODE, message: expect.stringContaining("3") },
    });
  });

  it("rejects the same way on a paid plan that cannot add a seat", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    seats.isFree = false;
    await expect(invite()).rejects.toMatchObject({
      statusCode: 403,
      body: {
        code: SEAT_LIMIT_CODE,
        message: expect.stringMatching(/3.+3/),
      },
    });
  });

  it("lets the invitation through while there is room", async () => {
    seats.members = 2;
    await expect(invite()).resolves.toBeUndefined();
  });
});
