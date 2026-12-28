import { expect, it } from "vitest";
import { idOnlyIntegration } from "./id-only";

const { processEvent } = idOnlyIntegration();

it("feedback beholder teksten uden navn, mail og adgangslink", () => {
  const token = "test-token-000000000000000000000";
  const event = processEvent({
    contexts: {
      feedback: {
        name: "Opdigtet Person",
        contact_email: "opdigtet@example.org",
        message: `Skriv til opdigtet@example.org om /portal/t/${token}`,
        url: `https://timetrack.dk/r/${token}?q=x`,
      },
      trace: { trace_id: "abc", span_id: "def" },
    },
  });
  expect(event.contexts).toEqual({
    feedback: {
      message: "Skriv til [email] om /portal/t/[Filtered]",
      url: "https://timetrack.dk/r/[Filtered]?[Filtered]",
    },
    trace: { trace_id: "abc", span_id: "def" },
  });
});

it("et felt, der ikke kan renses, udelades, og resten sendes", () => {
  const extra: Record<string, unknown> = {};
  extra.self = extra;
  const event = processEvent({
    message: "fejl",
    user: { id: "user-1", email: "opdigtet@example.org" },
    extra,
    tags: { kind: "x" },
  });
  expect(event).toEqual({
    message: "fejl",
    user: { id: "user-1" },
    extra: undefined,
    tags: { kind: "x" },
  });
});
