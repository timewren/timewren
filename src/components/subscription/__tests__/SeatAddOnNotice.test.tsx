import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import danish from "@/i18n/messages/da/settingsSubscription.json";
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
          stopping: null,
          stoppedLate: false,
          ending: [{ quantity: 5, endsAt: new Date("2027-07-20"), paid }],
          resumable: 0,
          stoppedEmpty: false,
        }}
        isPending={false}
        onStop={vi.fn()}
        onResume={vi.fn()}
        formatDate={() => "20 July 2027"}
      />
    </NextIntlClientProvider>,
  );

/** Pladser, der er stoppet, mens planen løber. */
const running = (stoppedEmpty: boolean) =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      timeZone="Europe/Copenhagen"
      messages={{ settingsSubscription: messages }}
    >
      <SeatAddOnNotice
        planEnds={false}
        status={{
          renewing: 0,
          stopping: null,
          stoppedLate: false,
          ending: [{ quantity: 1, endsAt: new Date("2027-07-20"), paid: 1 }],
          resumable: 0,
          stoppedEmpty,
        }}
        isPending={false}
        onStop={vi.fn()}
        onResume={vi.fn()}
        formatDate={() => "20 July 2027"}
      />
    </NextIntlClientProvider>,
  );

/** Kunden har stoppet pladserne, og det er ikke gjort færdigt endnu. */
const stopping = (
  state: "underway" | "delayed" | null,
  planEnds: boolean,
  late = false,
) =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      timeZone="Europe/Copenhagen"
      messages={{ settingsSubscription: messages }}
    >
      <SeatAddOnNotice
        planEnds={planEnds}
        status={{
          renewing: state === "delayed" ? 2 : 0,
          stopping: state,
          stoppedLate: late,
          ending: [{ quantity: 2, endsAt: new Date("2027-07-20"), paid: 2 }],
          resumable: 2,
          stoppedEmpty: false,
        }}
        isPending={false}
        onStop={vi.fn()}
        onResume={vi.fn()}
        formatDate={() => "20 July 2027"}
      />
    </NextIntlClientProvider>,
  );

describe("opsagte ekstra pladser på abonnementssiden", () => {
  it.each([true, false])(
    "er stoppet i gang, loves intet, og der er intet at trykke på (opsagt plan: %s)",
    (planEnds) => {
      const html = stopping("underway", planEnds);
      expect(html).toContain("We are stopping the seats");
      expect(html).toContain("need to do anything else");
      expect(html).not.toContain("will not renew");
      expect(html).not.toContain("<button");
    },
  );

  it("er det ikke lykkedes, siges det, og at vi selv prøver igen", () => {
    const html = stopping("delayed", false);
    expect(html).toContain("The seats are not stopped yet");
    expect(html).toContain("We try again every day");
    expect(html).not.toContain("notified");
    expect(html).toContain("can still renew");
    expect(html).not.toContain("will not renew");
    expect(html).not.toContain("<button");
    expect(stopping("delayed", true)).toContain("Stop renewal");
    // Den danske tekst lover heller ikke, at vi har fået besked.
    const da = JSON.stringify(danish);
    expect(da).toContain("Vi prøver selv igen hver dag");
    expect(da).not.toContain("Vi har fået besked");
  });

  it("har vi stoppet tomme pladser, opfordres der ikke til et nyt køb", () => {
    expect(running(true)).toContain("Nobody is using your extra seats");
    expect(running(true)).toContain("billing continues by itself");
    expect(running(true)).not.toContain("Buy them again");
    expect(running(false)).toContain("Buy them again");
  });

  it.each(["delayed", null] as const)(
    "er pladserne fornyet, før stoppet lykkedes, siges det (%s)",
    (state) => {
      const line = "The seats renewed before we managed to stop them";
      expect(stopping(state, false, true)).toContain(line);
      expect(stopping(state, false, true)).not.toContain("notified");
      expect(stopping(state, false, false)).not.toContain(line);
    },
  );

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
