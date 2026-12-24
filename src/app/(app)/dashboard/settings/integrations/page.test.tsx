// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  /** Answers by procedure; every other query has no data yet. */
  data: {} as Record<string, unknown>,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/settings/integrations",
}));
vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useLocale: () => "da",
  useTranslations: () =>
    Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/components/settings/ConnectedAiAppsSection", () => ({
  ConnectedAiAppsSection: () => null,
}));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "u" } }, isPending: false }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const node = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => node([...path, String(key)]),
      apply: () => {
        const hook = path.at(-1);
        if (hook === "useQuery") {
          return {
            data: mocks.data[path.at(-2) ?? ""],
            isLoading: false,
            refetch: vi.fn(async () => undefined),
          };
        }
        if (hook === "useMutation") {
          return { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
        }
        return hook === "useUtils" ? node(["utils"]) : undefined;
      },
    });
  return { trpc: node([]) };
});

import IntegrationsPage from "./page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

/** The text of the page, and whether Billy's heading has the green badge. */
async function render(data: Record<string, unknown>) {
  mocks.data = data;
  await act(async () => root.render(<IntegrationsPage />));
  const heading = [...container.querySelectorAll("h2")].find(
    (h) => h.textContent === "Billy",
  );
  return {
    text: container.textContent ?? "",
    billyConnected:
      heading?.parentElement?.textContent?.includes("connected") ?? false,
  };
}

describe("integration settings during an outage", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const down = { connected: false, unavailable: true, message: "DOWN" };
  const refused = { connected: false, unavailable: false, message: "REFUSED" };

  it("shows Billy as connected, with the reason", async () => {
    const page = await render({
      getIntegrationStatus: { hasBillyApiKey: true },
      testBillyConnection: down,
    });
    expect(page.billyConnected).toBe(true);
    expect(page.text).toContain("DOWN");
  });

  it("shows a refused Billy key as not connected, with the reason", async () => {
    const page = await render({
      getIntegrationStatus: { hasBillyApiKey: true },
      testBillyConnection: refused,
    });
    expect(page.billyConnected).toBe(false);
    expect(page.text).toContain("REFUSED");
  });

  it("does not ask to reconnect Dinero while Visma is down", async () => {
    const status = {
      dineroConnected: true,
      dineroIsOAuth: true,
      dineroTokenExpired: true,
    };
    const during = await render({
      getIntegrationStatus: status,
      testDineroConnection: down,
    });
    expect(during.text).toContain("DOWN");
    expect(during.text).not.toContain("disconnectAndReconnectToRenew");

    const after = await render({
      getIntegrationStatus: status,
      testDineroConnection: refused,
    });
    expect(after.text).toContain("REFUSED");
    expect(after.text).toContain("disconnectAndReconnectToRenew");
  });

  it("shows the result for a Dinero connection with an API key too", async () => {
    const page = await render({
      getIntegrationStatus: { dineroConnected: true, dineroIsOAuth: false },
      testDineroConnection: down,
    });
    expect(page.text).toContain("DOWN");
  });
});
