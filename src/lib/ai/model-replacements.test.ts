import { describe, expect, it, vi } from "vitest";
import { type AIConfig, createAIClient, DEFAULT_MODELS } from "./provider";

function fakeFetch(body: unknown) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json(body),
  );
}

const openAIResponse = {
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1,
  model: "m",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: '{"ok":true}' },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
};

const anthropicResponse = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-haiku-5-5",
  content: [{ type: "text", text: '{"ok":true}' }],
  stop_reason: "end_turn",
  usage: { input_tokens: 12, output_tokens: 3 },
};

const request = {
  system: "Svar som JSON",
  messages: [{ role: "user" as const, content: "Fiktiv opgave" }],
  json: true,
  temperature: 0.3,
  maxTokens: 100,
};

async function send(
  config: Pick<AIConfig, "provider" | "model" | "baseUrl">,
  response: unknown,
  engine: "ai-sdk" | "openai-legacy" = "ai-sdk",
) {
  const fetch = fakeFetch(response);
  const ai = createAIClient(
    { ...config, apiKey: "fixture-not-a-secret", source: "user" },
    { fetch, engine },
  );
  const result = await ai.complete(request);
  const [url, init] = fetch.mock.calls[0];
  return {
    ai,
    result,
    url: String(url),
    body: JSON.parse(String(init?.body)),
  };
}

describe("gemte modeller, der er lukket, erstattes ved kaldet", () => {
  it.each([
    "gpt-4o-mini",
    "gpt-4o-mini-2024-07-18",
    "gpt-4o",
    "gpt-4o-2024-11-20",
    "gpt-4o-2024-05-13",
    "gpt-4.1-nano",
    "gpt-4-turbo",
    "gpt-4",
    "gpt-3.5-turbo",
  ])("OpenAI: %s kalder gpt-6-luna", async (model) => {
    const { ai, result, body } = await send(
      { provider: "openai", model, baseUrl: null },
      openAIResponse,
    );
    expect(body).toMatchObject({
      model: "gpt-6-luna",
      reasoning_effort: "none",
    });
    expect(ai.model).toBe("gpt-6-luna");
    expect(result.model).toBe("gpt-6-luna");
  });

  it.each(["ai-sdk", "openai-legacy"] as const)(
    "OpenAIs egen adresse gemt som andet endpoint (%s)",
    async (engine) => {
      const { result, url, body } = await send(
        {
          provider: "openai-compatible",
          model: "gpt-4o-mini",
          baseUrl: "https://api.openai.com/v1/",
        },
        openAIResponse,
        engine,
      );
      expect(url).toBe("https://api.openai.com/v1/chat/completions");
      expect(body).toMatchObject({
        model: "gpt-6-luna",
        reasoning_effort: "none",
        max_completion_tokens: 100,
      });
      expect(result.provider).toBe("openai-compatible");
    },
  );

  it.each([
    "http://localhost:11434/v1/",
    "https://proxy.example.com/v1",
    "https://api.openai.com.example.com/v1",
  ])("samme navn på %s røres ikke", async (baseUrl) => {
    const { body } = await send(
      { provider: "openai-compatible", model: "gpt-4o-mini", baseUrl },
      openAIResponse,
    );
    expect(body.model).toBe("gpt-4o-mini");
  });

  it.each([
    "claude-sonnet-4-5-20250929",
    "claude-sonnet-4-5",
    "claude-sonnet-4-0",
    "claude-sonnet-4-20250514",
    "claude-3-7-sonnet-latest",
    "claude-3-7-sonnet-20250219",
    "claude-3-5-sonnet-latest",
    "claude-3-5-sonnet-20240620",
    "claude-3-5-sonnet-20241022",
    "claude-3-sonnet-20240229",
  ])(
    "gemt %s kalder claude-sonnet-5-6 med plads til tænkning",
    async (model) => {
      const content = [
        { type: "thinking", thinking: "", signature: "fixture" },
        { type: "text", text: '{"ok":true}' },
      ];
      const { ai, result, url, body } = await send(
        {
          provider: "openai-compatible",
          model,
          baseUrl: "https://api.anthropic.com/v1/",
        },
        { ...anthropicResponse, model: "claude-sonnet-5-6", content },
      );
      expect(url).toBe("https://api.anthropic.com/v1/messages");
      expect(body.model).toBe("claude-sonnet-5-6");
      expect(ai.model).toBe("claude-sonnet-5-6");
      // Sonnet 5.6 afviser thinking: disabled og temperature med 400
      expect(body).not.toHaveProperty("thinking");
      expect(body).not.toHaveProperty("temperature");
      expect(body.output_config).toEqual({ effort: "low" });
      // Tænkningen tæller med i max_tokens
      expect(body.max_tokens).toBe(100 + 1024);
      expect(result.text).toBe('{"ok":true}');
    },
  );

  it.each(["claude-haiku-5-5"])(
    "Anthropic-presettet (%s) rammer Messages API uden temperature",
    async (model) => {
      const { result, url, body } = await send(
        {
          provider: "openai-compatible",
          model,
          baseUrl: "https://api.anthropic.com/v1/",
        },
        anthropicResponse,
      );
      expect(url).toBe("https://api.anthropic.com/v1/messages");
      expect(body.model).toBe("claude-haiku-5-5");
      expect(body.thinking).toEqual({ type: "disabled" });
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("response_format");
      expect(body.max_tokens).toBe(100);
      expect(result.text).toBe('{"ok":true}');
    },
  );

  it.each([
    "claude-3-5-haiku-latest",
    "claude-3-5-haiku-20241022",
    "claude-3-haiku-20240307",
  ])("Anthropic: %s kalder claude-haiku-5-5", async (model) => {
    const { body } = await send(
      { provider: "anthropic", model, baseUrl: null },
      anthropicResponse,
    );
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.max_tokens).toBe(100);
  });

  it.each([
    "claude-opus-4-5",
    "claude-opus-4-5-20251101",
    "claude-3-opus-20240229",
  ])("Anthropic: %s kalder claude-opus-4-8", async (model) => {
    const { body } = await send(
      { provider: "anthropic", model, baseUrl: null },
      anthropicResponse,
    );
    expect(body.model).toBe("claude-opus-4-8");
    expect(body).not.toHaveProperty("temperature");
    // Uden thinking-felt tænker Opus 4.8 ikke, så de små tokenlofter holder
    expect(body).not.toHaveProperty("thinking");
  });

  it("JSON pakket i en kodeblok fra Anthropic afvises ikke", async () => {
    const text = '```json\n{"ok":true}\n```';
    const { result } = await send(
      { provider: "anthropic", model: "claude-haiku-5-5", baseUrl: null },
      { ...anthropicResponse, content: [{ type: "text", text }] },
    );
    expect(result.text).toBe(text);
  });

  it("et selvvalgt aktivt Claude-navn ændres ikke", async () => {
    const { body } = await send(
      { provider: "anthropic", model: "claude-sonnet-5-6", baseUrl: null },
      anthropicResponse,
    );
    expect(body.model).toBe("claude-sonnet-5-6");
    expect(body).not.toHaveProperty("thinking");
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.max_tokens).toBe(100 + 1024);
  });

  it("standardmodellen for Anthropic er aktuel", () => {
    expect(DEFAULT_MODELS.anthropic).toBe("claude-haiku-5-5");
  });
});
