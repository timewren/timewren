// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { ThemeProvider } from "@/providers/theme-provider";

// checkout_started og checkout_completed på TimeTrack (Alunta): kun plan og
// interval, kun for et checkout startet i samme fane, og kun ved tilladt
// statistik.

type Options = { onSuccess?: (data: unknown, input: unknown) => void };
const state = vi.hoisted(() => ({
  search: "",
  options: {} as Record<string, unknown>,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/settings/subscription",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("@/providers/trpc-provider", () => {
  const data: Record<string, unknown> = {
    "subscription.billingEnabled": {
      enabled: true,
      checkoutAvailable: true,
      provider: "alunta",
    },
  };
  const proxy = (path: string[] = []): unknown =>
    new Proxy(() => {}, {
      get(_t, prop) {
        if (prop === "then") return undefined;
        const key = path.join(".");
        if (prop === "useQuery")
          return () => ({ data: data[key], isLoading: false });
        if (prop === "useMutation")
          return (options: unknown) => {
            state.options[key] = options;
            return { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
          };
        return proxy([...path, String(prop)]);
      },
      apply: () => proxy(path),
    });
  return { trpc: proxy() };
});
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "u1" } }, isPending: false }),
  useActiveOrganization: () => ({ data: null, isPending: false }),
  useListOrganizations: () => ({ data: [], isPending: false }),
  authClient: {},
}));
vi.mock("@/components/GoogleAds", () => ({ trackGoogleConversion: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/umami-site", () => ({ marketingSite: () => "tt" }));

const cookie = { value: "" };
let send: ReturnType<typeof vi.fn>;
let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLElement | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  vi.spyOn(document, "cookie", "get").mockImplementation(() => cookie.value);
  cookie.value = "tt_statistics=on";
  vi.stubGlobal("location", new URL("https://app.timetrack.dk/dashboard"));
  send = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", send);
  sessionStorage.clear();
  state.search = "";
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function render(ui: ReactElement) {
  act(() => root?.unmount());
  container = document.createElement("div");
  root = createRoot(container);
  const messages = (await loadMessages("da")) as never;
  await act(async () =>
    root?.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <ThemeProvider>{ui}</ThemeProvider>
      </NextIntlClientProvider>,
    ),
  );
}
async function subscriptionPage(search = "") {
  state.search = search;
  const { default: Page } = await import(
    "@/app/(app)/dashboard/settings/subscription/page"
  );
  await render(<Page />);
}
function checkoutCreated(input: Record<string, unknown>) {
  const options = state.options[
    "subscription.createCheckoutSession"
  ] as Options;
  act(() => options.onSuccess?.({ url: null, id: "chk_hemmelig" }, input));
}
const events = () =>
  send.mock.calls
    .filter(([url]) => String(url).startsWith("https://stats.example"))
    .map(([, r]) => {
      const { name, data } = JSON.parse(r.body).payload;
      return [name, data];
    });

it("måler start og gennemførelse én gang, også når siden genindlæses", async () => {
  await subscriptionPage();
  checkoutCreated({ planTier: "team", billingCycle: "yearly", seatCount: 4 });
  await subscriptionPage("success=true");
  await subscriptionPage("success=true");
  expect(events()).toEqual([
    ["checkout_started", { plan: "team", interval: "year" }],
    ["checkout_completed", { plan: "team", interval: "year" }],
  ]);
  expect(JSON.stringify(send.mock.calls)).not.toMatch(/chk_|seat/);
});

it("tæller ikke en retur uden et checkout i samme fane", async () => {
  await subscriptionPage("success=true");
  expect(events()).toEqual([]);
});

it("låseskærmen siger, hvor mange brugere der faktisk er plads til", async () => {
  const { TrialExpiredWall } = await import("../TrialExpiredWall");
  const text = async (limits?: { maxSeats: number }) => {
    await render(
      <TrialExpiredWall
        subscription={{
          organizationId: "o1",
          status: "canceled",
          isTrialExpired: false,
          memberLocked: true,
          limits,
        }}
      />,
    );
    return container?.textContent;
  };
  expect(await text({ maxSeats: 7 })).toContain("7 brugere");
  expect(await text()).toContain("3 brugere");
});

it("måler checkout fra siden efter en udløbet prøve", async () => {
  const { TrialExpiredWall } = await import("../TrialExpiredWall");
  await render(<TrialExpiredWall subscription={null} />);
  checkoutCreated({ planTier: "solo", billingCycle: "monthly" });
  expect(events()).toEqual([
    ["checkout_started", { plan: "solo", interval: "month" }],
  ]);
});

it.each(["tt_statistics=off", ""])(
  "sender intet uden et tilvalg på app-hosten (%j)",
  async (choice) => {
    cookie.value = choice;
    await subscriptionPage();
    checkoutCreated({ planTier: "team", billingCycle: "yearly" });
    await subscriptionPage("success=true");
    expect(events()).toEqual([]);
  },
);
