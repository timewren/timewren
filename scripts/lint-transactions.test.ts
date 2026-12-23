import { describe, expect, it } from "vitest";
import { checkTree, findPoolUse } from "./lint-transactions.mjs";

const handles = (source: string) =>
  findPoolUse(source).map((f: { handle: string }) => f.handle);

describe("lint-transactions", () => {
  it("finds the pool used inside a transaction", () => {
    expect(
      handles("db.transaction(async (tx) => { await lookup(db, id); });"),
    ).toEqual(["db"]);
    expect(
      handles(
        `proc.mutation(async ({ ctx, input }) => ctx.db.transaction(async (tx) => {
          const [a] = await Promise.all([
            tx.query.a.findFirst(),
            load(ctx.db, { orgId: ctx.orgId }).then((c) => c.lookup(1)),
          ]);
        }));`,
      ),
    ).toEqual(["ctx.db"]);
  });

  it("finds a handle with another name, and a pool passed as a parameter", () => {
    expect(
      handles("database.transaction(async (tx) => database.select());"),
    ).toEqual(["database"]);
    expect(
      handles("function f(db) { return db.transaction((tx) => db.select()); }"),
    ).toEqual(["db"]);
  });

  it("covers reserved connections and callbacks inside the callback", () => {
    expect(
      handles(
        "withReservedConnection(async (conn) => { ids.map((id) => db.get(id)); });",
      ),
    ).toEqual(["db"]);
  });

  it("reports the line", () => {
    expect(
      findPoolUse(
        "db.transaction(async (tx) => {\n  await tx.a();\n  db.b();\n});",
      ),
    ).toEqual([{ line: 3, handle: "db" }]);
  });

  it("accepts the transaction's own handle, savepoints and work outside", () => {
    expect(
      handles(
        `await db.select();
         await db.transaction(async (tx) => {
           await tx.transaction(async (sp) => { await sp.a(); await tx.b(); });
           await save({ db: tx });
         });
         await db.transaction(async (db) => { await db.insert(); });
         await db.select();`,
      ),
    ).toEqual([]);
  });

  it("accepts types, and values behind a cast are still checked", () => {
    expect(
      handles("db.transaction((tx) => run(tx as unknown as typeof db));"),
    ).toEqual([]);
    expect(
      handles("db.transaction((tx) => run(db as unknown as Tx));"),
    ).toEqual(["db"]);
  });

  it("needs a reason to accept a deliberate use", () => {
    const at = (comment: string) =>
      handles(`db.transaction((tx) => {\n  ${comment}\n  log(db);\n});`);
    expect(at("// transaction-pool-ok: separate audit write")).toEqual([]);
    expect(
      at(
        "// transaction-pool-ok: separate audit write,\n  // kept on rollback",
      ),
    ).toEqual([]);
    expect(at("// transaction-pool-ok:")).toEqual(["db"]);
    expect(at("// some other comment")).toEqual(["db"]);
  });

  it("finds nothing in the repository, which has transactions to check", () => {
    const { findings, files } = checkTree();
    expect(findings).toEqual([]);
    expect(files).toBeGreaterThan(50);
  });
});
