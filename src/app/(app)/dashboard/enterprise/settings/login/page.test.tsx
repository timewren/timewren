// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "@/i18n/messages/da/enterpriseSettings.json";

const TENANT = "11111111-2222-3333-4444-555555555555";

const baseSettings = {
  ssoTenantId: null as string | null,
  autoJoinDefaultRole: "member",
  requireSsoForDomains: false,
  requireTwoFactorForManagers: false,
  microsoftConfigured: true,
  actorHasTwoFactor: true,
  actorHasMicrosoftAccount: true,
  domains: [
    {
      id: "d1",
      domain: "firma.example",
      status: "verified",
      verifiedAt: null,
      lastCheckedAt: null,
      lastCheckError: null,
      createdAt: null,
      txtRecord: "timetrack-verify=abc",
      txtHosts: ["_timetrack-verify.firma.example", "firma.example"],
    },
  ],
};

const mocks = vi.hoisted(() => ({
  settings: null as unknown,
  update: vi.fn(),
}));

vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/components/ModuleGuard", () => ({
  ModuleGuard: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/RoleGuard", () => ({
  RoleGuard: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/settings/DpaCard", () => ({ DpaCard: () => null }));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = (mutate = vi.fn()) => ({
    useMutation: () => ({ mutate, isPending: false }),
  });
  return {
    trpc: {
      enterprise: {
        getLoginSettings: {
          useQuery: () => ({ data: mocks.settings, isLoading: false }),
        },
        updateLoginSettings: mutation(mocks.update),
        addDomain: mutation(),
        verifyDomain: mutation(),
        removeDomain: mutation(),
      },
      useUtils: () => ({
        enterprise: { getLoginSettings: { invalidate: vi.fn() } },
      }),
    },
  };
});

import LoginSettingsPage from "./page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const texts = messages.login;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mocks.update.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(settings: Partial<typeof baseSettings>) {
  mocks.settings = { ...baseSettings, ...settings };
  act(() => {
    root.render(
      <NextIntlClientProvider
        locale="da"
        messages={{ enterpriseSettings: messages }}
      >
        <LoginSettingsPage />
      </NextIntlClientProvider>,
    );
  });
}

function requirement() {
  const label = [...container.querySelectorAll("label")].find((el) =>
    el.textContent?.includes(texts.requireSso),
  );
  const box = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!label || !box) throw new Error("valget findes ikke");
  return { label, box };
}

describe("krav om Microsoft-login i login-indstillingerne", () => {
  it("er låst med en forklaring, indtil en tenant er gemt", () => {
    render({ ssoTenantId: null });
    const { box, label } = requirement();
    expect(box.disabled).toBe(true);
    expect(label.textContent).toContain(texts.requireSsoTenant);
    expect(texts.requireSsoTenant).toContain("Microsoft Entra ID → Overview");
    expect(container.textContent).not.toContain(texts.tenantMissing);
  });

  it("er åbent uden forklaring, når en tenant er gemt", () => {
    render({ ssoTenantId: TENANT });
    const { box, label } = requirement();
    expect(box.disabled).toBe(false);
    expect(label.textContent).not.toContain(texts.requireSsoTenant);
    act(() => box.click());
    expect(mocks.update).toHaveBeenCalledWith({ requireSsoForDomains: true });
  });

  it("viser en besked, når kravet er slået til uden tenant, og kan slås fra", () => {
    render({ ssoTenantId: null, requireSsoForDomains: true });
    expect(container.textContent).toContain(texts.tenantMissing);
    const { box } = requirement();
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    act(() => box.click());
    expect(mocks.update).toHaveBeenCalledWith({ requireSsoForDomains: false });
  });

  it("viser ikke beskeden, når kravet er slået til med tenant", () => {
    render({ ssoTenantId: TENANT, requireSsoForDomains: true });
    expect(container.textContent).not.toContain(texts.tenantMissing);
  });
});
