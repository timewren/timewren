import { describe, expect, it, vi } from "vitest";
import { PAUSE_REQUEST_DEDUPE_MS } from "../cancellation";
import {
  cancelInputSchema,
  cancellationReasonFields,
  canRequestPause,
  type PauseRequestDeps,
  pauseInputSchema,
  requestSubscriptionPause,
} from "../cancellation-flow";

const now = new Date("2027-02-01T09:00:00Z");

describe("cancel-input", () => {
  it("uden input er gyldigt (ældre klienter)", () => {
    expect(cancelInputSchema.parse(undefined)).toBeUndefined();
    // Opsigelsen tælles stadig i digesten, bare uden årsag.
    expect(cancellationReasonFields(undefined, now)).toEqual({
      cancellationReason: null,
      cancellationFeedback: null,
      cancellationReasonAt: now,
    });
  });

  it("kræver den viste organisation, når klienten sender en årsag", () => {
    expect(() => cancelInputSchema.parse({ reason: "unused" })).toThrow();
    const input = { organizationId: null, reason: "unused" };
    expect(cancelInputSchema.parse(input)).toEqual(input);
  });

  it("årsag skal være kendt", () => {
    expect(() =>
      cancelInputSchema.parse({ organizationId: null, reason: "nope" }),
    ).toThrow();
    expect(
      cancelInputSchema.parse({ organizationId: "org-a", reason: "unused" }),
    ).toEqual({
      organizationId: "org-a",
      reason: "unused",
    });
  });

  it("årsag, trimmet fritekst og tidspunkt gemmes", () => {
    expect(
      cancellationReasonFields(
        {
          organizationId: null,
          reason: "too_expensive",
          feedback: "  For dyrt for mig  ",
        },
        now,
      ),
    ).toEqual({
      cancellationReason: "too_expensive",
      cancellationFeedback: "For dyrt for mig",
      cancellationReasonAt: now,
    });
    expect(
      cancellationReasonFields(
        { organizationId: null, reason: "other", feedback: "   " },
        now,
      ).cancellationFeedback,
    ).toBeNull();
  });
});

describe("pause-input", () => {
  it("kun 1 eller 2 måneder", () => {
    expect(
      pauseInputSchema.parse({ organizationId: null, months: 1 }).months,
    ).toBe(1);
    expect(
      pauseInputSchema.parse({ organizationId: null, months: 2 }).months,
    ).toBe(2);
    expect(() => pauseInputSchema.parse({ months: 1 })).toThrow();
    for (const months of [0, 3, 1.5, -1]) {
      expect(() =>
        pauseInputSchema.parse({ organizationId: null, months }),
      ).toThrow();
    }
  });
});

describe("hvem kan anmode om pause", () => {
  const base = {
    status: "active",
    cancelAtPeriodEnd: false,
    aluntaSubscriptionId: "sub_a",
    stripeSubscriptionId: null,
    storeProvider: null,
  };
  const alunta = { stripe: false };
  const stripe = { stripe: true };
  it("betalt og aktivt hos brandets udbyder", () => {
    expect(canRequestPause(base, alunta)).toBe(true);
    expect(
      canRequestPause(
        { ...base, aluntaSubscriptionId: null, stripeSubscriptionId: "sub_s" },
        stripe,
      ),
    ).toBe(true);
  });
  it("TimeTrack: et historisk Stripe-id uden Alunta-id giver ikke pause", () => {
    expect(
      canRequestPause(
        { ...base, aluntaSubscriptionId: null, stripeSubscriptionId: "sub_s" },
        alunta,
      ),
    ).toBe(false);
    expect(canRequestPause(base, stripe)).toBe(false);
  });
  it("ikke i prøve, opsagt, uden betaling eller fra en app-butik", () => {
    expect(canRequestPause(null, alunta)).toBe(false);
    expect(canRequestPause({ ...base, status: "trialing" }, alunta)).toBe(
      false,
    );
    expect(canRequestPause({ ...base, status: "past_due" }, alunta)).toBe(
      false,
    );
    expect(canRequestPause({ ...base, cancelAtPeriodEnd: true }, alunta)).toBe(
      false,
    );
    expect(
      canRequestPause({ ...base, aluntaSubscriptionId: null }, alunta),
    ).toBe(false);
    expect(canRequestPause({ ...base, storeProvider: "apple" }, alunta)).toBe(
      false,
    );
  });
});

function deps(over: Partial<PauseRequestDeps> = {}) {
  const calls: string[] = [];
  const d: PauseRequestDeps = {
    now,
    claim: vi.fn(async () => {
      calls.push("claim");
      return true;
    }),
    release: vi.fn(async () => {
      calls.push("release");
    }),
    notifyAdmin: vi.fn(async () => {
      calls.push("admin");
    }),
    notifyCustomer: vi.fn(async () => {
      calls.push("customer");
    }),
    logError: vi.fn(),
    ...over,
  };
  return { d, calls };
}

describe("anmodning om pause", () => {
  it("flag, mail til administratoren, kvittering til kunden", async () => {
    const { d, calls } = deps();
    await expect(requestSubscriptionPause(2, d)).resolves.toEqual({
      alreadyRequested: false,
    });
    expect(calls).toEqual(["claim", "admin", "customer"]);
    expect(d.claim).toHaveBeenCalledWith({
      months: 2,
      now,
      since: new Date(now.getTime() - PAUSE_REQUEST_DEDUPE_MS),
    });
    expect(d.notifyAdmin).toHaveBeenCalledWith(2);
    expect(d.notifyCustomer).toHaveBeenCalledWith(2);
  });

  it("allerede anmodet: ingen mails", async () => {
    const { d, calls } = deps({ claim: vi.fn(async () => false) });
    await expect(requestSubscriptionPause(1, d)).resolves.toEqual({
      alreadyRequested: true,
    });
    expect(calls).toEqual([]);
    expect(d.notifyAdmin).not.toHaveBeenCalled();
  });

  it("mailen til administratoren fejler: flaget fjernes og fejlen kastes", async () => {
    const { d, calls } = deps({
      notifyAdmin: vi.fn(async () => {
        throw new Error("resend down");
      }),
    });
    await expect(requestSubscriptionPause(1, d)).rejects.toThrow("resend down");
    expect(calls).toEqual(["claim", "release"]);
    expect(d.release).toHaveBeenCalledWith(now);
    expect(d.notifyCustomer).not.toHaveBeenCalled();
  });

  it("kvitteringen fejler: anmodningen står stadig", async () => {
    const { d } = deps({
      notifyCustomer: vi.fn(async () => {
        throw new Error("bounce");
      }),
    });
    await expect(requestSubscriptionPause(1, d)).resolves.toEqual({
      alreadyRequested: false,
    });
    expect(d.release).not.toHaveBeenCalled();
    expect(d.logError).toHaveBeenCalledOnce();
  });
});
