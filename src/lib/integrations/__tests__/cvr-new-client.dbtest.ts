/**
 * "Ny kunde", når CVR-tjenesten ikke svarer eller afviser nøglen: fra klikket på
 * Søg til kunden ligger i databasen. Den rigtige side, tRPC-links og router mod
 * Postgres; kun CVR-tjenestens svar er lavet her. Cvrapi.dk må aldrig spørges,
 * brugeren får en besked, der kan læses, og vi får en alarm.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */
import {
  QueryClient,
  type QueryClientConfig,
  QueryClientProvider,
} from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { eq } from "drizzle-orm";
import { Window } from "happy-dom";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement } from "react";
import superjson from "superjson";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { isAvailableLocale, LOCALES } from "@/i18n/config";
import clientTexts from "@/i18n/messages/da/clients.json";
import commonTexts from "@/i18n/messages/da/common.json";
import { syncT } from "@/i18n/sync-text";
import { db } from "@/lib/db";
import { clients } from "@/lib/db/schema";
import { friendlyErrorLink } from "@/lib/trpc/friendly-error";
import { appRouter } from "@/lib/trpc/routers";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const mocks = vi.hoisted(() => ({
  captureEvent: vi.fn(),
  push: vi.fn(),
}));
vi.mock("@sentry/nextjs", async (orig) => ({
  ...(await orig<typeof import("@sentry/nextjs")>()),
  captureEvent: mocks.captureEvent,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("next/link", async () => {
  const { createElement: h } = await import("react");
  return {
    default: (p: { href: string; children: unknown }) =>
      h("a", { href: p.href }, p.children as never),
  };
});
vi.mock("@/hooks/useModules", async () => {
  const { DEFAULT_ORG_REGION } = await import("@/lib/org/region");
  return {
    useModules: () => ({ region: DEFAULT_ORG_REGION, isPlaceholder: false }),
  };
});
vi.mock("@/providers/trpc-provider", async () => {
  const { createTRPCReact } = await import("@trpc/react-query");
  return { trpc: createTRPCReact() };
});

const SERVICE = "https://cvr.test";
/** Det første kald gennem routeren kan tage over waitFors ene sekund. */
const PATIENCE = { timeout: 20_000 };
let openings = 0;
type Answer = () => Promise<Response>;
const status = (code: number) => async () =>
  new Response("{}", { status: code });
const timeout: Answer = async () => {
  throw new DOMException("timeout", "TimeoutError");
};

describe.skipIf(process.env.TT_DB_TESTS !== "1")(
  "ny kunde uden CVR-tjenesten",
  () => {
    const win = new Window({ url: "https://app.test/dashboard/clients/new" });
    const added: string[] = [];
    let answer: Answer;
    let asked: string[];
    let account: Account;

    beforeAll(() => {
      // Browserens globaler lægges til Nodes egne, så serverdelen beholder
      // Nodes fetch, Request og Response.
      for (const key of Object.getOwnPropertyNames(win)) {
        if (key in globalThis) continue;
        const value = (win as unknown as Record<string, unknown>)[key];
        if (value === undefined) continue;
        Object.defineProperty(globalThis, key, { value, configurable: true });
        added.push(key);
      }
      for (const [key, value] of [
        ["window", win],
        ["document", win.document],
        ["IS_REACT_ACT_ENVIRONMENT", true],
      ] as const) {
        if (added.includes(key)) continue;
        Object.defineProperty(globalThis, key, { value, configurable: true });
        added.push(key);
      }
      win.document.documentElement.lang = "da";
    });
    afterAll(async () => {
      for (const key of added) Reflect.deleteProperty(globalThis, key);
      await win.happyDOM.close();
    });

    beforeEach(async () => {
      vi.stubEnv("CVR_SERVICE_API_KEY", "test-noegle");
      vi.stubEnv("CVR_SERVICE_URL", SERVICE);
      vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.push.mockClear();
      mocks.captureEvent.mockClear();
      asked = [];
      account = await seedAccount("solo");
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input as string, init);
          if (request.url.startsWith("https://app.test/api/trpc")) {
            return fetchRequestHandler({
              endpoint: "/api/trpc",
              req: request,
              router: appRouter,
              createContext: () =>
                ({
                  session: {
                    user: {
                      id: account.userId,
                      email: `${account.userId}@device.test`,
                      name: "Enhed Test",
                    },
                    session: {
                      id: `sess-${account.userId}`,
                      userId: account.userId,
                      activeOrganizationId: account.orgId,
                    },
                  },
                  db,
                  headers: request.headers,
                }) as never,
            });
          }
          asked.push(request.url);
          return answer();
        },
      );
    });

    async function openPage() {
      const { createRoot } = await import("react-dom/client");
      const { trpc } = await import("@/providers/trpc-provider");
      const { default: NewClientPage } = await import(
        "@/app/(app)/dashboard/clients/new/page"
      );
      const options: QueryClientConfig = {
        defaultOptions: { mutations: { networkMode: "always" } },
      };
      const queryClient = new QueryClient(options);
      const trpcClient = trpc.createClient({
        links: [
          friendlyErrorLink(),
          httpBatchLink({
            url: "https://app.test/api/trpc",
            transformer: superjson,
            // Ellers bruger klienten happy-doms egen window.fetch
            fetch: (url, init) => fetch(url, init),
          }),
        ],
      });
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(
          createElement(
            trpc.Provider,
            { client: trpcClient, queryClient } as never,
            createElement(
              QueryClientProvider,
              { client: queryClient },
              createElement(
                NextIntlClientProvider,
                {
                  locale: "da",
                  timeZone: "Europe/Copenhagen",
                  messages: { clients: clientTexts, common: commonTexts },
                } as never,
                createElement(NewClientPage),
              ),
            ),
          ),
        );
      });
      const type = (selector: string, value: string) =>
        act(async () => {
          const field = container.querySelector(selector) as HTMLInputElement;
          Object.getOwnPropertyDescriptor(
            win.HTMLInputElement.prototype,
            "value",
          )?.set?.call(field, value);
          field.dispatchEvent(
            new win.Event("input", { bubbles: true }) as unknown as Event,
          );
        });
      /** Venter på knappen: under et kald er den spærret og hedder noget andet. */
      const click = async (text: string) => {
        const button = await vi.waitFor(
          () =>
            act(async () => {
              const found = [...container.querySelectorAll("button")].find(
                (b) => b.textContent?.trim() === text && !b.disabled,
              );
              if (!found) throw new Error(`Ingen knap: ${text}`);
              return found;
            }),
          PATIENCE,
        );
        await act(async () => button.click());
      };
      return {
        container,
        type,
        click,
        close: async () => {
          await act(async () => root.unmount());
          container.remove();
        },
      };
    }

    it.each<[string, Answer, RegExp, string]>([
      [
        "nøglen afvises (401)",
        status(401),
        /CVR-opslaget virker ikke lige nu\. Prøv igen om lidt, eller udfyld felterne selv\./,
        "CVR service rejected CVR_SERVICE_API_KEY",
      ],
      [
        "tjenesten er nede (503)",
        status(503),
        /CVR-opslaget virker ikke lige nu\. Prøv igen om lidt, eller udfyld felterne selv\./,
        "CVR service failed",
      ],
      [
        "tjenesten svarer ikke i tide",
        timeout,
        /CVR-registret svarer ikke lige nu\. Prøv igen om lidt, eller udfyld felterne selv\./,
        "CVR service failed",
      ],
    ])(
      "%s: kunden skriver selv og opretter",
      async (_, failure, text, alarm) => {
        // Alarmen kommer højst én gang i timen pr. proces
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 2 * 60 * 60_000 * (1 + openings++));
        answer = failure;
        const page = await openPage();
        try {
          await page.type('input[placeholder^="F.eks."]', "39413892");
          await page.click("Søg");
          await vi.waitFor(
            () =>
              act(async () => {
                expect(page.container.textContent).toMatch(text);
              }),
            PATIENCE,
          );
          const url = `${SERVICE}/v1/virksomhed/39413892`;
          expect(asked).toEqual([url]);
          // Brugeren prøver igen. Et nedbrud meldes senest nu, og kun én gang.
          await page.click("Søg");
          await vi.waitFor(
            () =>
              act(async () => {
                expect(asked).toEqual([url, url]);
                const alarms = mocks.captureEvent.mock.calls
                  .map(([event]) => String(event.message))
                  .filter((message) => message.startsWith("CVR"));
                expect(alarms).toEqual([alarm]);
                expect(page.container.textContent).toMatch(text);
              }),
            PATIENCE,
          );

          await page.type('input[name="name"]', "Opdigtet Kunde ApS");
          await page.type('input[name="company"]', "Opdigtet Kunde ApS");
          await page.type('input[name="email"]', "kunde@example.test");
          await page.type('input[name="address"]', "Prøvevej 1");
          await page.type('input[name="postalCode"]', "8000");
          await page.type('input[name="city"]', "Aarhus C");
          await page.type('input[name="cvrNumber"]', "39413892");
          await page.click("Gem kunde");
          await vi.waitFor(
            () =>
              act(async () => {
                expect(mocks.push).toHaveBeenCalledWith("/dashboard/clients");
              }),
            PATIENCE,
          );
          const rows = await db
            .select()
            .from(clients)
            .where(eq(clients.organizationId, account.orgId));
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({
            name: "Opdigtet Kunde ApS",
            company: "Opdigtet Kunde ApS",
            email: "kunde@example.test",
            address: "Prøvevej 1",
            postalCode: "8000",
            city: "Aarhus C",
            cvrNumber: "39413892",
          });
        } finally {
          await page.close();
          vi.useRealTimers();
        }
      },
    );

    it("beskeden er på brugerens sprog", async () => {
      answer = status(401);
      const danish = syncT("integrations.cvr.unavailable", undefined, "da");
      const available = LOCALES.filter((locale) => isAvailableLocale(locale));
      expect(available).toContain("en");
      for (const locale of available) {
        account = await seedAccount("free");
        const error = await webCaller(
          account,
          new Headers({ cookie: `locale=${locale}` }),
        )
          .integrations.cvrSearch({ query: "39413892" })
          .then(
            () => null,
            (e: { code: string; message: string }) => e,
          );
        expect(error?.code).toBe("BAD_GATEWAY");
        expect(error?.message, locale).toBe(
          syncT("integrations.cvr.unavailable", undefined, locale),
        );
        if (locale !== "da") expect(error?.message, locale).not.toBe(danish);
      }
    });
  },
);
