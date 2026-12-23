import { beforeEach, describe, expect, it, vi } from "vitest";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException }));

import { captureCronErrors, cronErrorText, cronFailure } from "./sentry";

const USER_ID = "Xk9aQ2mVbT7cR4nL1pW8sZ3yH6dF0gJe";
const DRIZZLE_ERROR = new Error(
  `Failed query: select "id" from "tasks" where "tasks"."user_id" = $1\nparams: ${USER_ID}`,
);

describe("cronFailure (TIMETRACK-22/-23)", () => {
  it("holder id'et adskilt fra teksten, og teksten mister query-parametrene", () => {
    const failure = cronFailure(USER_ID, DRIZZLE_ERROR);
    expect(failure).toEqual({
      id: USER_ID,
      error:
        'Failed query: select "id" from "tasks" where "tasks"."user_id" = $1',
    });
    // Kørselsloggen (cron_job_logs.metadata) gemmer objektet som det er:
    // ingen fritekst med id'er eller bundne værdier.
    expect(failure.error).not.toContain(USER_ID);
  });

  it("navngiver trinnet uden at blande id'et ind i teksten", () => {
    expect(
      cronFailure("export-7", new Error("S3 nede"), "Sletning af eksport"),
    ).toEqual({ id: "export-7", error: "Sletning af eksport: S3 nede" });
    expect(cronFailure(undefined, "Failed to record activation")).toEqual({
      error: "Failed to record activation",
    });
  });

  it("konsollen får samme rensede tekst", () => {
    expect(cronErrorText(DRIZZLE_ERROR)).not.toContain(USER_ID);
    expect(cronErrorText({})).toBe("Unknown error");
    expect(cronErrorText("send til kunde@example.com fejlede")).toBe(
      "send til [email] fejlede",
    );
  });

  // De to rensere dækker hver sit: uden scrubErrorText slipper den første
  // værdi igennem, uden redactText de to næste.
  it.each([
    [
      "værdi uden for talområdet",
      'value "99999999999" is out of range for type integer',
      'value "[Filtered]" is out of range for type integer',
    ],
    [
      "params efter et escaped linjeskift",
      "Failed query: select 1\\nparams: 99999999999",
      "Failed query: select 1",
    ],
    [
      "afvist værdi midt i teksten",
      'invalid input syntax for type uuid: "99999999999" (SQLSTATE 22P02)',
      'invalid input syntax for type uuid: "[value]" (SQLSTATE 22P02)',
    ],
  ])("fjerner %s", (_navn, input, expected) => {
    expect(cronErrorText(new Error(input))).toBe(expected);
  });
});

describe("captureCronErrors", () => {
  beforeEach(() => captureException.mockClear());

  it("sender hverken id'er eller query-parametre, og ens fejl samles", () => {
    captureCronErrors(
      [
        cronFailure(USER_ID, DRIZZLE_ERROR),
        cronFailure(
          "other-user",
          new Error(
            `Failed query: select "id" from "tasks" where "tasks"."user_id" = $1\nparams: other-user`,
          ),
        ),
        cronFailure("export-1", new Error("S3 nede"), "Bruger-eksport"),
        cronFailure("export-2", new Error("S3 nede"), "Bruger-eksport"),
      ],
      "/api/cron/daily-digest",
    );

    expect(captureException).toHaveBeenCalledOnce();
    const [error, context] = captureException.mock.calls[0];
    expect(error.message).toBe(
      'Failed query: select "id" from "tasks" where "tasks"."user_id" = $1; Bruger-eksport: S3 nede',
    );
    const sent = JSON.stringify([error.message, context]);
    for (const id of [USER_ID, "other-user", "export-1", "export-2"]) {
      expect(sent).not.toContain(id);
    }
    expect(context.tags).toMatchObject({
      source: "cron",
      route: "/api/cron/daily-digest",
      "cron.failed": "4",
    });
  });

  it("sender intet, når kørslen ikke havde fejl", () => {
    captureCronErrors([], "/api/cron/daily-digest");
    expect(captureException).not.toHaveBeenCalled();
  });
});
