// @vitest-environment happy-dom
/** AI-indstillingerne: note ved udskiftet model, og aktuelle preset-modeller. */
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { OrgAISettingsCard } from "@/components/autopilot/OrgAISettingsCard";
import { loadMessages } from "@/i18n/messages/load";

const QUERY_DATA: Record<string, unknown> = {};

function trpcProxy(path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get(_t, prop) {
      if (prop === "then") return undefined;
      if (prop === "useQuery") {
        return () => ({ data: QUERY_DATA[path.join(".")], isLoading: false });
      }
      if (prop === "useMutation") {
        return () => ({
          mutate: vi.fn(),
          mutateAsync: vi.fn(),
          isPending: false,
        });
      }
      return trpcProxy([...path, String(prop)]);
    },
    apply: () => trpcProxy(path),
  });
}

vi.mock("@/providers/trpc-provider", () => ({ trpc: trpcProxy() }));
vi.mock("@/components/autopilot/AutopilotSettingsCard", () => ({
  AutopilotSettingsCard: () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/settings/ai",
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let messages: Awaited<ReturnType<typeof loadMessages>>;
let root: Root;
let container: HTMLElement;

beforeAll(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  messages = await loadMessages("da");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  for (const key of Object.keys(QUERY_DATA)) delete QUERY_DATA[key];
});

async function render(element: ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <NextIntlClientProvider
        locale="da"
        messages={messages}
        timeZone="Europe/Copenhagen"
      >
        {element}
      </NextIntlClientProvider>,
    ),
  );
}

async function renderPage(saved: {
  aiProvider: string;
  aiModel: string | null;
  aiApiUrl: string | null;
}) {
  QUERY_DATA["user.getAISettings"] = { ...saved, hasCustomApiKey: true };
  const Page = (await import("@/app/(app)/dashboard/settings/ai/page")).default;
  await render(<Page />);
}

const modelInput = () =>
  [...container.querySelectorAll("input")].find(
    (input) => input.type === "text" && input.value !== "",
  )?.value;

describe("note ved udskiftet model", () => {
  it("vises for en gemt model, udbyderen lukker", async () => {
    await renderPage({
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      aiApiUrl: null,
    });
    expect(container.textContent).toContain("gpt-6-luna i stedet");
    // Den gemte værdi står uændret i feltet
    expect(modelInput()).toBe("gpt-4o-mini");
  });

  it("vises ikke for samme navn på eget endpoint", async () => {
    await renderPage({
      aiProvider: "custom",
      aiModel: "gpt-4o-mini",
      aiApiUrl: "https://proxy.example.com/v1",
    });
    expect(container.textContent).not.toContain("gpt-6-luna i stedet");
  });

  it("vises på organisationens indstilling", async () => {
    QUERY_DATA["autopilot.getOrgAISettings"] = {
      orgId: "org1",
      canEdit: true,
      dataConsent: true,
      provider: "anthropic",
      model: "claude-sonnet-4-5-20250929",
      baseUrl: null,
      hasApiKey: true,
      providers: ["openai", "anthropic"],
      defaultModels: { openai: "gpt-6-luna", anthropic: "claude-haiku-5-5" },
    };
    await render(<OrgAISettingsCard />);
    expect(container.textContent).toContain("claude-sonnet-5-6 i stedet");
  });
});

describe("preset-modeller", () => {
  it.each([
    ["Anthropic", "claude-sonnet-5-6"],
    ["OpenAI", "gpt-6-luna"],
  ])("%s udfylder %s", async (label, model) => {
    await renderPage({ aiProvider: "custom", aiModel: null, aiApiUrl: null });
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith(label),
    );
    await act(async () => button?.click());
    expect(modelInput()).toBe(model);
  });
});
