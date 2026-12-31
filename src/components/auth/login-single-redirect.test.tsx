// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Uses the real Better Auth client: it follows `callbackURL` by itself, and a
// second navigation from the page cancels the first. Chrome closes the browser
// extension's sign-in window when a page load in it is cancelled.

const server = vi.hoisted(() => {
  const state = { answer: {} as Record<string, unknown>, bodies: [] as any[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/sign-in/email")) {
      state.bodies.push(JSON.parse(String(init?.body)));
    }
    return Response.json(state.answer);
  }) as typeof fetch;
  return state;
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => query,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () =>
    Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock("@/components/auth/SocialAuthButtons", () => ({
  SocialAuthButtons: () => null,
}));
vi.mock("@/components/auth/DashboardBackdrop", () => ({
  DashboardBackdrop: () => null,
}));
vi.mock("@/components/auth/LocaleSwitcher", () => ({
  LocaleSwitcher: () => null,
}));

import LoginPage from "@/app/(app)/login/page";

let query = new URLSearchParams();
let visits: string[] = [];
let root: ReturnType<typeof createRoot>;
let container: HTMLElement;

beforeEach(() => {
  visits = [];
  server.bodies.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function signIn(redirect: string, answer?: Record<string, unknown>) {
  query = new URLSearchParams(redirect ? { redirect } : {});
  vi.stubGlobal("location", {
    origin: "http://localhost:3000",
    search: `?${query}`,
    get href() {
      return `http://localhost:3000/login?${query}`;
    },
    set href(url: string) {
      visits.push(`href ${url}`);
    },
    assign: (url: string) => visits.push(`assign ${url}`),
    replace: (url: string) => visits.push(`replace ${url}`),
  });
  await act(async () => root.render(<LoginPage />));
  const form = container.querySelector("form");
  if (!form) throw new Error("no sign-in form");
  // Same answer as the server: it echoes callbackURL and asks for a redirect.
  const target = new URLSearchParams(redirect ? { redirect } : {}).get(
    "redirect",
  );
  server.answer = answer ?? {
    redirect: true,
    url: target?.startsWith("/auth/") ? target : "/dashboard/start",
    token: "made-up",
    user: { id: "made-up" },
  };
  await act(async () => {
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

const extension =
  "/auth/extension?redirect_uri=https%3A%2F%2Fabc.chromiumapp.org%2F&state=xyz";

it.each([
  ["the extension's approval page", extension, extension],
  ["the start page", "", "/dashboard/start"],
  ["no other site", "https://evil.example/", "/dashboard/start"],
])("goes once to %s after signing in", async (_name, redirect, target) => {
  await signIn(redirect);
  expect(visits).toEqual([`replace ${target}`]);
  // The server still needs it, among other things for invitations.
  expect(server.bodies).toEqual([
    expect.objectContaining({ callbackURL: target }),
  ]);
});

it("goes once to the code page when two-factor is on", async () => {
  await signIn(extension, {
    twoFactorRedirect: true,
    twoFactorMethods: ["totp"],
  });
  expect(visits).toEqual([
    `assign /login/two-factor?${new URLSearchParams({ redirect: extension, methods: "totp" })}`,
  ]);
});
