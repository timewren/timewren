// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const h = vi.hoisted(() => ({
  signOut: vi.fn(),
  push: vi.fn(),
  options: {} as Record<string, { onSuccess?: () => Promise<void> }>,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
  usePathname: () => "/dashboard/settings",
}));
// Siden viser kun sin ventetilstand; prøven bruger mutationens onSuccess.
vi.mock("@/lib/auth-client", () => ({
  signOut: h.signOut,
  useSession: () => ({ data: null, isPending: true }),
}));
vi.mock("@/hooks/useStartPageOptions", () => ({
  useStartPageOptions: () => [],
}));
vi.mock("@/providers/theme-provider", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/components/ui/LoadingScreen", () => ({
  LoadingScreen: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/providers/trpc-provider", () => {
  const proxy = (path: string[] = []): unknown =>
    new Proxy(() => {}, {
      get(_t, prop) {
        if (prop === "useQuery") return () => ({ isLoading: true });
        if (prop === "useMutation")
          return (options: { onSuccess?: () => Promise<void> }) => {
            h.options[path.join(".")] = options;
            return { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
          };
        return proxy([...path, String(prop)]);
      },
      apply: () => proxy(path),
    });
  return { trpc: proxy() };
});

import SettingsPage from "./page";

let root: ReturnType<typeof createRoot> | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  h.signOut.mockReset();
  h.push.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

it.each([
  ["kaster", async () => Promise.reject(new Error("offline"))],
  ["svarer med fejl", async () => ({ error: { status: 503 } })],
])(
  "slettet konto: videre til forsiden, når log ud %s",
  async (_name, answer) => {
    h.signOut.mockImplementation(answer);
    const messages = (await loadMessages("da")) as never;
    root = createRoot(document.createElement("div"));
    await act(async () =>
      root?.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <SettingsPage />
        </NextIntlClientProvider>,
      ),
    );
    await act(async () => h.options["user.deleteAccount"].onSuccess?.());
    expect(h.signOut).toHaveBeenCalledOnce();
    expect(h.push).toHaveBeenCalledWith("/");
  },
);
