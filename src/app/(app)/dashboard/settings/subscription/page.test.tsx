// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Et opslag, der fejler, må aldrig ligne "du har intet abonnement": kunden
// kunne så købe en gang til.

const mocks = vi.hoisted(() => ({
  details: {} as Record<string, unknown>,
  refetch: vi.fn(),
  seats: undefined as Record<string, unknown> | undefined,
  seatsUsed: undefined as number | undefined,
  mutate: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: () => (key: string) =>
    key.startsWith("format.") ? "yyyy-MM-dd" : key,
  useLocale: () => "da",
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/components/BrandContext", () => ({
  useBrand: () => ({ key: "timetrack" }),
}));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/hooks/useBillingEnabled", () => ({
  useBillingEnabled: () => ({
    enabled: true,
    checkoutAvailable: true,
    provider: "alunta",
    isLoading: false,
  }),
}));
vi.mock("@/lib/auth-client", () => ({
  useActiveOrganization: () => ({ data: undefined, isPending: false }),
  useListOrganizations: () => ({ data: [], isPending: false }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const node = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get(_target, prop: string) {
        if (prop === "useQuery") {
          return () => {
            const name = path.join(".");
            if (name === "subscription.getDetails") return mocks.details;
            if (name === "subscription.seatAddOns" && mocks.seats) {
              return mocks.seats;
            }
            if (
              name === "organization.checkSeatAvailability" &&
              mocks.seatsUsed !== undefined
            ) {
              return {
                data: { seatsUsed: mocks.seatsUsed, pendingInvites: 0 },
              };
            }
            return { data: undefined, isLoading: false };
          };
        }
        if (prop === "useMutation") {
          return () => ({
            mutate: (input: unknown) => mocks.mutate(path.join("."), input),
            mutateAsync: vi.fn(),
            isPending: false,
          });
        }
        if (prop === "useUtils") return () => node(["utils"]);
        return node([...path, prop]);
      },
    });
  return { trpc: node([]) };
});

import SubscriptionPage from "./page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => root.render(<SubscriptionPage />));
}

const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );

beforeEach(() => {
  mocks.refetch.mockClear();
  mocks.mutate.mockClear();
  mocks.seats = undefined;
  mocks.seatsUsed = undefined;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("abonnementssiden", () => {
  it.each([
    ["opslaget fejlede", { isError: true }],
    ["opslaget aldrig blev sendt (offline)", { isPaused: true }],
  ])("viser en hentefejl og ingen planknap, når %s", async (_name, state) => {
    mocks.details = {
      data: undefined,
      isLoading: false,
      isFetching: false,
      refetch: mocks.refetch,
      ...state,
    };

    await render();

    expect(container.textContent).toContain("states.loadFailed");
    expect(container.textContent).not.toContain("states.none");
    expect(button("states.choosePlan")).toBeUndefined();

    await act(async () => button("states.retry")?.click());
    expect(mocks.refetch).toHaveBeenCalledOnce();
  });

  it("viser planknappen efter et svar uden abonnement", async () => {
    mocks.details = {
      data: null,
      isLoading: false,
      isError: false,
      refetch: mocks.refetch,
    };

    await render();

    expect(container.textContent).toContain("states.none");
    expect(button("states.choosePlan")).toBeDefined();
  });

  describe("en opsagt plan med ekstra pladser (#1683)", () => {
    const plan = (cancelAtPeriodEnd: boolean) => ({
      isLoading: false,
      isError: false,
      refetch: mocks.refetch,
      data: {
        organizationId: "org-a",
        status: "active",
        planTier: "team",
        planName: "Team",
        billingCycle: "monthly",
        cancelAtPeriodEnd,
        currentPeriodEnd: new Date("2027-01-14T12:00:00Z"),
        nextBillingDate: new Date("2027-01-14T12:00:00Z"),
        hasAluntaSubscription: true,
        displayPrice: "",
        includedSeats: 3,
        extraSeats: 4,
        seatCount: 7,
        limits: { maxActiveClients: null, maxSeats: 10 },
        usage: { activeClients: 1 },
        priceByCycle: {
          monthly: { actual: 1, original: 1 },
          yearly: { actual: 1, original: 1 },
        },
      },
    });
    const seat = { quantity: 4, endsAt: new Date("2027-03-01T12:00:00Z") };
    const lookup = (state: Record<string, unknown>) => ({
      data: {
        renewing: 0,
        stopping: null,
        stoppedLate: false,
        ending: [seat],
        resumable: 4,
        stoppedEmpty: false,
        boughtQuantity: null as number | null,
        onReactivate: { continuing: seat, leftOut: [] },
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      isPaused: false,
      ...state,
    });

    it.each([
      ["active", true, "pendingCancel.expiresOn", "pendingCancel.unpaid"],
      ["past_due", true, "pendingCancel.unpaidBody", "pendingCancel.expiresOn"],
      ["active", false, "cancel.description", "cancel.unpaidBody"],
      ["past_due", false, "cancel.unpaidBody", "cancel.description"],
    ])(
      "%s, opsagt %s: siden lover kun adgang til slutdatoen, når der er betalt (#1763)",
      async (status, cancelled, said, unsaid) => {
        const details = plan(cancelled);
        mocks.details = { ...details, data: { ...details.data, status } };
        await render();
        expect(container.textContent).toContain(said);
        expect(container.textContent).not.toContain(unsaid);
      },
    );

    it.each([
      ["past_due", "unpaidBody"],
      ["active", "freeBodyNoDate"],
    ])(
      "%s: vinduet kender fakturaens status fra siden (#1763)",
      async (status, said) => {
        const details = plan(false);
        mocks.details = { ...details, data: { ...details.data, status } };
        await render();
        const click = (find: () => HTMLElement | null | undefined) =>
          act(async () => find()?.click());
        await click(() => button("cancel.title"));
        await click(() => document.querySelector('input[value="unused"]'));
        await click(() =>
          [...document.querySelectorAll("button")].find(
            (b) => b.textContent === "next",
          ),
        );
        const texts = [...document.querySelectorAll("p")].map(
          (p) => p.textContent,
        );
        expect(texts).toContain(said);
      },
    );

    it("spærrer Genaktivér, mens opslaget prøves igen med ældre data", async () => {
      mocks.details = plan(true);
      mocks.seats = lookup({ isFetching: true });
      await render();
      expect(container.textContent).toContain("reactivateLoading");
      expect(button("pendingCancel.reactivate")?.disabled).toBe(true);
    });

    it.each([
      ["lykkes", {}, true],
      ["fejler", { isError: true }, false],
    ])("åbner den, når opslaget %s", async (_name, state, includeSeats) => {
      mocks.details = plan(true);
      mocks.seats = lookup(state);
      await render();
      await act(async () => button("pendingCancel.reactivate")?.click());
      expect(mocks.mutate).toHaveBeenCalledWith("subscription.reactivate", {
        organizationId: "org-a",
        includeSeats,
      });
    });

    it.each([
      ["fejler", { isError: true }],
      ["kører igen", { isFetching: true }],
      ["er sat på pause", { isPaused: true }],
    ])(
      "siger ikke, at pladserne fornyes stadig, når opslaget efter opsigelsen %s",
      async (_name, state) => {
        const renewing = (query: Record<string, unknown>) => {
          const seats = lookup(query);
          return {
            ...seats,
            data: {
              ...seats.data,
              renewing: 4,
              ending: [],
              onReactivate: { continuing: null, leftOut: [] },
            },
          };
        };
        // Siden er åben med løbende pladser, og kunden opsiger
        mocks.details = plan(false);
        mocks.seats = renewing({});
        await render();
        mocks.details = plan(true);
        mocks.seats = renewing(state);
        await render();
        expect(container.textContent).not.toContain("renewingTitle");
        expect(button("stop")).toBeUndefined();

        // Et friskt svar, der siger det samme, vises
        mocks.seats = renewing({});
        await render();
        expect(container.textContent).toContain("renewingTitle");
      },
    );

    it.each([
      ["flere i brug end købt", 9, 4, true],
      ["alle er dækket", 7, 4, false],
      ["antallet følger brugen", 9, null, false],
    ])(
      "beder om at købe de manglende pladser: %s",
      async (_name, used, bought, shown) => {
        const { data, ...state } = plan(false);
        // Rækkens antal kan være højere end det købte, fx efter en opgradering.
        const extraSeats = bought === null ? 4 : used - 3;
        mocks.details = {
          ...state,
          data: { ...data, extraSeats, seatsPlanConfigured: true },
        };
        const seats = lookup({});
        mocks.seats = {
          ...seats,
          data: {
            ...seats.data,
            renewing: 4,
            ending: [],
            boughtQuantity: bought,
          },
        };
        mocks.seatsUsed = used;
        await render();
        expect(container.textContent).toContain("seats.priceLine");
        expect(container.textContent?.includes("seats.moreInUse")).toBe(shown);
        // Knappen står klar med de pladser, der er i brug.
        const field = container.querySelector<HTMLInputElement>("#extra-seats");
        expect(field?.value).toBe(String(Math.max(4, used - 3)));
        const buy = [...container.querySelectorAll("button")].find((b) =>
          ["seats.adjust", "seats.buy"].includes(b.textContent ?? ""),
        );
        expect(buy?.disabled).toBe(used - 3 <= 4);
      },
    );

    it.each(["active", "trialing"])(
      "viser, hvad et køb koster oveni, og holder begge køb åbne (%s)",
      async (status) => {
        const { data, ...state } = plan(false);
        mocks.details = {
          ...state,
          data: {
            ...data,
            status,
            seatsPlanConfigured: true,
            seatsPlanConfiguredByTier: { business: true },
          },
        };
        mocks.seatsUsed = 7;
        await render();
        expect(container.textContent).toContain("seats.note");
        expect(container.textContent).toContain("upgrade.note");
        expect(button("upgrade.to")?.disabled).toBe(false);
        await act(async () =>
          container
            .querySelector<HTMLButtonElement>('[aria-label="seats.more"]')
            ?.click(),
        );
        expect(button("seats.adjust")?.disabled).toBe(false);
      },
    );

    it("viser kun næste fakturering, når planen fornyes", async () => {
      mocks.details = plan(true);
      await render();
      expect(container.textContent).not.toContain("plan.nextBilling");
      mocks.details = plan(false);
      await render();
      expect(container.textContent).toContain("plan.nextBilling");
    });
  });
});
