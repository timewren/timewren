import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import da from "../messages/da/integrations.json";
import en from "../messages/en/integrations.json";

const KEYS = [
  "importedFromEconomic",
  "importedFromEconomicSkipped",
  "importedFromBilly",
  "importedFromBillySkipped",
  "importedFromDinero",
] as const;

describe.each([
  ["da", da, "1 kunde importeret", "2 kunder importeret"],
  ["en", en, "1 client imported", "2 clients imported"],
] as const)("imported clients in %s", (locale, messages, one, many) => {
  it.each(KEYS)("%s", (key) => {
    const { m } = messages.sync;
    const t = createTranslator({ locale, messages: m as typeof da.sync.m });
    expect(t(key, { imported: 1, skipped: 3 })).toContain(one);
    expect(t(key, { imported: 2, skipped: 3 })).toContain(many);
  });
});
