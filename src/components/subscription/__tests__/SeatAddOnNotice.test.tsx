import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import messages from "@/i18n/messages/en/settingsSubscription.json";
import { SeatAddOnNotice } from "../SeatAddOnNotice";

/** Siden må ikke vise et andet antal end dialogen og retten (#1683). */
const text = (paid: number | null) =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      timeZone="Europe/Copenhagen"
      messages={{ settingsSubscription: messages }}
    >
      <SeatAddOnNotice
        planEnds
        status={{
          renewing: 0,
          ending: [{ quantity: 5, endsAt: new Date("2027-07-20"), paid }],
          resumable: 0,
        }}
        isPending={false}
        onStop={vi.fn()}
        onResume={vi.fn()}
        formatDate={() => "20 July 2027"}
      />
    </NextIntlClientProvider>,
  );

describe("opsagte ekstra pladser på abonnementssiden", () => {
  it("er alle betalt, siges det", () => {
    expect(text(5)).toContain("5 extra seats are paid until 20 July 2027");
    expect(text(5)).not.toContain("If the plan ends first");
  });

  it("er kun nogle betalt, vises begge antal", () => {
    expect(text(4)).toContain("5 extra seats run until 20 July 2027");
    expect(text(4)).toContain("only paid for 4 of them");
  });

  it("er antallet uklart, loves kun brug til planens slutdato", () => {
    expect(text(null)).toContain("5 extra seats run until 20 July 2027");
    expect(text(null)).toContain("only certain until the plan&#x27;s end date");
    expect(text(null)).not.toContain("are paid until");
  });
});
