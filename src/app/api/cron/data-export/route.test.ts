import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  locale: "da",
  failure: "",
  pending: [] as unknown[],
  statuses: [] as string[],
  updateWheres: [] as unknown[],
  findWheres: [] as unknown[],
}));

vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: async () => state.locale,
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, fn: unknown) => fn,
}));
vi.mock("@/lib/db", () => ({
  db: {
    update: () => ({
      set: ({
        status,
        errorMessage,
      }: {
        status: string;
        errorMessage?: string;
      }) => ({
        where: async (cond: unknown) => {
          state.updateWheres.push(cond);
          state.statuses.push(status);
          if (errorMessage) state.failure = errorMessage;
        },
      }),
    }),
    query: {
      members: { findFirst: async () => undefined },
      dataExportRequests: {
        findMany: async (args: { where: unknown }) => {
          state.findWheres.push(args.where);
          return state.pending;
        },
      },
    },
  },
}));
vi.mock("@/lib/export/org-export/job", () => ({
  processOrgExports: async () => ({
    processed: 0,
    succeeded: 0,
    failed: 0,
    errors: [],
  }),
}));
vi.mock("@/lib/email/data-export", () => ({ sendDataExportReady: vi.fn() }));
vi.mock("@/lib/utils/sentry", async (orig) => ({
  ...(await orig<typeof import("@/lib/utils/sentry")>()),
  captureRouteError: vi.fn(),
  captureCronErrors: vi.fn(),
}));

import { GET } from "./route";

const dialect = new PgDialect();
const render = (where: unknown) =>
  dialect.sqlToQuery(where as Parameters<PgDialect["sqlToQuery"]>[0]);

describe("cron /api/cron/data-export: den gamle eksport rører aldrig ZIP-eksporterne", () => {
  beforeEach(() => {
    state.pending = [];
    state.statuses = [];
    state.updateWheres = [];
    state.findWheres = [];
  });

  it("udløb og afventende i den gamle gren udelukker både org_full og user_full", async () => {
    await (GET as unknown as (r: Request) => Promise<unknown>)(
      new Request("http://localhost/api/cron/data-export"),
    );
    expect(state.updateWheres).toHaveLength(1);
    expect(state.findWheres).toHaveLength(1);
    for (const where of [state.updateWheres[0], state.findWheres[0]]) {
      const q = render(where);
      // Præcis "request_type not in (org_full, user_full)": ellers ville en
      // ventende bruger-eksport blive bygget af den gamle, uafgrænsede kode.
      expect(q.sql).toContain('"request_type" not in (');
      expect(q.params).toEqual(
        expect.arrayContaining(["org_full", "user_full"]),
      );
    }
  });
});

it.each([
  ["da", "Du er ikke længere ejer eller administrator af organisationen."],
  ["en", "You are no longer an owner or administrator of the organisation."],
])(
  "stores the revoked access message in the requester's language (%s)",
  async (locale, message) => {
    state.locale = locale;
    state.failure = "";
    state.pending = [{ id: "req", organizationId: "org-A", userId: "me" }];
    state.statuses = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await (GET as unknown as (r: Request) => Promise<unknown>)(
        new Request("http://localhost/api/cron/data-export"),
      );
      expect(state.statuses).toEqual(["expired", "processing", "failed"]);
      expect(state.failure).toBe(message);
    } finally {
      error.mockRestore();
    }
  },
);
