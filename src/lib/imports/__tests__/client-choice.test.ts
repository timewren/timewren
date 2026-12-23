import { describe, expect, it } from "vitest";
import { importChoice } from "../client-choice";

const preview = (n: number, remaining: number | null) => ({
  newClients: Array.from({ length: n }, (_, i) => ({
    key: `k${i}`,
    name: `Kunde ${i}`,
  })),
  capacity: { remaining },
});

describe("importChoice", () => {
  it("asks for nothing when every new client fits, or there is no limit", () => {
    for (const p of [preview(2, 2), preview(50, null), preview(0, 0)]) {
      expect(importChoice(p, new Set(), false)).toMatchObject({
        mustChoose: false,
        canImport: true,
        newClients: undefined,
      });
    }
  });

  it("lets the user tick up to the room there is", () => {
    const p = preview(4, 2);
    expect(importChoice(p, new Set(["k1"]), false)).toMatchObject({
      mustChoose: true,
      full: false,
      canImport: true,
      newClients: ["k1"],
    });
    expect(importChoice(p, new Set(["k1", "k3"]), false).full).toBe(true);
    expect(importChoice(p, new Set(["k0", "k1", "k2"]), false).canImport).toBe(
      false,
    );
  });

  it("needs a client, unless the file has something for existing ones", () => {
    const p = preview(3, 0);
    expect(importChoice(p, new Set(), false)).toMatchObject({
      empty: true,
      canImport: false,
    });
    expect(importChoice(p, new Set(), true)).toMatchObject({
      canImport: true,
      newClients: [],
    });
  });

  it("forgets a ticked client that is no longer new", () => {
    expect(
      importChoice(preview(3, 1), new Set(["gone", "k2"]), false).newClients,
    ).toEqual(["k2"]);
  });
});
