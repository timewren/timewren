// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  account: "member",
  hasEntry: false,
  search: "",
  role: "member",
  brandId: "timetrack",
  pathname: "/dashboard/my-records",
  subscription: {} as Record<string, unknown> | null,
  profile: {} as Record<string, unknown>,
  invitations: undefined as { hasSeat: boolean }[] | undefined,
  push: vi.fn(),
}));
vi.mock("@/components/BrandContext", () => ({
  BrandLogo: () => null,
  useBrand: () => ({ id: state.brandId, name: state.brandId }),
}));
vi.mock("next/dynamic", () => ({
  default: (load: () => unknown) =>
    String(load).includes("WaitingForTeam")
      ? ({ invitations }: { invitations?: unknown[] }) => (
          <div>{`waiting-for-team: ${invitations?.length ?? "failed"}`}</div>
        )
      : () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: state.push }),
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("next-intl", () => {
  const t = Object.assign((key: string) => key, {
    rich: (key: string) => key,
    has: () => true,
  });
  return { useTranslations: () => t };
});
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({
    data: state.account ? { user: { id: state.account } } : null,
    isPending: false,
  }),
  signOut: vi.fn(async () => ({ error: { status: 502 } })),
}));
vi.mock("@/hooks/useBillingEnabled", () => ({
  useBillingEnabled: () => ({
    enabled: true,
    provider: state.brandId === "timewren" ? "stripe" : "alunta",
  }),
}));
vi.mock("@/hooks/useOrgRole", () => ({
  useOrgRole: () => ({ role: state.role, isResolved: true }),
}));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, orgProfile: "enterprise" }),
}));
vi.mock("@/hooks/useFeatureFlags", () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}));
vi.mock("@/hooks/useEnterpriseMemberHint", () => ({
  useEnterpriseMemberHint: () => true,
  usePersistEnterpriseMemberHint: vi.fn(),
}));
vi.mock("@/stores/tourStore", () => ({
  useTourStore: () => ({ hasCompletedTour: true }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    onboarding: {
      hasPersonalTime: { useQuery: () => ({ data: state.hasEntry }) },
    },
    rolePermissions: {
      getMyPermissions: { useQuery: () => ({ data: [] }) },
      getMyRole: { useQuery: () => ({ data: { role: state.role } }) },
    },
    subscription: {
      getDetails: {
        useQuery: () => ({ data: state.subscription, isLoading: false }),
      },
    },
    organization: {
      getOpenInvitations: {
        useQuery: (_input: undefined, { enabled }: { enabled: boolean }) => ({
          data: enabled ? state.invitations : undefined,
          isLoading: false,
        }),
      },
    },
    user: {
      getProfile: {
        useQuery: () => ({
          data: {
            onboardingCompleted: true,
            createdAt: new Date(),
            ...state.profile,
          },
        }),
      },
      dismissBanner: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    time: {
      myRecords: {
        useQuery: () => ({
          data: { entries: [], nextOffset: null },
          isLoading: false,
        }),
      },
    },
    useUtils: () => ({}),
  },
}));
vi.mock("@/components/admin/ImpersonationBanner", () => ({
  ImpersonationBanner: () => null,
}));
vi.mock("@/components/dashboard/AppDrawer", () => ({ AppDrawer: () => null }));
vi.mock("@/components/ErrorBoundary", () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/components/ImportStatusBanner", () => ({
  ImportStatusBanner: () => null,
}));
vi.mock("@/components/IndustryFromSignup", () => ({
  IndustryFromSignup: () => null,
}));
vi.mock("@/components/KeyboardShortcutsModal", () => ({
  KeyboardShortcutsModal: () => null,
}));
vi.mock("@/components/Logo", () => ({ Logo: () => null }));
vi.mock("@/components/OrgSwitcher", () => ({ OrgSwitcher: () => null }));
vi.mock("@/components/offline/OfflineBanner", () => ({
  OfflineBanner: () => null,
}));
vi.mock("@/components/offline/OfflineQueueStatus", () => ({
  OfflineQueueStatus: () => null,
}));
vi.mock("@/components/subscription/TrialExpiredWall", () => ({
  TrialExpiredWall: () => <div>subscription-wall</div>,
}));
vi.mock("@/components/TimeTrackingBar", () => ({
  TimeTrackingBar: () => null,
}));
vi.mock("@/components/time/QuickTimeEntryModal", () => ({
  QuickTimeEntryModal: () => null,
}));
vi.mock("@/components/tour/tour-gate", () => ({
  shouldAutoStartTour: () => null,
}));
vi.mock("@/components/ui/LoadingScreen", () => ({ LoadingScreen: () => null }));
vi.mock("@/components/ui/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/ChangelogDot", () => ({
  ChangelogDot: () => null,
  useHasUnseenChangelog: () => false,
}));
vi.mock("@/components/notifications/InboxBell", () => ({
  InboxBell: () => null,
}));

const trialSeen = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/timewren-funnel", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/timewren-funnel")>()),
  markTrialEndingSeen: trialSeen,
}));

import DashboardShell from "./DashboardShell";
import MyRecordsPage from "./my-records/page";

it.each([
  { status: "trialing", isTrialExpired: true },
  { status: "past_due", pastDueSince: new Date(0).toISOString() },
  { status: "free", memberLocked: true },
])(
  "keeps own records accessible with blocked subscription %j",
  (subscription) => {
    state.subscription = subscription;
    state.pathname = "/dashboard/my-records";
    const html = renderToString(
      <DashboardShell>
        <MyRecordsPage />
      </DashboardShell>,
    );
    expect(html).toContain("Mine registreringer");
    expect(html).toContain("Hent CSV");
    expect(html).toContain("Hent PDF");
    expect(html).not.toContain("subscription-wall");

    state.pathname = "/dashboard/time";
    const blocked = renderToString(
      <DashboardShell>
        <div>private-dashboard</div>
      </DashboardShell>,
    );
    expect(blocked).toContain("subscription-wall");
    expect(blocked).not.toContain("private-dashboard");
  },
);

describe("en bruger uden organisation", () => {
  const seat = [{ hasSeat: false }];
  it.each([
    ["inviteret, ny konto", false, seat, "time", "waiting-for-team: 1"],
    ["inviteret, ny konto", false, seat, "my-records", "waiting-for-team: 1"],
    ["inviteret, tidligere medlem", true, seat, "time", "waiting-for-team: 1"],
    ["inviteret, tidligere medlem", true, seat, "my-records", "own-page"],
    ["ikke inviteret, ny konto", false, [], "time", "waiting-for-team: 0"],
    ["ikke inviteret, tidligere medlem", true, [], "time", "subscription-wall"],
    ["ikke inviteret, tidligere medlem", true, [], "my-records", "own-page"],
    ["ukendt, ny konto", false, undefined, "time", "waiting-for-team: failed"],
    ["ukendt, medlem før", true, undefined, "time", "waiting-for-team: failed"],
    ["ukendt, medlem før", true, undefined, "my-records", "own-page"],
  ])(
    "%s (onboarding afsluttet: %s, %j) på %s: %s",
    (_name, onboardingCompleted, invitations, page, shown) => {
      state.profile = { onboardingCompleted, hasOrganization: false };
      state.invitations = invitations;
      state.subscription = null;
      state.pathname = `/dashboard/${page}`;
      try {
        const html = renderToString(
          <DashboardShell>
            <div>own-page</div>
          </DashboardShell>,
        );
        for (const text of [
          "waiting-for-team: 0",
          "waiting-for-team: 1",
          "waiting-for-team: failed",
          "subscription-wall",
          "own-page",
        ]) {
          expect(html.includes(text), text).toBe(text === shown);
        }
      } finally {
        state.profile = {};
        state.invitations = undefined;
      }
    },
  );
});

it.each([
  ["timewren", 7, true],
  ["timewren", 7.5, false],
  ["timetrack", 7.5, true],
  ["timetrack", 8, false],
])("gates %s after %s days past due (access: %s)", (brandId, days, access) => {
  vi.useFakeTimers();
  try {
    state.brandId = brandId;
    state.pathname = "/dashboard/time";
    state.subscription = {
      status: "past_due",
      pastDueSince: new Date(Date.now() - days * 86_400_000).toISOString(),
    };
    const html = renderToString(
      <DashboardShell>
        <div>private-dashboard</div>
      </DashboardShell>,
    );
    expect(html.includes("private-dashboard")).toBe(access);
    expect(html.includes("subscription-wall")).toBe(!access);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  // TimeWren: hele prøven, med "Vælg plan"; opsagt prøve siger Gratis bagefter.
  ["timewren", 12, false, "timewrenTrialEnds", true],
  ["timewren", 2, true, "timewrenTrialEndsCancelled", true],
  // TimeTrack: som før, kun de sidste 7 dage.
  ["timetrack", 12, false, null, false],
  ["timetrack", 5, false, "trialExpires", false],
])(
  "%s-prøve med %s dage tilbage (opsagt: %s): banner %s",
  (brandId, days, cancelAtPeriodEnd, banner, choosePlan) => {
    state.brandId = brandId as string;
    state.pathname = "/dashboard/time";
    state.subscription = {
      status: "trialing",
      isTrialExpired: false,
      trialDaysRemaining: days,
      cancelAtPeriodEnd,
      planTier: "team",
    };
    const html = renderToString(
      <DashboardShell>
        <div>private-dashboard</div>
      </DashboardShell>,
    );
    expect(html).toContain("private-dashboard");
    for (const key of [
      "timewrenTrialEnds",
      "timewrenTrialEndsCancelled",
      "trialExpires",
    ]) {
      expect(html.includes(`>${key}<`) || html.includes(`>${key} <`)).toBe(
        key === banner,
      );
    }
    expect(html.includes("choosePlan")).toBe(choosePlan);
    if (choosePlan) {
      expect(html).toMatch(
        /href="\/dashboard\/settings\/subscription"[^>]*>choosePlan</,
      );
    }
  },
);

vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ children }: { children: React.ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
}));
vi.mock("@/components/subscription/TimewrenBillingPanel", () => ({
  TimewrenBillingPanel: ({
    preferredTier,
    initialInterval,
  }: {
    preferredTier?: string;
    initialInterval?: string;
  }) => <div>{`EUR plans: ${preferredTier} ${initialInterval}`}</div>,
}));

it("offers Stripe plans to a new Free owner only after their first entry", () => {
  state.brandId = "timewren";
  state.role = "owner";
  state.pathname = "/dashboard";
  state.search = "plan=team&interval=year";
  state.subscription = { status: "free", isFree: true };
  const render = () =>
    renderToString(
      <DashboardShell>
        <div>Home</div>
      </DashboardShell>,
    );
  try {
    expect(render()).toContain("Home");
    expect(render()).not.toContain("EUR plans");
    state.hasEntry = true;
    expect(render()).toContain("EUR plans: team year");
  } finally {
    state.role = "member";
    state.hasEntry = false;
    state.search = "";
    state.brandId = "timetrack";
  }
});

it("restores the signup plan after a reload without parameters only for the same account", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.brandId = "timewren";
  state.role = "owner";
  state.account = "first";
  state.subscription = { status: "free", isFree: true };
  state.search = "plan=team&interval=year";
  const reload = async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <DashboardShell>
            <div>Home</div>
          </DashboardShell>,
        ),
      );
      return host.textContent;
    } finally {
      await act(async () => root.unmount());
    }
  };
  try {
    expect(await reload()).not.toContain("EUR plans");
    state.search = "";
    state.pathname = "/dashboard/time";
    state.hasEntry = true;
    state.account = "second";
    expect(await reload()).toContain("EUR plans: undefined undefined");
    state.account = "first";
    expect(await reload()).toContain("EUR plans: team year");
  } finally {
    localStorage.clear();
    state.account = "member";
    state.hasEntry = false;
    state.brandId = "timetrack";
    state.role = "member";
    state.search = "";
    vi.unstubAllGlobals();
  }
});

it("trial_ending_seen måles kun, mens prøvebanneret faktisk vises", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  trialSeen.mockClear();
  state.brandId = "timewren";
  state.pathname = "/dashboard/time";
  state.subscription = {
    status: "trialing",
    isTrialExpired: false,
    trialDaysRemaining: 5,
    planTier: "team",
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = () =>
    act(async () =>
      root.render(
        <DashboardShell>
          <div>Home</div>
        </DashboardShell>,
      ),
    );
  try {
    await render();
    expect(trialSeen.mock.calls).toEqual([[5, "team"]]);
    // Brugeren lukker banneret; nye abonnementsdata med færre dage i samme
    // layout må ikke tælle en visning af et skjult banner.
    const close = host.querySelector<HTMLButtonElement>(
      'button[aria-label="closeWarning"]',
    );
    expect(close).not.toBeNull();
    await act(async () => close?.click());
    state.subscription = { ...state.subscription, trialDaysRemaining: 4 };
    await render();
    expect(trialSeen.mock.calls).toEqual([[5, "team"]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    state.brandId = "timetrack";
    state.subscription = {};
    vi.unstubAllGlobals();
  }
});

it("sender en udløbet session til /login, også når sign-out fejler", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  state.account = "";
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(
        <DashboardShell>
          <div>Home</div>
        </DashboardShell>,
      ),
    );
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(state.push).toHaveBeenCalledWith("/login");
  } finally {
    await act(async () => root.unmount());
    state.account = "member";
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
