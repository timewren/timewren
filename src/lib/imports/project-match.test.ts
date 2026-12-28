import { describe, expect, it } from "vitest";
import { byName, projectOfRow } from "./project-match";

const a = { id: "1", name: "Website", clientId: "a" };
const b = { id: "2", name: "website", clientId: "b" };
const free = { id: "3", name: "Website", clientId: null };

describe("projectOfRow", () => {
  it("finds every project with the name", () => {
    const named = byName([a, b, { ...a, name: "Web" }]);
    expect(named("WEBSITE")).toEqual([a, b]);
    expect(named("Andet")).toEqual([]);
  });

  it("takes the project of the client in the file", () => {
    expect(projectOfRow([a, b, free], ["a"])).toEqual({ project: a });
    expect(projectOfRow([a, b, free], ["b"])).toEqual({ project: b });
    // Two clients with the same name, where one has the project
    expect(projectOfRow([a], ["x", "a"])).toEqual({ project: a });
  });

  it("takes a project without a client when the client has none", () => {
    expect(projectOfRow([a, free], ["b"])).toEqual({ project: free });
  });

  it("does not take the project of another client", () => {
    expect(projectOfRow([a], ["b"])).toEqual({ problem: "otherClient" });
    expect(projectOfRow([a], [])).toEqual({ problem: "otherClient" });
  });

  it("does not choose between projects", () => {
    expect(projectOfRow([a, b], null)).toEqual({ problem: "several" });
    expect(projectOfRow([a, { ...a, id: "4" }], ["a"])).toEqual({
      problem: "several",
    });
    expect(projectOfRow([b], null)).toEqual({ project: b });
    expect(projectOfRow([], ["a"])).toEqual({});
  });
});
