import { describe, expect, it } from "vitest";
import { marketingSite } from "./umami-site";

const ids = { timetrack: "tt", timewren: "tw" };
describe("public Umami script", () => {
  it.each([
    ["timetrack.dk", "tt"],
    ["www.timewren.com", "tw"],
    ["timewren.com", "tw"],
  ])("selects %s", (host, id) => expect(marketingSite(host, ids)).toBe(id));
  it.each([
    "app.timetrack.dk",
    "app.timewren.com",
    "self.example",
    "timetrack.dk.example",
    "localhost",
  ])("never loads on %s", (host) =>
    expect(marketingSite(host, ids)).toBeUndefined(),
  );
  it("does not fall back across brands", () =>
    expect(marketingSite("timewren.com", { timetrack: "tt" })).toBeUndefined());
});
