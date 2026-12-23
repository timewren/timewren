import * as Sentry from "@sentry/nextjs";
import { TRPCError } from "@trpc/server";
import { beforeAll, describe, expect, it } from "vitest";
import { captureUnexpectedError, scrubError } from "./sentry";

// Den rigtige SDK med en falsk transport: det testede er det, der forlader
// processen. Intet sendes.
const envelopes: string[] = [];

beforeAll(() => {
  Sentry.init({
    dsn: "https://public@example.invalid/1",
    defaultIntegrations: false,
    integrations: [Sentry.linkedErrorsIntegration()],
    transport: () => ({
      send: async (envelope: unknown) => {
        envelopes.push(JSON.stringify(envelope));
        return {};
      },
      flush: async () => true,
    }),
  });
});

async function sentBy(run: () => void): Promise<string> {
  envelopes.length = 0;
  run();
  await Sentry.flush(2000);
  return envelopes.join("\n");
}

const QUERY =
  'Failed query: select "id" from "users" where "users"."email" = $1\nparams: jens@hansen.invalid,Hansens VVS';

describe("captureUnexpectedError", () => {
  it("sender en uventet fejl uden query-værdier, mailadresser og citerede værdier", async () => {
    const cause = new Error(
      'invalid input syntax for type uuid: "Hansens VVS"',
    );
    const error = new Error(QUERY, { cause });

    const sent = await sentBy(() =>
      captureUnexpectedError(error, { route: "/api/test", type: "api" }),
    );

    expect(sent).toContain("Failed query: select");
    expect(sent).toContain("invalid input syntax for type uuid");
    expect(sent).toContain("/api/test");
    expect(sent).not.toContain("jens@hansen.invalid");
    expect(sent).not.toContain("Hansens VVS");
  });

  it("fjerner værdien i en out of range-fejl", () => {
    const error = new Error(
      'value "4512345678" is out of range for type integer',
    );

    expect(scrubError(error).message).toBe(
      'value "[Filtered]" is out of range for type integer',
    );
  });

  it("fjerner mailadresser og teksten i en SyntaxError", () => {
    expect(
      scrubError(new Error("Invalid to: jens@hansen.invalid")).message,
    ).toBe("Invalid to: [email]");
    const syntax = new SyntaxError('Unexpected token in "{"name":"Jens"}"');
    expect(scrubError(syntax).stack).not.toContain("Jens");
  });

  it.each([
    new TRPCError({ code: "NOT_FOUND" }),
    new TRPCError({ code: "FORBIDDEN" }),
    new TRPCError({ code: "BAD_REQUEST" }),
    new TRPCError({ code: "TOO_MANY_REQUESTS" }),
  ])("rapporterer ikke forventede fejl ($code)", async (error) => {
    const sent = await sentBy(() =>
      captureUnexpectedError(error, { route: "/api/test" }),
    );
    expect(sent).toBe("");
  });

  it("rapporterer INTERNAL_SERVER_ERROR med årsagen", async () => {
    const error = new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      cause: new Error("databasen svarer ikke"),
    });
    const sent = await sentBy(() =>
      captureUnexpectedError(error, { route: "/api/test" }),
    );
    expect(sent).toContain("databasen svarer ikke");
  });
});
