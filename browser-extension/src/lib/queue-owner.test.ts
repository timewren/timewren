import { describe, expect, it } from "vitest";
import {
  needsUser,
  needsUserLookup,
  replayGate,
  tokenTag,
} from "./queue-owner";

const account = { token: "t2", user: "user-a", orgIds: ["org-a"] };
const entry = (extra: object) => ({
  type: "createTimeEntry",
  payload: { organizationId: "org-a" },
  ...extra,
});

describe("replayGate", () => {
  it.each([
    ["samme token", { token: "t2", user: null }, "send"],
    ["samme bruger med nyt token", { token: "t1", user: "user-a" }, "send"],
    ["en anden bruger", { token: "t1", user: "user-b" }, "account"],
    ["nyt token og ukendt bruger", { token: "t1", user: null }, "check"],
    ["ingen ejer (2.9.1)", null, "check"],
  ])("%s", (_navn, owner, expected) => {
    expect(replayGate(entry({ owner }), account)).toBe(expected);
  });

  it("sender aldrig til en organisation, kontoen ikke er med i", () => {
    const owner = { token: "t2", user: "user-a" };
    const other = entry({ owner, payload: { organizationId: "org-b" } });
    // Serveren ville selv falde tilbage til den primære organisation
    expect(replayGate(other, account)).toBe("check");
  });

  it("lader et timerstop uden ejer følge sine egne regler", () => {
    expect(replayGate(entry({ group: "g" }), account)).toBe("send");
    expect(
      replayGate(
        entry({ group: "g", owner: { token: "t1", user: "user-b" } }),
        account,
      ),
    ).toBe("account");
  });
});

it("slår kun brugeren op, når tokenet er skiftet", () => {
  const owner = { token: "t1", user: "user-a" };
  expect(needsUserLookup(entry({ owner }), "t1")).toBe(false);
  expect(needsUserLookup(entry({ owner }), "t2")).toBe(true);
});

it("venter på brugeren ved afvisning og tvivl, ikke ved en anden konto", () => {
  expect(needsUser({ blocked: { reason: "rejected", message: "x" } })).toBe(
    true,
  );
  expect(needsUser({ blocked: { reason: "check" } })).toBe(true);
  expect(needsUser({ blocked: { reason: "account", token: "t" } })).toBe(false);
  expect(needsUser({})).toBe(false);
});

it("gemmer aldrig selve tokenet", async () => {
  const tag = await tokenTag("hemmeligt-token");
  expect(tag).toMatch(/^[0-9a-f]{16}$/);
  expect(await tokenTag("et-andet-token")).not.toBe(tag);
});
