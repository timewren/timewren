import { describe, expect, it } from "vitest";
import {
  CANCELLATION_FEEDBACK_MAX,
  cancellationFieldsFromStripe,
  isCancellationReason,
  normalizeCancellationFeedback,
  OFFERED_CANCELLATION_REASONS,
  summarizeCancellations,
} from "../cancellation";

const now = new Date("2027-01-10T12:00:00Z");

function sub(
  over: Partial<{
    feedback: string | null;
    comment: string | null;
    cancel_at_period_end: boolean;
    cancel_at: number | null;
    canceled_at: number | null;
    status: string;
  }> = {},
) {
  return {
    status: (over.status ?? "active") as "active",
    cancel_at_period_end: over.cancel_at_period_end ?? true,
    cancel_at: over.cancel_at ?? null,
    canceled_at: over.canceled_at ?? null,
    cancellation_details: {
      comment: over.comment === undefined ? null : over.comment,
      feedback: (over.feedback === undefined
        ? "too_expensive"
        : over.feedback) as "too_expensive",
      feedback_option: null,
      reason: "cancellation_requested" as const,
    },
  };
}

describe("årsager", () => {
  it("kun kendte værdier godtages", () => {
    expect(isCancellationReason("too_expensive")).toBe(true);
    expect(isCancellationReason("other")).toBe(true);
    expect(isCancellationReason("cancellation_requested")).toBe(false);
    expect(isCancellationReason("")).toBe(false);
    expect(isCancellationReason(null)).toBe(false);
  });

  it("de tilbudte årsager er en delmængde og slutter med other", () => {
    for (const r of OFFERED_CANCELLATION_REASONS) {
      expect(isCancellationReason(r)).toBe(true);
    }
    expect(OFFERED_CANCELLATION_REASONS.at(-1)).toBe("other");
  });

  it("fritekst trimmes, tom bliver null, lang afkortes", () => {
    expect(normalizeCancellationFeedback("  hej  ")).toBe("hej");
    expect(normalizeCancellationFeedback("   ")).toBeNull();
    expect(normalizeCancellationFeedback(undefined)).toBeNull();
    const long = "x".repeat(CANCELLATION_FEEDBACK_MAX + 50);
    expect(normalizeCancellationFeedback(long)).toHaveLength(
      CANCELLATION_FEEDBACK_MAX,
    );
  });
});

describe("årsag fra Stripe (cancellation_details)", () => {
  it("opsagt ved periodens slutning: årsag, fritekst og tidspunkt", () => {
    expect(
      cancellationFieldsFromStripe(
        sub({ feedback: "missing_features", comment: " Mangler API " }),
        null,
        now,
      ),
    ).toEqual({
      cancellationReason: "missing_features",
      cancellationFeedback: "Mangler API",
      cancellationReasonAt: now,
    });
  });

  it("cancel_at og canceled tæller også som opsagt", () => {
    expect(
      cancellationFieldsFromStripe(
        sub({ cancel_at_period_end: false, cancel_at: 1_801_000_000 }),
        null,
        now,
      ).cancellationReason,
    ).toBe("too_expensive");
    expect(
      cancellationFieldsFromStripe(
        sub({ cancel_at_period_end: false, status: "canceled" }),
        null,
        now,
      ).cancellationReason,
    ).toBe("too_expensive");
  });

  it("ikke opsagt og intet gemt: rører ikke kolonnerne", () => {
    expect(
      cancellationFieldsFromStripe(
        sub({ cancel_at_period_end: false }),
        null,
        now,
      ),
    ).toEqual({});
    expect(
      cancellationFieldsFromStripe(
        sub({ cancel_at_period_end: false }),
        {
          cancellationReason: null,
          cancellationFeedback: null,
          cancellationReasonAt: null,
        },
        now,
      ),
    ).toEqual({});
  });

  it("genaktiveret: gemt årsag nulstilles", () => {
    expect(
      cancellationFieldsFromStripe(
        sub({ cancel_at_period_end: false }),
        {
          cancellationReason: "too_expensive",
          cancellationFeedback: null,
          cancellationReasonAt: new Date("2027-01-02T00:00:00Z"),
        },
        now,
      ),
    ).toEqual({
      cancellationReason: null,
      cancellationFeedback: null,
      cancellationReasonAt: null,
    });
  });

  it("opsagt uden årsag (Stripe Dashboard/API): opsigelsen gemmes alligevel", () => {
    expect(
      cancellationFieldsFromStripe(
        sub({ feedback: null, comment: "  " }),
        null,
        now,
      ),
    ).toEqual({
      cancellationReason: null,
      cancellationFeedback: null,
      cancellationReasonAt: now,
    });
  });

  it("tidspunktet er Stripes canceled_at, når det findes", () => {
    expect(
      cancellationFieldsFromStripe(
        sub({ canceled_at: 1_798_000_000 }),
        null,
        now,
      ).cancellationReasonAt,
    ).toEqual(new Date(1_798_000_000 * 1000));
  });

  it("ukendt feedback gemmes som null, fritekst bevares", () => {
    expect(
      cancellationFieldsFromStripe(
        sub({ feedback: "brand_new_stripe_value", comment: "dyrt" }),
        null,
        now,
      ),
    ).toEqual({
      cancellationReason: null,
      cancellationFeedback: "dyrt",
      cancellationReasonAt: now,
    });
  });

  it("uændret årsag flytter ikke tidspunktet; ny årsag gør", () => {
    const at = new Date("2027-01-05T00:00:00Z");
    const existing = {
      cancellationReason: "too_expensive",
      cancellationFeedback: "dyrt",
      cancellationReasonAt: at,
    };
    expect(
      cancellationFieldsFromStripe(sub({ comment: "dyrt" }), existing, now),
    ).toEqual({});
    expect(
      cancellationFieldsFromStripe(
        sub({ feedback: "unused", comment: "dyrt" }),
        existing,
        now,
      ),
    ).toMatchObject({ cancellationReason: "unused", cancellationReasonAt: at });
    expect(
      cancellationFieldsFromStripe(sub({ comment: "for dyrt" }), existing, now),
    ).toMatchObject({ cancellationFeedback: "for dyrt" });
  });

  it("opsagt, genaktiveret og opsagt igen med samme årsag: tælles igen", () => {
    const first = new Date("2027-01-05T00:00:00Z");
    const stored = {
      cancellationReason: "too_expensive",
      cancellationFeedback: null,
      cancellationReasonAt: first,
    };
    const cleared = cancellationFieldsFromStripe(
      sub({ cancel_at_period_end: false }),
      stored,
      now,
    );
    const later = new Date("2027-03-01T00:00:00Z");
    expect(
      cancellationFieldsFromStripe(
        sub(),
        { ...stored, ...cleared } as typeof stored,
        later,
      ),
    ).toEqual({
      cancellationReason: "too_expensive",
      cancellationFeedback: null,
      cancellationReasonAt: later,
    });
    // Ny opsigelse i Stripe (nyt canceled_at) uden genaktivering i vores
    // række (mistet webhook): tidspunktet flytter sig også.
    expect(
      cancellationFieldsFromStripe(
        sub({ canceled_at: Math.floor(later.getTime() / 1000) }),
        stored,
        later,
      ).cancellationReasonAt,
    ).toEqual(later);
  });
});

describe("opsummering til admin-digest", () => {
  it("tæller pr. årsag, flest først, og samler fritekster", () => {
    const s = summarizeCancellations([
      { reason: "unused", feedback: null, label: "a@x.test" },
      { reason: "too_expensive", feedback: " dyrt ", label: "b@x.test" },
      { reason: "unused", feedback: "", label: "c@x.test" },
      { reason: null, feedback: "kun tekst", label: "d@x.test" },
      { reason: "bogus", feedback: null, label: "e@x.test" },
    ]);
    expect(s.counts).toEqual([
      { reason: "unused", count: 2 },
      { reason: "other", count: 2 },
      { reason: "too_expensive", count: 1 },
    ]);
    expect(s.comments).toEqual([
      { label: "b@x.test", text: "dyrt" },
      { label: "d@x.test", text: "kun tekst" },
    ]);
  });

  it("lige mange: listens rækkefølge afgør", () => {
    const s = summarizeCancellations([
      { reason: "other", feedback: null, label: "a" },
      { reason: "too_expensive", feedback: null, label: "b" },
    ]);
    expect(s.counts.map((c) => c.reason)).toEqual(["too_expensive", "other"]);
  });

  it("ingen opsigelser: tomt", () => {
    expect(summarizeCancellations([])).toEqual({ counts: [], comments: [] });
  });
});
