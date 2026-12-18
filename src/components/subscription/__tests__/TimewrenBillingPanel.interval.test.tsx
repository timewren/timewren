// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Måned/år-vælgeren (#1295): vises kun, når serveren har årspriserne, viser
 * årsprisen (10 x måned) og sender interval "year" til checkout.
 */

const mocks = vi.hoisted(() => ({
  yearlyAvailable: true,
  checkout: vi.fn(async (_input: unknown) => ({
    url: "https://checkout.stripe.com/c/1",
  })),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${JSON.stringify(values)})` : key,
  useLocale: () => "en",
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    timewrenBilling: {
      overview: {
        useQuery: () => ({
          isLoading: false,
          isError: false,
          isFetching: false,
          refetch: vi.fn(),
          data: {
            enabled: true,
            organizationId: "org-yearly",
            trialDays: 14,
            trialEligible: true,
            seatsInUse: 1,
            yearlyAvailable: mocks.yearlyAvailable,
            yearlyMonths: 10,
            plans: [
              {
                tier: "solo",
                priceEur: 11,
                yearlyPriceEur: 110,
                perUser: false,
                minUsers: 1,
                maxUsers: 1,
                maxActiveClients: null,
              },
            ],
            current: {
              tier: "free",
              status: "free",
              isFree: true,
              seatCount: 1,
              billingCycle: null,
              cancelAtPeriodEnd: false,
              currentPeriodEnd: null,
              trialEndsAt: null,
              hasLiveSubscription: false,
              canOpenPortal: false,
            },
          },
        }),
      },
      checkout: { useMutation: () => ({ mutateAsync: mocks.checkout }) },
      portal: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));

import { TimewrenBillingPanel } from "../TimewrenBillingPanel";

let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  mocks.checkout.mockClear();
  mocks.yearlyAvailable = true;
});

async function render(
  props: Partial<Parameters<typeof TimewrenBillingPanel>[0]> = {},
) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<TimewrenBillingPanel onContinueFree={() => {}} {...props} />);
  });
  return host;
}

function chooseButton(host: HTMLElement) {
  return [...host.querySelectorAll("button")].find((b) =>
    b.querySelector("svg"),
  );
}

describe("TimewrenBillingPanel: måned eller år", () => {
  it("uden årspriser: ingen vælger, månedspris og intet interval", async () => {
    mocks.yearlyAvailable = false;
    const host = await render();
    expect(host.querySelector('input[name="tw-interval"]')).toBeNull();
    expect(host.textContent).toContain("chooseLead");
    expect(host.querySelector("h3 + p > span")?.textContent).toBe("€11");
    await act(async () => chooseButton(host)?.click());
    expect(mocks.checkout).toHaveBeenCalledTimes(1);
    expect(mocks.checkout.mock.calls[0][0]).not.toHaveProperty("interval");
  });

  it("med årspriser: måned er valgt fra start", async () => {
    const host = await render();
    const radios = host.querySelectorAll<HTMLInputElement>(
      'input[name="tw-interval"]',
    );
    expect([...radios].map((r) => [r.value, r.checked])).toEqual([
      ["month", true],
      ["year", false],
    ]);
    expect(host.textContent).toContain('yearlySaving({"months":2})');
    expect(host.querySelector("h3 + p > span")?.textContent).toBe("€11");
    expect(host.textContent).toContain("perMonth");
    await act(async () => chooseButton(host)?.click());
    expect(mocks.checkout.mock.calls[0][0]).not.toHaveProperty("interval");
  });

  it("år: årsprisen vises, og checkout får interval year", async () => {
    const host = await render();
    const year = host.querySelector<HTMLInputElement>(
      'input[name="tw-interval"][value="year"]',
    );
    await act(async () => year?.click());
    expect(host.querySelector("h3 + p > span")?.textContent).toBe("€110");
    expect(host.textContent).toContain("perYear");
    expect(host.textContent).not.toContain("€11 ");
    await act(async () => chooseButton(host)?.click());
    expect(mocks.checkout.mock.calls[0][0]).toMatchObject({
      tier: "solo",
      interval: "year",
      organizationId: "org-yearly",
    });
  });

  it("?interval=year fra prissiden: år er valgt fra start", async () => {
    const host = await render({ initialInterval: "year" });
    expect(
      host.querySelector<HTMLInputElement>('input[value="year"]')?.checked,
    ).toBe(true);
    expect(host.querySelector("h3 + p > span")?.textContent).toBe("€110");
    await act(async () => chooseButton(host)?.click());
    expect(mocks.checkout.mock.calls[0][0]).toMatchObject({ interval: "year" });
  });

  it("?interval=year uden årspriser: måned, intet interval til checkout", async () => {
    mocks.yearlyAvailable = false;
    const host = await render({ initialInterval: "year" });
    expect(host.querySelector("h3 + p > span")?.textContent).toBe("€11");
    expect(host.textContent).not.toContain("€110");
    await act(async () => chooseButton(host)?.click());
    expect(mocks.checkout.mock.calls[0][0]).not.toHaveProperty("interval");
  });

  it("?plan= fra prissiden fremhæver planen", async () => {
    const host = await render({ preferredTier: "solo" });
    expect(
      host.querySelector('li[data-preferred="true"]')?.textContent,
    ).toContain("plans.solo");
    act(() => root?.unmount());
    root = null;
    const other = await render({ preferredTier: "team" });
    expect(other.querySelector('li[data-preferred="true"]')).toBeNull();
  });
});
