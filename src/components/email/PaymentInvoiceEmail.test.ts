import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { renderEmail } from "@/lib/email/render-email";
import { PaymentInvoiceEmail } from "./PaymentInvoiceEmail";

const PAY_URL = "https://example.com/api/billing/pay-invoice?token=t";

const mail = (urgency: "warning" | "urgent") =>
  renderEmail(
    createElement(PaymentInvoiceEmail, {
      userName: "Anna",
      urgency,
      invoiceNumber: "1042",
      amount: "98,75 kr.",
      payUrl: PAY_URL,
      subscriptionUrl: "https://example.com/dashboard/settings/subscription",
    }),
  );

describe("PaymentInvoiceEmail (#1299)", () => {
  it.each(["warning", "urgent"] as const)(
    "viser faktura, beløb og betalingslink i HTML og tekst (%s)",
    async (urgency) => {
      const { html, text } = await mail(urgency);
      for (const body of [html, text]) {
        expect(body).toContain("1042");
        expect(body).toContain("98,75 kr.");
        expect(body).toContain(PAY_URL);
        expect(body).toContain("Betal fakturaen");
        expect(body).toContain("Dit faste kort bliver ikke skiftet");
        expect(body).toContain("/dashboard/settings/subscription");
      }
    },
  );

  it("er kun en sidste advarsel på sidste trin", async () => {
    expect((await mail("urgent")).text).toContain("Sidste advarsel");
    expect((await mail("warning")).text).not.toContain("Sidste advarsel");
  });
});
