import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

// Køb i appen: fejler webhooken, skal det ses i fejlsporingen, og svaret skal
// stadig få RevenueCat til at prøve igen. Intet om kunden må sendes med.

const h = vi.hoisted(() => ({
  captureException: vi.fn(),
  transaction: vi.fn(async () => {}),
}));
vi.mock("@sentry/nextjs", () => ({ captureException: h.captureException }));
vi.mock("@/lib/db", () => ({ db: { transaction: h.transaction } }));

const USER = "user-Xk9aQ2mVbT7cR4nL";
const TRANSACTION_ID = "2000000123456789";

function event(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: "evt-1",
    type: "INITIAL_PURCHASE",
    app_id: "ios-app",
    app_user_id: USER,
    store: "APP_STORE",
    environment: "PRODUCTION",
    product_id: "dk.timetrack.solo.monthly",
    original_transaction_id: TRANSACTION_ID,
    purchased_at_ms: now,
    expiration_at_ms: now + 86_400_000,
    event_timestamp_ms: now,
    ...overrides,
  };
}

function call(body: unknown) {
  return POST(
    new Request("http://t/api/webhooks/revenuecat", {
      method: "POST",
      headers: { authorization: "Bearer fixture" },
      body: JSON.stringify({ event: body }),
    }),
  );
}

/** Alt, der blev givet til Sentry, som tekst (med fejlens besked og stack). */
function reported(): string {
  return JSON.stringify(
    h.captureException.mock.calls.map(([error, context]) => [
      error.message,
      error.stack,
      error.cause?.message,
      context,
    ]),
  );
}

beforeEach(async () => {
  vi.stubEnv("REVENUECAT_TIMETRACK_WEBHOOK_SECRET", "fixture");
  vi.stubEnv("REVENUECAT_TIMETRACK_IOS_APP_ID", "ios-app");
  vi.stubEnv("REVENUECAT_TIMETRACK_ANDROID_APP_ID", "android-app");
  vi.stubEnv("STORE_BILLING_ENABLED", "1");
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.captureException.mockClear();
  h.transaction.mockReset();
  h.transaction.mockResolvedValue(undefined);
  const { productsForBrand } = await import("@/lib/store-billing/products");
  productId =
    productsForBrand("timetrack").find((p) => p.platform === "ios")
      ?.productId ?? "";
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

let productId = "";

describe("RevenueCat-webhooken", () => {
  it("rapporterer en fejlet behandling én gang og svarer 503", async () => {
    h.transaction.mockRejectedValue(
      new Error(`Failed query: select 1\nparams: ${USER},${TRANSACTION_ID}`),
    );

    const response = await call(event({ product_id: productId }));

    expect(response.status).toBe(503);
    expect(h.captureException).toHaveBeenCalledOnce();
    expect(h.captureException.mock.calls[0][1]).toMatchObject({
      tags: { source: "webhook", route: "/api/webhooks/revenuecat" },
      extra: { eventType: "INITIAL_PURCHASE", store: "APP_STORE" },
    });
    expect(reported()).toContain("Failed query: select 1");
    expect(reported()).not.toContain(USER);
    expect(reported()).not.toContain(TRANSACTION_ID);
  });

  it("rapporterer ikke en behandlet hændelse", async () => {
    const response = await call(event({ product_id: productId }));

    expect(response.status).toBe(204);
    expect(h.transaction).toHaveBeenCalledOnce();
    expect(h.captureException).not.toHaveBeenCalled();
  });

  it.each([
    ["en ugyldig hændelse", { expiration_at_ms: "i morgen" }, 400],
    ["et ukendt app-id", { app_id: "anden-app" }, 403],
  ])("rapporterer %s", async (_name, overrides, status) => {
    const response = await call(event(overrides));

    expect(response.status).toBe(status);
    expect(h.captureException).toHaveBeenCalledOnce();
    expect(reported()).not.toContain(USER);
    expect(reported()).not.toContain(TRANSACTION_ID);
  });

  it("rapporterer, at køb i apps er slået fra, og svarer 503", async () => {
    vi.stubEnv("STORE_BILLING_ENABLED", "0");

    const response = await call(event());

    expect(response.status).toBe(503);
    expect(h.captureException).toHaveBeenCalledOnce();
    expect(reported()).not.toContain(USER);
  });

  it("rapporterer intet ved en forkert hemmelighed", async () => {
    vi.stubEnv("REVENUECAT_TIMETRACK_WEBHOOK_SECRET", "en-anden");

    expect((await call(event())).status).toBe(401);
    expect(h.captureException).not.toHaveBeenCalled();
  });
});
