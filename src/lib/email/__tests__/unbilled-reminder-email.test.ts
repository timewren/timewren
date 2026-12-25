import { render } from "@react-email/render";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { UnbilledReminderEmail } from "@/components/email/UnbilledReminderEmail";
import { unbilledReminderFigures } from "@/lib/notifications/unbilled-reminder-figures";

const renderEmail = (frequency: "daily" | "weekly" | "monthly") =>
  render(
    createElement(UnbilledReminderEmail, {
      userName: "Mads Holst Jensen",
      figures: unbilledReminderFigures([
        {
          clientId: "1",
          clientName: "Eksempel ApS",
          hours: 12.5,
          hoursWithoutValue: 0,
          value: 10000,
          entryCount: 1,
        },
      ]),
      frequency,
    }),
  );

describe("UnbilledReminderEmail", () => {
  it("hilser uden mellemrum før kommaet", async () => {
    const html = await renderEmail("weekly");
    expect(html).toContain("Hej Mads Holst Jensen,");
    expect(html).not.toContain("Mads Holst Jensen ,");
  });

  it("footer-teksten følger kadencen", async () => {
    expect(await renderEmail("daily")).toContain(
      "Påmindelsen sendes hver hverdag.",
    );
    expect(await renderEmail("weekly")).toContain(
      "Påmindelsen sendes hver fredag.",
    );
    expect(await renderEmail("monthly")).toContain(
      "Påmindelsen sendes sidst på måneden.",
    );
  });
});
