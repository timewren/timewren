// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { beforeEach, expect, it, vi } from "vitest";

const hydrateSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({ authClient: { hydrateSession } }));

const shell = (id: string) =>
  ({
    session: { user: { id }, session: { id: `s-${id}` } },
    queries: [["user.getProfile", { id }]],
  }) as never;

beforeEach(() => {
  vi.resetModules();
  hydrateSession.mockClear();
});

it("lægger svarene under de nøgler, tRPC-hooks læser", async () => {
  const { applyInitialShell } = await import("./initial-shell-client");
  const { trpc } = await import("@/providers/trpc-provider");
  const client = new QueryClient();
  applyInitialShell(client, shell("a"));
  expect(
    client.getQueryData(getQueryKey(trpc.user.getProfile, undefined, "query")),
  ).toEqual({ id: "a" });
  expect(hydrateSession).toHaveBeenCalledOnce();
});

it("bruger kun dokumentets første svar, så en tidligere bruger ikke vises", async () => {
  const { applyInitialShell } = await import("./initial-shell-client");
  const first = shell("a");
  applyInitialShell(new QueryClient(), first);
  const next = new QueryClient();
  applyInitialShell(next, shell("b"));
  applyInitialShell(next, null);
  expect(next.getQueryCache().getAll()).toHaveLength(0);
  expect(hydrateSession).toHaveBeenCalledOnce();
});
