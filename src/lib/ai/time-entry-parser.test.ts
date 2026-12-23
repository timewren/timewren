import { describe, expect, it, vi } from "vitest";
import { type AIChatRequest, type AIClient, createAIClient } from "./provider";
import { parseTimeEntryWithAI } from "./time-entry-parser";

// client.ts åbner en DB-forbindelse ved import; klienten injiceres i testene
vi.mock("./client", () => ({ getAIClient: vi.fn() }));

function fakeClient(content: string | null) {
  const create = vi.fn(async (_req: AIChatRequest) => ({
    text: content ?? "",
    model: "odin-2",
    provider: "openai" as const,
    usage: { inputTokens: 1, outputTokens: 1 },
    latencyMs: 1,
  }));
  const client: AIClient = {
    provider: "openai",
    model: "odin-2",
    source: "user",
    complete: create,
  };
  return {
    create,
    getClient: async () => client,
  };
}

const clients = [
  { id: "uuid-karen", name: "Karen Jensen" },
  { id: "uuid-hansen", name: "Hansen Byg ApS" },
];
const projects = [
  { id: "uuid-web", name: "Ny hjemmeside", clientId: "uuid-hansen" },
];

describe("parseTimeEntryWithAI", () => {
  it("henter fiktiv tidsregistrering gennem Luna-adapteren uden netværk", async () => {
    const fetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        Response.json({
          id: "chatcmpl-fixture",
          object: "chat.completion",
          created: 1,
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  hours: 0.75,
                  client: "k1",
                  project: "p1",
                  description: "Test af prototypen",
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
        }),
    );
    const actual = createAIClient(
      {
        provider: "openai",
        model: "gpt-6-luna",
        source: "user",
        apiKey: "fixture-not-a-secret",
        baseUrl: null,
      },
      { fetch, engine: "ai-sdk" },
    );
    const result = await parseTimeEntryWithAI({
      userId: "synthetic-user",
      text: "45 minutter til test af prototypen hos Kunde Alfa",
      today: "2026-12-21",
      clients: [{ id: "synthetic-client-id", name: "Kunde Alfa" }],
      projects: [
        {
          id: "synthetic-project-id",
          name: "Projekt Alfa",
          clientId: "synthetic-client-id",
        },
      ],
      getClient: async () => actual,
    });
    expect(result.model).toBe("gpt-6-luna");
    expect(result.suggestion).toMatchObject({
      hours: 0.75,
      clientId: "synthetic-client-id",
      projectId: "synthetic-project-id",
    });
    const body = String(fetch.mock.calls[0][1]?.body);
    expect(body).not.toContain("synthetic-client-id");
    expect(body).not.toContain("synthetic-project-id");
    expect(JSON.parse(body)).toMatchObject({
      reasoning_effort: "none",
      max_completion_tokens: 300,
    });
  });

  it("sender kun tekst, dato og navne under korte nøgler — ingen id'er", async () => {
    const { create, getClient } = fakeClient(
      JSON.stringify({ hours: 0.25, client: "k1", description: "Opkald" }),
    );
    await parseTimeEntryWithAI({
      userId: "u1",
      text: "ringede til karen",
      today: "2026-10-01",
      clients,
      projects,
      getClient,
    });
    const body = create.mock.calls[0][0];
    const prompt = JSON.stringify(body.messages) + (body.system ?? "");
    expect(prompt).toContain("k1: Karen Jensen");
    expect(prompt).toContain("p1: Ny hjemmeside (klient k2)");
    expect(prompt).toContain("ringede til karen");
    expect(prompt).not.toContain("uuid-");
    expect(body.json).toBe(true);
  });

  it("oversætter nøgler til id'er", async () => {
    const { getClient } = fakeClient(
      JSON.stringify({
        hours: 1.5,
        date: "2026-09-30",
        client: "k2",
        project: "p1",
        billable: false,
        description: "Møde",
      }),
    );
    const { suggestion, model } = await parseTimeEntryWithAI({
      userId: "u1",
      text: "x",
      today: "2026-10-01",
      clients,
      projects,
      getClient,
    });
    expect(model).toBe("odin-2");
    expect(suggestion).toEqual({
      hours: 1.5,
      date: "2026-09-30",
      startTime: null,
      endTime: null,
      clientId: "uuid-hansen",
      projectId: "uuid-web",
      isBillable: false,
      description: "Møde",
    });
  });

  it("ukendte nøgler og ugyldige felter bliver null", async () => {
    const { getClient } = fakeClient(
      JSON.stringify({
        hours: -2,
        date: "2026-13-45",
        startTime: "25:00",
        client: "k99",
        project: "uuid-web",
        description: "Noget",
      }),
    );
    const { suggestion } = await parseTimeEntryWithAI({
      userId: "u1",
      text: "x",
      today: "2026-10-01",
      clients,
      projects,
      getClient,
    });
    expect(suggestion.hours).toBeNull();
    expect(suggestion.date).toBeNull();
    expect(suggestion.startTime).toBeNull();
    expect(suggestion.clientId).toBeNull();
    expect(suggestion.projectId).toBeNull();
  });

  it("projektets klient vinder over en klient, der ikke hører til", async () => {
    const { getClient } = fakeClient(
      JSON.stringify({ hours: 1, client: "k1", project: "p1" }),
    );
    const { suggestion } = await parseTimeEntryWithAI({
      userId: "u1",
      text: "x",
      today: "2026-10-01",
      clients,
      projects,
      getClient,
    });
    expect(suggestion.clientId).toBe("uuid-hansen");
  });

  it("kaster ved ugyldig JSON", async () => {
    const { getClient } = fakeClient("ikke json");
    await expect(
      parseTimeEntryWithAI({
        userId: "u1",
        text: "x",
        today: "2026-10-01",
        clients,
        projects,
        getClient,
      }),
    ).rejects.toThrow("gyldig JSON");
  });
});
