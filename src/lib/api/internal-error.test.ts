import { inspect } from "node:util";
import * as Sentry from "@sentry/nextjs";
import { initTRPC, TRPCError } from "@trpc/server";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleTrpcError } from "@/lib/api/http";

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
  captureEvent: vi.fn(),
}));

const ROUTE = "/api/v1/clients";

/** Fejlen som en REST-rute får den: kastet inde i en tRPC-procedure. */
async function thrownByProcedure(error: Error): Promise<unknown> {
  const t = initTRPC.create();
  const router = t.router({
    boom: t.procedure.query(() => {
      throw error;
    }),
  });
  return router
    .createCaller({})
    .boom()
    .catch((e: unknown) => e);
}

const queryError = () =>
  new DrizzleQueryError(
    'select "name" from "clients" where "email" = $1',
    ["someone@example.com"],
    new Error("connection terminated"),
  );

describe("interne fejl i REST-svar", () => {
  beforeEach(() => {
    vi.mocked(Sentry.captureException).mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("giver en fast tekst med fejl-id og rapporterer én gang uden værdier", async () => {
    const response = handleTrpcError(
      await thrownByProcedure(queryError()),
      ROUTE,
    );
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).not.toMatch(/Failed query|params|someone@|select/);
    expect(Sentry.captureException).toHaveBeenCalledOnce();
    const [reported, hint] = vi.mocked(Sentry.captureException).mock.calls[0];
    const id = (hint as { tags: { error_id: string } }).tags.error_id;
    expect(body).toContain(id);
    expect((reported as Error).message).toContain("Failed query");
    expect(
      `${(reported as Error).message}${(reported as Error).stack}`,
    ).not.toContain("someone@");
  });

  it("fjerner værdier, der ligner stak-linjer", async () => {
    const error = new DrizzleQueryError(
      'insert into "clients" ("note") values ($1)',
      ["note\n  at Hansen hemmelig"],
      new Error("connection terminated"),
    );

    handleTrpcError(await thrownByProcedure(error), ROUTE);

    const [reported] = vi.mocked(Sentry.captureException).mock.calls[0];
    const { message, stack } = reported as Error;
    expect(`${message}${stack}`).not.toContain("Hansen");
    expect(stack).toMatch(/\n\s+at /);
  });

  it.each([
    [
      "SyntaxError med et citat fra request-body",
      new SyntaxError(
        `Unexpected token 'H', ..."note": Hansen hemm"... is not valid JSON`,
      ),
    ],
    [
      "databasefejl med en værdi uden for området",
      new DrizzleQueryError(
        'update "time_entries" set "minutes" = $1',
        ["Hansen"],
        Object.assign(
          new Error('value "Hansen" is out of range for type integer'),
          { code: "22003" },
        ),
      ),
    ],
  ])("fjerner værdien fra en %s i rapport og log", async (_name, error) => {
    const response = handleTrpcError(await thrownByProcedure(error), ROUTE);

    expect(await response.text()).not.toContain("Hansen");
    const [reported] = vi.mocked(Sentry.captureException).mock.calls[0];
    const logged = vi.mocked(console.error).mock.calls.flat();
    // inspect viser også besked, stak og årsager, som JSON.stringify udelader.
    expect(inspect([reported, logged], { depth: null })).not.toContain(
      "Hansen",
    );
  });

  it("beholder egen besked med teknisk årsag, men rapporterer årsagen", async () => {
    const message = "Købet kunne ikke bekræftes. Prøv igen.";
    const response = handleTrpcError(
      await thrownByProcedure(
        new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message,
          cause: new TypeError("fetch failed"),
        }),
      ),
      ROUTE,
    );

    expect(await response.text()).toContain(message);
    expect(Sentry.captureException).toHaveBeenCalledOnce();
  });

  it("skjuler en egen besked, der gentager årsagens tekst", async () => {
    const response = handleTrpcError(
      await thrownByProcedure(
        new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Kunne ikke hente: fetch failed",
          cause: new TypeError("fetch failed"),
        }),
      ),
      ROUTE,
    );

    expect(await response.text()).not.toContain("fetch failed");
  });

  it.each([
    [
      "TRPCError med egen besked",
      new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Kunne ikke sende mailen",
      }),
    ],
    ["almindelig fejl skrevet til brugeren", new Error("Skabelon findes ikke")],
  ])("ændrer ikke en %s", async (_name, error) => {
    const response = handleTrpcError(await thrownByProcedure(error), ROUTE);

    expect(await response.text()).toContain(error.message);
  });
});
