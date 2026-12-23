import { describe, expect, it } from "vitest";
import { clientUpdateStatus } from "../status";

const h = (client?: string) =>
  new Headers(client ? { "x-timetrack-client": client } : {});

const minimums = { mobile: "1.0.0+6", extension: "2.6.0" };
const recommended = { mobile: "1.1.0+9" };

describe("clientUpdateStatus", () => {
  it("under minimum: opdatering kræves, med samme besked som afvisningen", () => {
    expect(
      clientUpdateStatus(h("mobile/1.0.0+5"), "timerSync.getStateWithVersion", {
        minimums,
        recommended,
      }),
    ).toEqual({
      status: "update_required",
      kind: "mobile",
      minimum: "1.0.0+6",
      message: "Din TimeTrack-app er for gammel — opdatér for at fortsætte",
    });
  });

  it("over minimum men under den anbefalede: opdatering anbefales", () => {
    expect(
      clientUpdateStatus(h("mobile/1.0.0+7"), "timerSync.getStateWithVersion", {
        minimums,
        recommended,
      }),
    ).toEqual({
      status: "update_recommended",
      kind: "mobile",
      recommended: "1.1.0+9",
    });
  });

  it("nyeste version og klienter uden header har intet at vise", () => {
    expect(
      clientUpdateStatus(h("mobile/1.2.0+12"), "timerSync.getState", {
        minimums,
        recommended,
      }).status,
    ).toBe("ok");
    expect(
      clientUpdateStatus(h(), "timerSync.getState", { minimums, recommended })
        .status,
    ).toBe("unknown");
  });

  it("extension uden header på egne procedurer vurderes som 2.5.1", () => {
    const headers = new Headers({ origin: "chrome-extension://abc" });
    expect(
      clientUpdateStatus(headers, "extension.getTimerStateWithVersion", {
        minimums,
      }).status,
    ).toBe("update_required");
  });
});
