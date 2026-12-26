import { describe, expect, it } from "vitest";
import { decidedKeys, storedSourceKey } from "./decision-key";

const KEY = "browser:github.com:2026-11-27T09:00:00.000Z";
const CAL = "calendar:11111111-1111-4111-8111-111111111111";

describe("storedSourceKey", () => {
  it("skiller aktivitetsnøgler ad pr. organisation", () => {
    expect(storedSourceKey("org-a", KEY)).not.toBe(
      storedSourceKey("org-b", KEY),
    );
  });

  it("ændrer ikke kalendernøgler eller nøgler uden organisation", () => {
    expect(storedSourceKey("org-a", CAL)).toBe(CAL);
    expect(storedSourceKey(null, KEY)).toBe(KEY);
  });

  it("holder sig inden for kolonnens 200 tegn", () => {
    const long = `browser:${"x".repeat(192)}`;
    const stored = storedSourceKey("org-a", long);
    expect(stored.length).toBeLessThanOrEqual(200);
    expect(stored).not.toBe(storedSourceKey("org-a", `${long.slice(0, -1)}y`));
  });
});

describe("decidedKeys", () => {
  const row = (sourceKey: string, organizationId: string | null) => ({
    sourceKey,
    organizationId,
  });

  it("en beslutning i én organisation gælder ikke i en anden", () => {
    const rows = [row(storedSourceKey("org-a", KEY), "org-a")];
    expect(decidedKeys("org-a", [KEY], rows).has(KEY)).toBe(true);
    expect(decidedKeys("org-b", [KEY], rows).has(KEY)).toBe(false);
  });

  it("gamle rækker med rå nøgle gælder i deres egen organisation", () => {
    const rows = [row(KEY, "org-a")];
    expect(decidedKeys("org-a", [KEY], rows).has(KEY)).toBe(true);
    expect(decidedKeys("org-b", [KEY], rows).has(KEY)).toBe(false);
  });

  it("kalenderbeslutninger gælder uanset rækkens organisation, som før", () => {
    expect(decidedKeys("org-b", [CAL], [row(CAL, "org-a")]).has(CAL)).toBe(
      true,
    );
  });
});
