import { DrizzleQueryError } from "drizzle-orm/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Every way an error leaves the process: the console, the cron run log and
// error reports. None of them may carry the values of a failed query.

const captureException = vi.fn();
vi.mock("@sentry/nextjs", () => ({
  captureException: (...args: unknown[]) => captureException(...args),
  captureEvent: vi.fn(),
  setTag: vi.fn(),
}));

const saved: Array<Record<string, unknown>> = [];
vi.mock("@/lib/db", () => ({
  db: {
    update: () => ({
      set: (values: Record<string, unknown>) => {
        saved.push(values);
        return { where: async () => [] };
      },
    }),
  },
}));
vi.mock("@/lib/cron/run-guard", () => ({ startCronRun: async () => "run-1" }));

const { withCronLogging } = await import("@/lib/cron/log-cron-run");
const { captureRouteError } = await import("@/lib/utils/sentry");
const { withRedactedText } = await import("@/lib/utils/sentry-filter");
const { publicProcedure, router } = await import("@/lib/trpc/trpc");
const { fetchRequestHandler } = await import("@trpc/server/adapters/fetch");

const EMAIL = "person@example.test";
const SQL = 'select "id" from "users" where "email" = $1';
const pgError = () =>
  Object.assign(new Error("too many connections"), {
    code: "53300",
    detail: `Key (email)=(${EMAIL}) already exists.`,
  });
const direct = () => new DrizzleQueryError(SQL, [EMAIL], pgError());
const nested = () => new Error("Job failed", { cause: direct() });

/** Everything an error carries, through its causes. */
function dump(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { message, stack, cause } = error;
  const code = (error as { code?: string }).code ?? "";
  return [message, stack, code, JSON.stringify(error), dump(cause)].join("\n");
}

beforeEach(() => {
  captureException.mockClear();
  saved.length = 0;
  process.env.CRON_SECRET = "s";
});

describe.each([
  ["direct", direct],
  ["nested as cause", nested],
])("a failed query (%s)", (_name, make) => {
  it("reaches the console, cron log and error report without its values", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    await withCronLogging("job", async () => {
      throw make();
    })(
      new Request("http://localhost", {
        headers: { authorization: "Bearer s" },
      }),
    );
    const logged = consoleError.mock.calls.flat().map(dump).join("\n");
    consoleError.mockRestore();
    const report = dump(captureException.mock.calls[0][0]);

    expect(`${logged}${JSON.stringify(saved)}${report}`).not.toContain(EMAIL);
    expect(report).toContain(SQL);
    expect(report).toContain("53300");
    expect(saved).toHaveLength(1);
  });

  it("is reported without its values from a route", () => {
    captureRouteError(make(), { route: "/x", extra: { note: EMAIL } });
    const [error, context] = captureException.mock.calls[0];
    expect(dump(error)).toContain(SQL);
    expect(dump(error) + JSON.stringify(context)).not.toContain(EMAIL);
  });

  it("is reported and answered without its values from tRPC", async () => {
    const response = await fetchRequestHandler({
      endpoint: "/api/trpc",
      req: new Request("http://localhost/api/trpc/fail"),
      router: router({
        fail: publicProcedure.query(() => {
          throw make();
        }),
      }),
      createContext: () =>
        ({ session: null, db: {}, headers: new Headers() }) as never,
    });
    expect(await response.text()).not.toContain(EMAIL);
    const report = dump(captureException.mock.calls[0][0]);
    expect(report).toContain(SQL);
    expect(report).toContain("53300");
    expect(report).not.toContain(EMAIL);
  });
});

it("cron run metadata is saved without query values", async () => {
  await withCronLogging("job", async () => ({
    itemsFailed: 1,
    metadata: { errors: [`user-1: ${direct().message}`] },
  }))(
    new Request("http://localhost", { headers: { authorization: "Bearer s" } }),
  );
  expect(JSON.stringify(saved)).toContain("users");
  expect(JSON.stringify(saved)).not.toContain(EMAIL);
});

it("cleans the text of an event the SDK captured by itself", () => {
  const event = withRedactedText({
    message: `Mail to ${EMAIL}`,
    exception: { values: [{ type: "Error", value: direct().message }] },
    breadcrumbs: [{ category: "console", message: direct().message }],
  });
  expect(JSON.stringify(event)).not.toContain(EMAIL);
  expect(event.exception?.values?.[0]).toEqual({
    type: "Error",
    value: `Failed query: ${SQL}`,
  });
});
