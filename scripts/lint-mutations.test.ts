import { describe, expect, it } from "vitest";
import { compareToBaseline, findSilentMutations } from "./lint-mutations.mjs";

const silent = (source: string) =>
  findSilentMutations("x.tsx", source).map((f) => f.procedure);

describe("lint:mutations", () => {
  it("finder en mutation uden fejlhåndtering", () => {
    expect(
      silent(`const m = trpc.tags.delete.useMutation({ onSuccess() {} });
        m.mutate({ id });`),
    ).toEqual(["tags.delete"]);
  });

  it("godtager onError og try/catch", () => {
    expect(
      silent(`const a = trpc.a.x.useMutation({ onError() {} });
        const b = trpc.b.x.useMutation();
        async function save() { try { await b.mutateAsync(); } catch {} }`),
    ).toEqual([]);
  });

  it("godtager en funktion givet til en side, der selv viser fejlen", () => {
    expect(
      silent(`const m = trpc.i.importCsv.useMutation();
        const handleImport = async () => m.mutateAsync();
        const page = <ImportPage onImport={handleImport} />;`),
    ).toEqual([]);
  });

  it("fejler kun på fund ud over baseline", () => {
    const { regressions } = compareToBaseline(
      { "a.tsx": { "x.y": 1 }, "b.tsx": { "x.y": 2 } },
      { "a.tsx": { "x.y": 1 }, "b.tsx": { "x.y": 1 } },
    );
    expect(regressions).toEqual([{ file: "b.tsx", procedure: "x.y" }]);
  });
});
