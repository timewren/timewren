import { afterEach, beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn(async () => null));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession } } }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/i18n/server-text", () => ({
  tr: async (_ns: string, key: string) => key,
  st: (key: string) => key,
}));
vi.mock("@/lib/desktop-rate-limit", () => ({
  checkRateLimit: async () => true,
  getClientIp: () => "203.0.113.1",
}));

import { hasForeignOrigin } from "./request-origin";

const OWN = "https://app.eksempel.dk";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", OWN);
  vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://eksempel.dk");
  vi.stubEnv("TRUSTED_ORIGINS", "https://partner.eksempel.dk");
  getSession.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

function post(headers: Record<string, string>) {
  return new Request(`${OWN}/api/x`, {
    method: "POST",
    headers: { host: "app.eksempel.dk", cookie: "s=1", ...headers },
    body: "{}",
  });
}

it.each([
  ["egen side", { origin: OWN }],
  ["marketingsitet", { origin: "https://eksempel.dk" }],
  ["TRUSTED_ORIGINS", { origin: "https://partner.eksempel.dk" }],
  [
    "et andet brands vært bag proxyen",
    { origin: "https://brand.test", "x-forwarded-host": "brand.test" },
  ],
  ["app eller API uden Origin", {}],
  ["browserudvidelsen", { origin: `chrome-extension://${"a".repeat(32)}` }],
  ["et kald uden cookie", { origin: "https://fremmed.test", cookie: "" }],
] as [string, Record<string, string>][])("tillader %s", (_name, headers) => {
  expect(hasForeignOrigin(post(headers))).toBe(false);
});

it.each([
  "https://andet.eksempel.dk",
  "https://eksempel.dk.fremmed.test",
  "http://app.eksempel.dk:8080",
  "null",
])("afviser %s med cookie", (origin) => {
  expect(hasForeignOrigin(post({ origin }))).toBe(true);
});

const ROUTES = {
  "invoices/[id]/send": () => import("@/app/api/invoices/[id]/send/route"),
  "desktop/admin/licenses": () =>
    import("@/app/api/desktop/admin/licenses/route"),
  "desktop/admin/launch-email": () =>
    import("@/app/api/desktop/admin/launch-email/route"),
  trpc: () => import("@/app/api/trpc/[trpc]/route"),
  "desktop/auth/approve": () => import("@/app/api/desktop/auth/approve/route"),
  "extension/auth/approve": () =>
    import("@/app/api/extension/auth/approve/route"),
  "ext/device/approve": () => import("@/app/api/ext/device/approve/route"),
  upload: () => import("@/app/api/upload/route"),
  "upload/task-image": () => import("@/app/api/upload/task-image/route"),
  feedback: () => import("@/app/api/feedback/route"),
  "push/subscribe": () => import("@/app/api/push/subscribe/route"),
  "push/unsubscribe": () => import("@/app/api/push/unsubscribe/route"),
};

it.each(Object.entries(ROUTES))(
  "%s svarer 403 på en fremmed side, før sessionen læses",
  async (_name, load) => {
    const { POST } = (await load()) as {
      POST: (request: Request, context: object) => Promise<Response>;
    };
    const response = await POST(post({ origin: "https://andet.eksempel.dk" }), {
      params: Promise.resolve({ id: "1" }),
    });
    expect(response.status).toBe(403);
    expect(getSession).not.toHaveBeenCalled();
  },
);
