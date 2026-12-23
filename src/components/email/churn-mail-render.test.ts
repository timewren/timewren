import { render } from "@react-email/render";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { DripNeedHelpEmail } from "./DripNeedHelpEmail";
import { PaymentReminderEmail } from "./PaymentReminderEmail";

describe("churn-playbookens kundemails (#1297)", () => {
  it("hjælp-mailen har bookingknappen", async () => {
    const html = await render(
      createElement(DripNeedHelpEmail, {
        userName: "Kim",
        hasTimeEntries: true,
        bookingUrl: "https://book.example.com/15",
        dashboardUrl: "https://app.example.com/dashboard",
      }),
    );
    expect(html).toContain('href="https://book.example.com/15"');
    expect(html).toContain("Book 15 minutter");
    expect(html).not.toContain("Du er allerede i gang");
  });

  it("kortmailen beder om nyt kort uden at true med lukning", async () => {
    const html = await render(
      createElement(PaymentReminderEmail, {
        userName: "Kim",
        urgency: "cardUpdate",
        daysOverdue: 20,
        billingPortalUrl:
          "https://app.example.com/dashboard/settings/subscription",
      }),
    );
    expect(html).toContain("Opdatér dit betalingskort");
    expect(html).not.toContain("Adgangen lukkes snart");
  });
});
