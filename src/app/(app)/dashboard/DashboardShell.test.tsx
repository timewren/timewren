// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  account: "member",
  hasEntry: false,
  search: "",
  role: "member",
  brandId: "timetrack",
  pathname: "/dashboard/my-records",
  subscription: {} as Record<string, unknown>,
}));
vi.mock("@/components/BrandContext", () => ({
  BrandLogo: () => null,
  useBrand: () => ({ id: state.brandId, name: state.brandId }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({}),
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
    data: { user: { id: state.account } },
    isPending: false,
  }),
  signOut: vi.fn(),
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
    user: {
      getProfile: {
        useQuery: () => ({
          data: { onboardingCompleted: true, createdAt: new Date() },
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
vi.mock("@/components/KeyboardShortcutsModal", () => ({
  KeyboardShortcutsModal: () => null,
}));
vi.mock("@/components/Logo", () => ({ Logo: () => null }));
vi.mock("@/components/OAuthSignupTracker", () => ({
  OAuthSignupTracker: () => null,
}));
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
