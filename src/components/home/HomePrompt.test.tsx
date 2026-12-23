// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const api = vi.hoisted(() => ({
  clients: [] as Array<{ id: string; name: string }>,
  projects: [] as Array<{
    id: string;
    name: string;
    clientId: string | null;
    status: string;
    createdAt?: Date;
  }>,
  createClient: vi.fn(),
  createProject: vi.fn(),
  createEntry: vi.fn(),
}));

vi.mock("@/providers/trpc-provider", () => {
  const make = (path: string[]): object =>
    new Proxy(() => {}, {
      get: (_t, prop: string) => {
        const key = path.join(".");
        if (prop === "useQuery") {
          return () => ({
            data:
              key === "clients.list"
                ? api.clients
                : key === "projects.list"
                  ? api.projects
                  : undefined,
            isLoading: false,
          });
        }
        if (prop === "useMutation") {
          return () => ({
            mutateAsync:
              key === "clients.create"
                ? api.createClient
                : key === "projects.create"
                  ? api.createProject
                  : vi.fn(),
            isPending: false,
          });
        }
        if (prop === "useUtils") return () => make(["utils"]);
        if (prop === "invalidate") return async () => {};
        return make([...path, prop]);
      },
    });
  return { trpc: make([]) };
});

// Gem går direkte gennem createOrQueue: fang den post, der sendes.
vi.mock("@/stores/offlineQueueStore", () => ({
  createOrQueue: async (entry: unknown) => {
    api.createEntry(entry);
    return { kind: "created", result: {} };
  },
}));
vi.mock("@/hooks/useLocalDictation", () => ({
  useLocalDictation: () => ({ status: "unavailable", listening: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const { HomePrompt } = await import("./HomePrompt");
const messages = await loadMessages("da");

describe("HomePrompt: første registrering på én skærm", () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    api.createClient.mockReset();
    api.createProject.mockReset();
    api.createEntry.mockReset();
    api.projects = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function render(prefill?: string) {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <HomePrompt
            showClients
            showProjects
            showKlippekort={false}
            prefill={prefill}
          />
        </NextIntlClientProvider>,
      ),
    );
  }

  async function write(text: string) {
    const input = host.querySelector<HTMLInputElement>(
      'input[name="freetext"]',
    );
    if (!input) throw new Error("prompt missing");
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    return input;
  }

  const saveButton = () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.startsWith("Gem"),
    );

  it("tiden fra en beregner er et forslag, som brugeren selv gemmer", async () => {
    api.clients = [];
    await render("1 t 45 min");
    const input = host.querySelector<HTMLInputElement>(
      'input[name="freetext"]',
    );
    expect(input?.value).toBe("1 t 45 min ");
    expect(host.textContent).toContain("Tiden kommer fra beregneren");
    expect(api.createEntry).not.toHaveBeenCalled();

    await write("1 t 45 min opkald");
    await act(async () => saveButton()?.click());
    expect(api.createEntry).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ hours: 1.75 }),
    );
  });

  it("uden beregner er feltet tomt og uden ekstra tekst", async () => {
    await render();
    expect(
      host.querySelector<HTMLInputElement>('input[name="freetext"]')?.value,
    ).toBe("");
    expect(host.textContent).not.toContain("beregneren");
  });

  it("opretter kunden fra teksten og gemmer tiden på den", async () => {
    api.clients = [];
    api.createClient.mockResolvedValue({ id: "k-ny", name: "Bager Hansen" });
    await render();
    await write("2 t logo til Bager Hansen");
    expect(host.textContent).toContain("Ny kunde: Bager Hansen oprettes");
    // Ingen modstridende eller overflødige hints, når kunden oprettes
    expect(host.textContent).not.toContain("intern tid");
    expect(host.textContent).not.toContain("AI-nøgle");
    await act(async () => saveButton()?.click());
    expect(api.createClient).toHaveBeenCalledWith({ name: "Bager Hansen" });
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: "k-ny",
        hours: 2,
        description: "Logo",
      }),
    );
  });

  it("gemmer ingen tid, når kunden ikke kan oprettes", async () => {
    api.clients = [];
    api.createClient.mockRejectedValue(new Error("Gratis-grænsen er nået"));
    await render();
    await write("2 t logo til Bager Hansen");
    await act(async () => saveButton()?.click());
    expect(api.createEntry).not.toHaveBeenCalled();
  });

  it("gemmer som intern tid uden kunde, når kontoen ingen kunder har", async () => {
    api.clients = [];
    await render();
    await write("2 t skitser");
    expect(host.textContent).not.toContain("Kunne ikke finde");
    await act(async () => saveButton()?.click());
    expect(api.createClient).not.toHaveBeenCalled();
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: undefined, hours: 2 }),
    );
  });

  it("opretter ikke kunden, når brugeren fortryder", async () => {
    api.clients = [];
    await render();
    await write("2 t logo til Bager Hansen");
    const drop = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Opret ikke",
    );
    await act(async () => drop?.click());
    expect(host.textContent).not.toContain("Ny kunde:");
    await act(async () => saveButton()?.click());
    expect(api.createClient).not.toHaveBeenCalled();
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: undefined }),
    );
  });

  async function type(input: HTMLInputElement, text: string) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  const fieldByLabel = (label: string) => {
    const el = [...host.querySelectorAll("label")].find((l) =>
      l.textContent?.startsWith(label),
    );
    const id = el?.getAttribute("for");
    const input = id
      ? host.querySelector<HTMLInputElement>(`[id="${id}"]`)
      : null;
    if (!input) throw new Error(`field ${label} missing`);
    return input;
  };

  it("genbruger den nye kunde, når tidsposten fejler og der gemmes igen", async () => {
    api.clients = [];
    api.createClient.mockResolvedValue({ id: "k-ny", name: "Bager Hansen" });
    api.createEntry.mockImplementationOnce(() => {
      throw new Error("Serveren afviste posten");
    });
    await render();
    await write("2 t logo til Bager Hansen");
    await act(async () => saveButton()?.click());
    await act(async () => saveButton()?.click());
    expect(api.createClient).toHaveBeenCalledTimes(1);
    expect(api.createEntry).toHaveBeenCalledTimes(2);
    expect(api.createEntry).toHaveBeenLastCalledWith(
      expect.objectContaining({ clientId: "k-ny" }),
    );
  });

  it("beholder kundenavnet i beskrivelsen, når kunden ikke oprettes", async () => {
    api.clients = [];
    await render();
    await write("2 t logo til Bager Hansen");
    expect(fieldByLabel("Beskrivelse").value).toBe("Logo");
    const drop = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Opret ikke",
    );
    await act(async () => drop?.click());
    expect(fieldByLabel("Beskrivelse").value).toBe("Logo til Bager Hansen");
    await act(async () => saveButton()?.click());
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Logo til Bager Hansen" }),
    );
  });

  it("opretter et nyt projekt på kunden i samme felt og knytter tiden til det", async () => {
    api.clients = [{ id: "k1", name: "Acme" }];
    api.projects = [
      { id: "p1", name: "Hjemmeside", clientId: "k1", status: "active" },
    ];
    api.createProject.mockResolvedValue({ id: "p-ny", name: "Kampagne" });
    await render();
    await write("2 t skitser til Acme");
    await type(fieldByLabel("Projekt"), "Kampagne");
    expect(host.textContent).toContain("Nyt projekt: Kampagne oprettes");
    await act(async () => saveButton()?.click());
    expect(api.createProject).toHaveBeenCalledWith({
      name: "Kampagne",
      clientId: "k1",
    });
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "k1", projectId: "p-ny", hours: 2 }),
    );
  });

  it("vælger et eksisterende projekt ved navn uden at oprette et nyt", async () => {
    api.clients = [{ id: "k1", name: "Acme" }];
    api.projects = [
      { id: "p1", name: "Hjemmeside", clientId: "k1", status: "active" },
    ];
    await render();
    await write("2 t skitser til Acme");
    await type(fieldByLabel("Projekt"), "hjemmeside");
    expect(host.textContent).not.toContain("Nyt projekt:");
    await act(async () => saveButton()?.click());
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "k1", projectId: "p1" }),
    );
  });

  it("kræver et valg, når to projekter har samme navn, og gemmer det valgte id", async () => {
    api.clients = [{ id: "k1", name: "Acme" }];
    api.projects = [
      {
        id: "p-gammel",
        name: "Support",
        clientId: "k1",
        status: "active",
        createdAt: new Date("2026-03-02T10:00:00Z"),
      },
      {
        id: "p-ny",
        name: "SUPPORT",
        clientId: "k1",
        status: "active",
        createdAt: new Date("2026-11-20T10:00:00Z"),
      },
    ];
    await render();
    await write("2 t skitser til Acme");
    await type(fieldByLabel("Projekt"), "support");
    expect(host.textContent).not.toContain("Nyt projekt:");
    // Ingen lydløs gæt: Gem venter på et valg
    expect(saveButton()?.disabled).toBe(true);
    await act(async () => saveButton()?.click());
    expect(api.createEntry).not.toHaveBeenCalled();

    const pick = fieldByLabel(
      "Flere projekter hedder",
    ) as unknown as HTMLSelectElement;
    expect(
      [...pick.options].filter((o) => o.value).map((o) => o.value),
    ).toEqual(["p-gammel", "p-ny"]);
    await act(async () => {
      pick.value = "p-ny";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(saveButton()?.disabled).toBe(false);
    await act(async () => saveButton()?.click());
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "k1", projectId: "p-ny" }),
    );
  });

  it("beholder det valgte projekt, når listen hentes igen, og gemmer aldrig på et andet", async () => {
    api.clients = [{ id: "k1", name: "Acme" }];
    const support = (id: string, name = "Support") => ({
      id,
      name,
      clientId: "k1",
      status: "active",
      createdAt: new Date("2026-03-02T10:00:00Z"),
    });
    api.projects = [support("p-a"), support("p-b")];
    await render();
    await write("2 t skitser til Acme");
    await type(fieldByLabel("Projekt"), "support");
    const pick = fieldByLabel(
      "Flere projekter hedder",
    ) as unknown as HTMLSelectElement;
    await act(async () => {
      pick.value = "p-b";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(saveButton()?.disabled).toBe(false);

    // B omdøbes i en anden fane, og Hjem henter projects.list igen
    api.projects = [support("p-a"), support("p-b", "Support 2027")];
    await render();

    expect(saveButton()?.disabled).toBe(true);
    expect(host.textContent).toContain("Det valgte projekt er ændret");
    await act(async () => saveButton()?.click());
    expect(api.createEntry).not.toHaveBeenCalled();
    expect(api.createProject).not.toHaveBeenCalled();

    // Et nyt, bevidst valg låser op igen
    const again = fieldByLabel(
      "Det valgte projekt er ændret",
    ) as unknown as HTMLSelectElement;
    await act(async () => {
      again.value = "p-a";
      again.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => saveButton()?.click());
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p-a" }),
    );
  });

  it("beder om at rette projektfeltet, når det valgte projekt og navnet er væk", async () => {
    api.clients = [{ id: "k1", name: "Acme" }];
    const support = (id: string, name = "Support", status = "active") => ({
      id,
      name,
      clientId: "k1",
      status,
      createdAt: new Date("2026-03-02T10:00:00Z"),
    });
    api.projects = [support("p-a"), support("p-b")];
    await render();
    await write("2 t skitser til Acme");
    await type(fieldByLabel("Projekt"), "support");
    const pick = fieldByLabel(
      "Flere projekter hedder",
    ) as unknown as HTMLSelectElement;
    await act(async () => {
      pick.value = "p-b";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });

    // A arkiveres og B omdøbes, før listen hentes igen: intet matcher
    api.projects = [
      support("p-a", "Support", "archived"),
      support("p-b", "Support 2027"),
    ];
    await render();

    expect(saveButton()?.disabled).toBe(true);
    expect(host.textContent).toContain("Ret eller ryd projektfeltet");
    expect(host.querySelector("select")).toBeNull();
    await act(async () => saveButton()?.click());
    expect(api.createEntry).not.toHaveBeenCalled();
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it("viser forskellige valgmuligheder for projekter med samme navn og dato", async () => {
    api.clients = [{ id: "k1", name: "Acme" }];
    const support = (id: string) => ({
      id,
      name: "Support",
      clientId: "k1",
      status: "active",
      createdAt: new Date("2026-03-02T10:00:00Z"),
    });
    api.projects = [
      support("a1b2c3d4-0000-4000-8000-000000000001"),
      support("a1b2c3d4-0000-4000-8000-000000000002"),
    ];
    await render();
    await write("2 t skitser til Acme");
    await type(fieldByLabel("Projekt"), "support");
    const pick = fieldByLabel(
      "Flere projekter hedder",
    ) as unknown as HTMLSelectElement;
    const labels = [...pick.options]
      .filter((o) => o.value)
      .map((o) => o.textContent);
    expect(new Set(labels).size).toBe(2);
  });

  it("opretter først kunden og så projektet på den nye kunde", async () => {
    api.clients = [];
    api.createClient.mockResolvedValue({ id: "k-ny", name: "Bager Hansen" });
    api.createProject.mockResolvedValue({ id: "p-ny", name: "Logo" });
    await render();
    await write("2 t skitser til Bager Hansen");
    await type(fieldByLabel("Projekt"), "Logo");
    await act(async () => saveButton()?.click());
    expect(api.createProject).toHaveBeenCalledWith({
      name: "Logo",
      clientId: "k-ny",
    });
    expect(api.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "k-ny", projectId: "p-ny" }),
    );
  });

  it("kræver stadig en kunde, når kontoen allerede har kunder", async () => {
    api.clients = [{ id: "k1", name: "Acme" }];
    await render();
    await write("2 t skitser");
    expect(saveButton()?.disabled).toBe(true);
  });
});
