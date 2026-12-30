// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrandProvider } from "@/components/BrandContext";
import { loadMessages } from "@/i18n/messages/load";
import { getBrand } from "@/lib/brand";
import AcceptInvitationPage from "./page";

const h = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  session: null as { user: { email: string } } | null,
  accept: vi.fn(),
  setActive: vi.fn(),
  lookup: vi.fn(),
  signOut: vi.fn(),
  toastError: vi.fn(),
}));
/** Som better-auth: et nyt session-objekt efter hvert kald, der ændrer den. */
function refreshSession() {
  h.session = { user: { email: "ny@example.test" } };
  for (const listener of h.listeners) listener();
}
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("token=inv-1"),
}));
vi.mock("sonner", () => ({ toast: { error: h.toastError } }));
vi.mock("@/lib/auth-client", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    signOut: h.signOut,
    useSession: () => ({
      data: useSyncExternalStore(
        (listener) => {
          h.listeners.add(listener);
          return () => h.listeners.delete(listener);
        },
        () => h.session,
      ),
      isPending: false,
    }),
    authClient: {
      organization: {
        acceptInvitation: h.accept,
        setActive: h.setActive,
        getFullOrganization: async () => ({ data: { name: "Firma" } }),
      },
    },
  };
});

let root: ReturnType<typeof createRoot> | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  h.session = { user: { email: "ny@example.test" } };
  // Et loft, så en løkke giver en fejlet test og ikke en hængende.
  h.setActive.mockReset().mockImplementation(async () => {
    if (h.setActive.mock.calls.length < 10) refreshSession();
    return {};
  });
  h.accept.mockReset();
  h.lookup.mockReset();
  h.signOut.mockReset();
  h.toastError.mockReset();
  vi.stubGlobal("fetch", async (url: string | URL) => {
    if (!String(url).includes("organization.getAcceptedInvitation")) {
      return Response.json(null);
    }
    return Response.json([
      { result: { data: superjson.serialize(await h.lookup()) } },
    ]);
  });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

const notFound = { data: null, error: { code: "INVITATION_NOT_FOUND" } };

async function render() {
  const messages = (await loadMessages("da")) as never;
  const el = document.createElement("div");
  root = createRoot(el);
  await act(async () =>
    root?.render(
      <StrictMode>
        <NextIntlClientProvider locale="da" messages={messages}>
          <BrandProvider value={getBrand("timetrack")}>
            <AcceptInvitationPage />
          </BrandProvider>
        </NextIntlClientProvider>
      </StrictMode>,
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  return el;
}

describe("invitationssiden", () => {
  it("nyt medlem: indløser én gang, også når sessionen skifter", async () => {
    h.accept.mockImplementation(async () => {
      refreshSession();
      return { data: { member: { organizationId: "org-1" } }, error: null };
    });
    const el = await render();
    expect(el.textContent).toContain("Firma");
    expect(h.accept).toHaveBeenCalledTimes(1);
    expect(h.setActive).toHaveBeenCalledTimes(1);
  });

  it("fuldt team: invitationen er åben, og der står ikke udløbet eller brugt", async () => {
    h.accept.mockResolvedValue({
      data: null,
      error: { code: "SEAT_LIMIT_REACHED", message: "Fuldt" },
    });
    const el = await render();
    expect(el.querySelector("h1")?.textContent).toBe(
      "Teamet har ikke en ledig plads lige nu",
    );
    expect(el.textContent).toContain("Invitationen er stadig åben.");
    expect(el.textContent).toContain("Bed en administrator om en plads");
    expect(el.textContent).not.toMatch(/udløbet|brugt|annulleret|Firma/);
    expect(el.querySelector("button")?.textContent).toBe("Prøv igen");
    expect(h.accept).toHaveBeenCalledTimes(1);
    expect(h.setActive).not.toHaveBeenCalled();
  });

  it("eksisterende medlem: ét opslag og ingen løkke", async () => {
    h.accept.mockResolvedValue(notFound);
    h.lookup.mockResolvedValue({ organizationId: "org-1", name: "Firma" });
    const el = await render();
    expect(el.textContent).toContain("Firma");
    expect(h.accept).toHaveBeenCalledTimes(1);
    expect(h.setActive).toHaveBeenCalledTimes(1);
  });

  it("ugyldigt link: fejlen vises først, når opslaget er færdigt", async () => {
    let finish: (value: null) => void = () => {};
    h.accept.mockResolvedValue(notFound);
    h.lookup.mockReturnValue(
      new Promise<null>((resolve) => {
        finish = resolve;
      }),
    );
    const el = await render();
    const heading = () => el.querySelector("h1")?.textContent;
    const loading = heading();
    expect(el.querySelector(".animate-spin")).not.toBeNull();

    await act(async () => {
      finish(null);
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(heading()).not.toBe(loading);
    expect(el.querySelector(".animate-spin")).toBeNull();
    expect(h.accept).toHaveBeenCalledTimes(1);
    expect(h.setActive).not.toHaveBeenCalled();
  });

  it.each([
    ["lykkes", null, "/login?redirect=", 0],
    ["fejler", { status: 503 }, "/invitation", 1],
  ])("skift konto, når log ud %s", async (_name, error, href, toasts) => {
    h.accept.mockResolvedValue(notFound);
    h.lookup.mockResolvedValue(null);
    h.signOut.mockResolvedValue({ data: null, error });
    const el = await render();
    const location = { href: "/invitation" };
    vi.stubGlobal("location", location);
    const button = [...el.querySelectorAll("button")].find(
      (b) => b.textContent === "Log ud og skift konto",
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
    expect(h.signOut).toHaveBeenCalledOnce();
    expect(location.href.startsWith(href)).toBe(true);
    expect(h.toastError).toHaveBeenCalledTimes(toasts);
  });
});
