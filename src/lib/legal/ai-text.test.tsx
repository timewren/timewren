/** The legal pages may only promise what the AI features do. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = (name: string) =>
  readFileSync(`src/app/(marketing)/${name}/page.tsx`, "utf8").replace(
    /\s+/g,
    " ",
  );

describe("AI in the TimeTrack legal pages", () => {
  it.each(["gdpr", "privacy", "terms", "tillid"])(
    "%s names no fixed provider and does not exclude emails",
    (name) => {
      expect(page(name)).not.toMatch(
        /drevet af OpenAI|egen OpenAI|OpenAIs API|(private|personlige) beskeder/,
      );
    },
  );

  it.each(["gdpr", "privacy"])("%s says that emails are sent", (name) => {
    expect(page(name)).toMatch(/mailens emne, indhold og afsender/);
    expect(page(name)).toMatch(/AI-udbyder, du (selv )?(har valgt|vælger)/);
  });

  // customer-matcher.ts sends company names and domains, not full addresses
  it("privacy says that client email domains are sent", () => {
    expect(page("privacy")).toContain("kunders maildomæner og firmanavne");
  });
});

describe("AI in the TimeWren legal pages", () => {
  const facts = {
    en: /subject, content and sender/,
    da: /emne, indhold og afsender/,
    de: /Betreff, Inhalt und Absender/,
    es: /asunto, contenido y remitente/,
  };
  const domains = {
    en: "clients' email domains and company names",
    da: "kunders maildomæner og firmanavne",
    de: "E-Mail-Domains und Firmennamen von Kunden",
    es: "dominios de correo y nombres de empresa de clientes",
  };
  it.each(Object.entries(facts))("%s", (language, sent) => {
    const { legal } = JSON.parse(
      readFileSync(`src/i18n/timewren-site/${language}.json`, "utf8"),
    );
    const text = JSON.stringify([legal.privacy, legal.terms ?? ""]);
    expect(text).toMatch(sent);
    expect(text).toContain(domains[language as keyof typeof domains]);
    expect(text).not.toMatch(
      /personal messages|personlige beskeder|persönliche Nachrichten|mensajes personales/,
    );
  });
});
