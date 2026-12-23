/** Privatlivsteksten på AI-siden må kun love det, koden gør. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = "src/i18n/messages";
const text = (language: string): string =>
  JSON.parse(readFileSync(`${root}/${language}/settingsAi.json`, "utf8"))
    .privacyText;
const languages = readdirSync(root).filter((name) =>
  statSync(`${root}/${name}`).isDirectory(),
);

describe("privacyText på AI-indstillingerne", () => {
  it.each(languages)("%s nævner ingen fast udbyder", (language) => {
    expect(text(language)).not.toMatch(/OpenAI|Anthropic|Mistral/i);
  });

  // Hele sætningen om lagring: enkeltord som "indhold" står også i
  // sætningen om, hvad der sendes, og ville skjule, at løftet var væk.
  it.each([
    [
      "da",
      /slettes/i,
      [
        "Synkroniserede e-mails gemmes med emne, afsender, modtagere, indhold og vedhæftede filer eller oplysninger om dem, også efter at opgaven er oprettet.",
        "gemmes som opgavens beskrivelse",
        "vedhæftede filer på op til 10 MB gemmes på opgaven",
        "AI-loggen gemmer bl.a. emne, afsender, titler",
        "prioritet, deadline og estimat",
        "gennemsnitlige tidsforbrug",
        "vinduestitler",
        "op til 50 kunders maildomæner og firmanavne",
      ],
    ],
    [
      "en",
      /deleted/i,
      [
        "Synced emails are stored with subject, sender, recipients, body and attachments or details about them, also after the task has been created.",
        "saved as the task description",
        "attachments of up to 10 MB are saved on the task",
        "The AI log keeps, among other things, subject, sender, titles",
        "priority, deadline and estimate",
        "average time spent",
        "window titles",
        "email domains and company names of up to 50 clients",
      ],
    ],
  ] as const)("%s siger, hvad der gemmes og sendes", (language, old, facts) => {
    expect(text(language)).not.toMatch(old);
    for (const fact of facts) expect(text(language)).toContain(fact);
  });
});
