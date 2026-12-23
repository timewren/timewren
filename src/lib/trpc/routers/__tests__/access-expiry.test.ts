import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/telemetry/track", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/email/portal", () => ({ sendPortalInvitationEmail: vi.fn() }));
vi.mock("@/lib/portal/access-token", () => ({
  clearedPortalAccessTokenFields: {},
  portalAccessTokenFields: () => ({}),
  readPortalAccessToken: () => null,
}));
vi.mock("../clientAccess", () => ({
  assertClientAccess: vi.fn(async () => {}),
  getAccessibleClientIds: vi.fn(async () => null),
}));

import { apiKeysRouter } from "../apiKeys";
import { clientPortalAccessRouter } from "../clientPortalAccess";

const NOW = new Date("2026-12-22T12:00:00Z");
const ID = "11111111-1111-4111-8111-111111111111";
const DAY = 24 * 60 * 60 * 1000;

// Procedurens egen inputvalidering og krop, uden login- og planlaget. Værdien
// er det, der blev skrevet til databasen.
async function written(
  procedure: unknown,
  input: unknown,
  existing?: unknown,
): Promise<Record<string, unknown>> {
  const { resolver, inputs } = (
    procedure as {
      _def: {
        inputs: { parse: (value: unknown) => unknown }[];
        resolver: (options: unknown) => Promise<unknown>;
      };
    }
  )._def;
  let row: Record<string, unknown> = {};
  const save = (values: Record<string, unknown>) => {
    row = values;
    const returning = async () => [values];
    return { returning, where: () => ({ returning }) };
  };
  const db = {
    insert: () => ({ values: save }),
    update: () => ({ set: save }),
    delete: () => ({ where: async () => {} }),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
    query: {
      clients: { findFirst: async () => ({ id: ID, name: "K", email: null }) },
      clientPortalAccess: { findFirst: async () => existing },
    },
  };
  await resolver({
    ctx: { db, session: { user: { id: "u1" } }, orgId: "org-1" },
    input: inputs[0].parse(input),
  });
  return row;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("udløb på nye API-nøgler (#1306)", () => {
  const key = { name: "Zapier", scopes: ["*"] };
  const create = apiKeysRouter.create;

  it("udløber efter et år, når intet er valgt", async () => {
    const row = await written(create, key);
    expect(row.expiresAt).toEqual(new Date("2027-12-22T12:00:00Z"));
  });

  it("er kun uden udløb, når null er sendt", async () => {
    const row = await written(create, { ...key, expiresAt: null });
    expect(row.expiresAt).toBeNull();
  });

  it("bruger den valgte dato", async () => {
    const expiresAt = new Date("2027-02-01T00:00:00Z");
    const row = await written(create, { ...key, expiresAt });
    expect(row.expiresAt).toEqual(expiresAt);
  });
});

describe.each([
  ["nyt link", clientPortalAccessRouter.createTokenAccess, undefined],
  ["erstattet link", clientPortalAccessRouter.createTokenAccess, { id: ID }],
  [
    "regenereret link",
    clientPortalAccessRouter.regenerateToken,
    { id: ID, clientId: ID },
  ],
])("udløb på portallinks (#1306): %s", (_name, procedure, existing) => {
  const input = { clientId: ID, accessId: ID };

  it.each([
    ["180 dage som standard", {}, new Date(NOW.getTime() + 180 * DAY)],
    ["valgt antal", { expiresInDays: 7 }, new Date(NOW.getTime() + 7 * DAY)],
    ["uden udløb kun ved null", { expiresInDays: null }, null],
  ])("%s", async (_case, extra, expected) => {
    const row = await written(procedure, { ...input, ...extra }, existing);
    expect(row.tokenExpiresAt).toEqual(expected);
  });
});
