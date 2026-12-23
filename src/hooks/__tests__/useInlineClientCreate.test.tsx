// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const api = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({ clients: { list: { invalidate: async () => {} } } }),
    clients: { create: { useMutation: () => ({ mutateAsync: api.create }) } },
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { useInlineClientCreate } = await import("../useInlineClientCreate");
const messages = await loadMessages("da");

// To hurtige Enter i timerens kundevælger: clients.create
// har intet navnetjek, så et andet kald under det første gav to ens kunder.
it("opretter kun én kunde, når der kaldes igen, mens den første oprettes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolve: (v: { id: string; name: string }) => void = () => {};
  api.create.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  let hook: ReturnType<typeof useInlineClientCreate> | null = null;
  function Probe() {
    hook = useInlineClientCreate();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <Probe />
        </NextIntlClientProvider>,
      ),
    );
    const create = () => {
      if (!hook) throw new Error("hook missing");
      return hook.createClient("Bager Hansen");
    };
    let first: Promise<string | null> = Promise.resolve(null);
    let second: Promise<string | null> = Promise.resolve(null);
    await act(async () => {
      first = create();
      second = create();
    });
    await act(async () => resolve({ id: "k-ny", name: "Bager Hansen" }));
    expect(await first).toBe("k-ny");
    expect(await second).toBeNull();
    expect(api.create).toHaveBeenCalledTimes(1);

    // Når den første er færdig, kan en ny kunde oprettes igen
    api.create.mockResolvedValue({ id: "k-to", name: "Acme" });
    let third: Promise<string | null> = Promise.resolve(null);
    await act(async () => {
      third = create();
    });
    expect(await third).toBe("k-to");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
