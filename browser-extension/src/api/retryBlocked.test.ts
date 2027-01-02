import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api-error";
import type { QueuedAction } from "../stores/offlineStore";

const storage = new Map<string, unknown>();
vi.stubGlobal("chrome", {
  storage: {
    local: {
      get: async (keys: string[]) =>
        Object.fromEntries(
          keys.filter((k) => storage.has(k)).map((k) => [k, storage.get(k)]),
        ),
      set: async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) storage.set(k, v);
      },
    },
  },
});

const listOrganizations = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({ apiClient: { listOrganizations } }));

const { moveBlocked, retryBlocked } = await import("./offlineClient");

const X = { id: "org-x", name: "X ApS", role: "member" };
const Y = { id: "org-y", name: "Y ApS", role: "owner" };
const Z = { id: "org-z", name: "Z ApS", role: "member" };

const stored = () => (storage.get("offlineQueue") as QueuedAction[])[0];

/** En standset post, skrevet i X, mens Y er valgt. Fra 2.9.1 uden ejer. */
function blocked(extra: Partial<QueuedAction> = {}): QueuedAction {
  const item: QueuedAction = {
    id: "q1",
    type: "createTimeEntry",
    payload: { description: "Arbejde", organizationId: X.id },
    createdAt: "2027-01-02T08:00:00.000Z",
    retryCount: 0,
    blocked: { reason: "check" },
    ...extra,
  };
  storage.set("offlineQueue", [item]);
  return item;
}

beforeEach(() => {
  storage.clear();
  storage.set("extensionToken", "token-a");
  storage.set("cachedUser", { id: "user-a" });
  storage.set("selectedOrgId", Y.id);
  listOrganizations.mockReset();
});

describe("Prøv igen på en standset post", () => {
  it.each([
    ["listen er tom", () => Promise.resolve([])],
    ["serveren fejler", () => Promise.reject(new ApiError("x", "http", 500))],
    ["der ikke er net", () => Promise.reject(new ApiError("x", "network"))],
    ["svaret ikke er en liste", () => Promise.resolve(null)],
  ])("lader posten stå uændret, når %s", async (_navn, answer) => {
    listOrganizations.mockImplementation(answer);
    const item = blocked();
    expect(await retryBlocked(item)).toBe("orgsUnknown");
    expect(stored()).toEqual(item);
  });

  it("sender til postens egen organisation, når kontoen er med i flere", async () => {
    listOrganizations.mockResolvedValue([Y, X]);
    expect(await retryBlocked(blocked())).toBe("queued");
    expect(stored()).toMatchObject({
      payload: { organizationId: X.id },
      owner: { user: "user-a" },
      blocked: null,
    });
  });

  it.each([
    ["den eneste", [Y], Y],
    ["den valgte af flere", [Z, Y], Y],
  ])(
    "flytter ikke posten, før brugeren har sagt ja til %s",
    async (_navn, orgs, moveTo) => {
      listOrganizations.mockResolvedValue(orgs);
      const item = blocked();
      expect(await retryBlocked(item)).toEqual({ moveTo });
      expect(stored()).toEqual(item);

      await moveBlocked(item, moveTo.id);
      expect(stored()).toMatchObject({
        payload: { description: "Arbejde", organizationId: moveTo.id },
        owner: { user: "user-a" },
        blocked: null,
      });
    },
  );

  it("viser også organisationen for en post, der ikke har nogen", async () => {
    listOrganizations.mockResolvedValue([Y]);
    const item = blocked({ payload: { description: "Arbejde" } });
    expect(await retryBlocked(item)).toEqual({ moveTo: Y });
    expect(stored()).toEqual(item);
  });

  it("sender en post uden organisation fra en konto uden organisationer", async () => {
    listOrganizations.mockResolvedValue([]);
    expect(
      await retryBlocked(blocked({ payload: { description: "Arbejde" } })),
    ).toBe("queued");
    expect(stored().payload).toEqual({ description: "Arbejde" });
  });

  it("bruger ikke listen, hvis kontoen skiftes imens", async () => {
    listOrganizations.mockImplementation(async () => {
      storage.set("extensionToken", "token-b");
      return [X];
    });
    const item = blocked();
    expect(await retryBlocked(item)).toBe("orgsUnknown");
    expect(stored()).toEqual(item);
  });

  it("ændrer ikke en kendt ejer", async () => {
    listOrganizations.mockResolvedValue([X]);
    const owner = { token: "gammelt", user: "user-a" };
    await retryBlocked(blocked({ owner }));
    expect(stored().owner).toEqual(owner);
  });

  it("prøver en afvist post igen uden at spørge om organisation", async () => {
    const item = blocked({ blocked: { reason: "rejected", message: "Låst" } });
    expect(await retryBlocked(item)).toBe("queued");
    expect(listOrganizations).not.toHaveBeenCalled();
    expect(stored().payload).toEqual(item.payload);
  });
});
