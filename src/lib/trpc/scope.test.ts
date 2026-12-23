import { and, eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { prepaidPackages, timeEntries } from "@/lib/db/schema";
import { ownedBy } from "./scope";

const toSql = (filter: Parameters<PgDialect["sqlToQuery"]>[0] | undefined) => {
  if (!filter) throw new Error("no filter");
  const { sql, params } = new PgDialect().sqlToQuery(filter);
  return { sql, params };
};

describe("ownedBy", () => {
  it("filters on the organisation when there is one", () => {
    expect(
      toSql(ownedBy(prepaidPackages, { orgId: "org-1", userId: "user-1" })),
    ).toEqual({
      sql: '"prepaid_packages"."organization_id" = $1',
      params: ["org-1"],
    });
  });

  it.each([null, undefined, ""])(
    "filters on the user when org is %j",
    (org) => {
      expect(
        toSql(ownedBy(timeEntries, { orgId: org, userId: "user-1" })),
      ).toEqual({ sql: '"time_entries"."user_id" = $1', params: ["user-1"] });
    },
  );

  it.each(["org-1", null])(
    "equals the written-out filter (org %j)",
    (orgId) => {
      const userId = "user-1";
      const id = eq(prepaidPackages.id, "p-1");
      expect(
        toSql(and(id, ownedBy(prepaidPackages, { orgId, userId }))),
      ).toEqual(
        toSql(
          and(
            id,
            orgId
              ? eq(prepaidPackages.organizationId, orgId)
              : eq(prepaidPackages.userId, userId),
          ),
        ),
      );
    },
  );
});
