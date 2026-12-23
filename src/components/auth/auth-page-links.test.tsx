// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import LoginPage from "@/app/(app)/login/page";
import RegisterPage from "@/app/(app)/register/page";

const query = vi.hoisted(() => ({ value: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => query.value,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () =>
    Object.assign((key: string) => key, {
      rich: (
        key: string,
        values: Record<string, (chunks: string) => React.ReactNode>,
      ) => values.link?.(key) ?? key,
    }),
}));
vi.mock("@/components/auth/SocialAuthButtons", () => ({
  SocialAuthButtons: () => null,
}));

const container = document.createElement("div");
const root = createRoot(container);
afterEach(async () => {
  await act(async () => root.render(null));
  vi.unstubAllGlobals();
});

async function hrefs(Page: () => React.ReactNode, redirect: string) {
  query.value = new URLSearchParams(redirect ? { redirect } : {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () => root.render(<Page />));
  return Array.from(container.querySelectorAll("a"), (a) =>
    a.getAttribute("href"),
  );
}

const device = "/auth/device?state=abc&challenge=def&device_id=ghi";

it.each([
  ["login", LoginPage, "/register"],
  ["register", RegisterPage, "/login"],
])(
  "carries only a safe redirect from /%s to the other page",
  async (_name, Page, other) => {
    expect(await hrefs(Page, device)).toContain(
      `${other}?redirect=${encodeURIComponent(device)}`,
    );
    for (const redirect of [
      "",
      "https://evil.example",
      "//evil.example",
      "javascript:alert(1)",
    ]) {
      expect(await hrefs(Page, redirect)).toContain(other);
    }
  },
);
