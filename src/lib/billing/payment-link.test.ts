import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paymentProviderFor } from "./payment-link";

const db = (brand: string) =>
  ({
    query: { users: { findFirst: async () => ({ brand }) } },
  }) as unknown as Parameters<typeof paymentProviderFor>[0];

const both = { stripeCustomerId: "cus_s", aluntaCustomerId: "cus_a" };

describe("paymentProviderFor", () => {
  beforeEach(() => {
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
    vi.stubEnv("ALUNTA_API_KEY", "dummy");
    vi.stubEnv("DEMO_MODE", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sender en TimeWren-konto til Stripe", async () => {
    expect(await paymentProviderFor(db("timewren"), both, "u")).toBe("stripe");
  });

  it("sender en TimeTrack-konto med historisk Stripe-id til Alunta", async () => {
    expect(await paymentProviderFor(db("timetrack"), both, "u")).toBe("alunta");
  });

  it("falder ikke tilbage til Alunta for en TimeWren-konto uden Stripe-kunde", async () => {
    const sub = { ...both, stripeCustomerId: null };
    expect(await paymentProviderFor(db("timewren"), sub, "u")).toBeNull();
  });
});
