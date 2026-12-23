import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { handleTrpcError } from "./http";

const captureException = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({ captureException }));
vi.mock("@/lib/db", () => ({ db: {} }));

const ROUTE = "/api/v1/clients";
const failedQuery = () =>
  new Error("Failed query: select 1\nparams: hemmelig-kunde");

beforeEach(() => {
  captureException.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("REST-fejl og fejlsporing", () => {
  it.each([
    ["en ukendt fejl", failedQuery()],
    [
      "en intern tRPC-fejl",
      new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: failedQuery() }),
    ],
  ])("rapporterer %s én gang, uden værdier", (_name, error) => {
    expect(handleTrpcError(error, ROUTE).status).toBe(500);

    expect(captureException).toHaveBeenCalledOnce();
    const [sent, context] = captureException.mock.calls[0];
    expect(sent.message).toBe("Failed query: select 1");
    expect(context.tags.route).toBe(ROUTE);
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).not.toContain(
      "hemmelig-kunde",
    );
  });

  it.each([
    new TRPCError({ code: "NOT_FOUND" }),
    new TRPCError({ code: "FORBIDDEN" }),
    new TRPCError({ code: "BAD_REQUEST", cause: new ZodError([]) }),
  ])("rapporterer ikke klientfejl ($code)", (error) => {
    handleTrpcError(error, ROUTE);
    expect(captureException).not.toHaveBeenCalled();
  });
});
