import { describe, expect, it, vi } from "vitest";

const user = vi.hoisted(() => ({
  aiProvider: "openai",
  aiApiKey: "fixture-not-a-secret",
  aiApiUrl: null,
  aiModel: "gpt-4o-mini",
}));

vi.mock("@/lib/db", () => ({
  db: { query: { users: { findFirst: vi.fn(async () => user) } } },
}));
vi.mock("@/lib/auth/active-org", () => ({ resolvePrimaryOrgId: vi.fn() }));

import { aiModelFor } from "./client";

describe("aiModelFor med en gemt, lukket model", () => {
  it("giver modellen, kaldet går til", async () => {
    expect(await aiModelFor({ userId: "u1", orgId: null })).toBe("gpt-6-luna");
  });
});
