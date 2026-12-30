import { describe, expect, it } from "vitest";
import { awaitsCancellationMessage } from "@/lib/billing/cancellation-message";

const HOUR = 3_600_000;
const PAST_DUE = Date.parse("2027-01-24T05:00:00Z");
const at = (hours: number) => new Date(PAST_DUE + hours * HOUR);
/** Opsagt i appen en time efter, at betalingen fejlede. */
const waiting = {
  aluntaSubscriptionId: "sub-1",
  stripeSubscriptionId: null,
  cancelAtPeriodEnd: true,
  canceledAt: at(1),
  pastDueSince: at(0),
};

describe("venter vi på Aluntas besked om en opsigelse?", () => {
  it.each([
    ["lige opsagt", {}, 2, true],
    ["lige under to døgn", {}, 48.9, true],
    ["to døgn: beskeden kommer ikke mere", {}, 49, false],
    // Opsagt 4 døgn inde: ventetiden slutter på dag 6, og der er en kørsel til.
    ["opsagt fire døgn inde", { canceledAt: at(96) }, 97, true],
    [
      "opsagt så sent, at advarslen ikke ville nå frem",
      { canceledAt: at(97) },
      98,
      false,
    ],
    ["opsagt, før betalingen fejlede", { canceledAt: at(-1) }, 2, false],
    ["opsigelsen har ingen dato", { canceledAt: null }, 2, false],
    ["ikke opsagt", { cancelAtPeriodEnd: false }, 2, false],
    ["feltet er tomt", { cancelAtPeriodEnd: null }, 2, false],
    [
      "Stripe",
      { aluntaSubscriptionId: null, stripeSubscriptionId: "s" },
      2,
      false,
    ],
    ["begge udbydere", { stripeSubscriptionId: "s" }, 2, false],
    ["ingen udbyder", { aluntaSubscriptionId: null }, 2, false],
  ])("%s", (_name, over, hours, expected) => {
    expect(
      awaitsCancellationMessage({ ...waiting, ...over }, at(hours).getTime()),
    ).toBe(expected);
  });
});
