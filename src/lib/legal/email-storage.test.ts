import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LEGAL_LAST_UPDATED,
  MAIL_CORRECTED_ON,
} from "@/lib/brands/timewren-site-copy";

/**
 * Resend sender vores mails fra Irland, men gemmer dem i USA, også indholdet,
 * uanset hvilken region der sendes fra: https://resend.com/security/gdpr (læst
 * 30/12-2026). Siderne sagde før kun "Resends EU-region i Irland".
 */
const ROOTS = [
  "README.md",
  "content",
  "docs/launch",
  "docs/brand/forside.html",
  "docs/brand/heroes.html",
  "docs/cloud-vs-selvhost.md",
  "docs/SIKKERHED.md",
  "src/app/(marketing)",
  "src/app/(timewren)",
  "src/components/marketing",
  "src/components/timewren-site",
  "src/components/instance-pages",
  "src/components/email",
  "src/app/llms.txt",
  "src/content",
  "src/i18n",
  "src/lib/brands",
  "src/lib/legal",
  "src/lib/marketing",
  "src/lib/timewren-guides",
];
// Nogle af mapperne findes ikke i den offentlige kode.
const files = (path: string): string[] => {
  const full = join(process.cwd(), path);
  if (!existsSync(full)) return [];
  if (statSync(full).isFile()) return [path];
  return readdirSync(full, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => /\.(json|tsx?|mdx?|html)$/.test(file))
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .map((file) => file.slice(process.cwd().length + 1));
};
const read = (file: string) =>
  readFileSync(join(process.cwd(), file), "utf8")
    // Lanceringstekstens liste over sætninger, der ikke må bruges.
    .replace(/^\*\*Never write:\*\*.*$/m, "")
    // Om Mistral, som brugeren selv vælger.
    .replace("console.mistral.ai. Data is processed in the EU.", "")
    .replace(/\s+/g, " ");
/** De gamle påstande i en tekst. Punktummet i "Inc." slutter ikke en sætning. */
const wrongIn = (text: string) =>
  WRONG.flatMap(
    (pattern) => pattern.exec(text.replace(/\bInc\./g, "Inc"))?.[0] ?? [],
  );

/** Påstande, der ikke passer, på de fire sprog siderne findes på. */
const WRONG = [
  // "Resends EU-region", "Resend's EU region", "Resend, EU region", "Región de la UE de Resend"
  /Resend[^.|]{0,80}\bEU[- ]region/i,
  /EU[- ]region[^.|]{0,40}(Resend|e-?mail)/i,
  /Regi[oó]n de la UE[^.|]{0,40}Resend|Resend[^.|]{0,80}regi[oó]n de la UE/i,
  // Aftaleparten er Plus Five Five, Inc.
  /Resend, Inc \(/,
  // Login med link sendes med Resend.
  /kræver ingen amerikansk udbyder/i,
  /\b(e-?)?(mails?|correos)\b[^.|]{0,60}\b(gemmes|opbevares|ligger|bliver|stored|stays?|kept|liegen|almacenan)\b[^.|]{0,30}\b(i EU|in the EU|in der EU|en la UE|Irland|Ireland|Irlanda)\b/i,
  /E-Mails[^.|]{0,60}\b(in der EU|in Irland) gespeichert/i,
  /\b(alle|all|todos los|sämtliche) (dine |jeres |your |your own |Ihre |deine |sus |tus )?(data|daten|datos)[^.|]{0,40}\b(i EU|in the EU|in der EU|en la UE)\b/i,
  /<b>Data i EU|[.>] ?Data i EU\./,
  /stores your data in the EU/i,
  // Omskrivninger. Database, filer og backup ligger i EU, og det må der stå.
  /(?<!base,? filer og |og backup |og |databasen )\bdata (ligger |bliver |er )?i EU\b(?! og USA)/i,
  /\b(data|daten|datos)\b[^.|]{0,20}\b(forlader (aldrig|ikke)|never leaves?|verlassen|nunca salen)\b[^.|]{0,12}\b(EU|UE)\b/i,
  /\bResend\b[^.|]{0,60}\b(gemmer|stores?|speichert|almacena)\b[^.|]{0,40}\b(EU|UE|Irland|Ireland|Irlanda)\b/i,
  /\b(no US providers|ingen amerikanske (leverandører|firmaer|udbydere))\b/i,
  /\bcorreos\b[^.|]{0,40}\b(guardan|almacenan)\b[^.|]{0,20}\b(UE|Irlanda)\b/i,
  /ingen behandling af (kunde|person)?(data|oplysninger) uden for EU/i,
  /\b(mails?|e-mails|emails)\b[^.|]{0,30}\b(kun|only|nur|always|altid)\b[^.|]{0,15}\b(i|in|in der) (EU|the EU)\b/i,
  /(^|[.!?>"] ?)(dine |jeres |your |our |deine |ihre |tus |sus )?(data|oplysninger|alt|everything|daten|datos)\b (\w+ ){0,2}?(ligger|bliver|er|opbevares|gemmes|stays?|is|are|kept|stored|bleiben|liegen|werden|quedan|guardan|almacenan)\b[^.|,;:]{0,20}\b(EU|UE)\b/i,
  /\bResend\b[^.|]{0,20}\b(opbevarer|keeps?|bewahrt|guarda)\b[^.|]{0,40}\b(EU|UE|Irland|Ireland|Irlanda)\b/i,
  /\b(keine US-Anbieter|no American providers|sin proveedores estadounidenses)\b/i,
  /\b(never|aldrig|ikke|nie|nunca)\b[^.|]{0,25}\b(data|oplysninger|daten|datos)\b[^.|]{0,20}\b(outside the EU|uden for EU|til USA|to the US|fuera de la UE)\b/i,
  // Listen kan ikke loves fuldstændig, og aftaler nævnes kun, når de findes.
  /\b(komplet|fulde?) liste (over (alle )?databehandlere|står på timetrack)/i,
  /indgået databehandleraftaler|databehandleraftaler? med (alle|samtlige)/i,
  /\b(complete|full) list of (all )?(our )?(sub-?processors|suppliers)|vollständige Liste (aller|der) (Unterauftragsverarbeiter|Anbieter)|lista completa de (todos los )?(subencargados|proveedores)/i,
  // Kun web og server er målt, ikke alle udgaver af appene.
  /ingen fejlrapport (sendes|går) til Sentry|no error report goes to Sentry|kein Fehlerbericht geht an|ningún informe de errores va a/i,
  /(^|[.] )(Reports go to Mahope|Die Berichte gehen an)/i,
  // En fejlbesked er fri tekst og kan i sjældne tilfælde indeholde et navn.
  /\b(aldrig navne|never names|niemals Namen|nie Namen|nunca nombres)\b/i,
  // Fejlrapporter går til vores egen tjeneste i EU.
  /fejlrapporter,? er amerikanske/i,
];

describe("hvor mails bliver gemt", () => {
  const all = ROOTS.flatMap(files);

  it("finder filerne", () => {
    expect(all).toContain("src/i18n/timewren-site/es.json");
    expect(all).toContain("src/app/(marketing)/tillid/page.tsx");
    expect(all.length).toBeGreaterThan(300);
  });

  it.each([
    "Resends EU-region i Irland. Virksomheden er amerikansk",
    "Resend's EU region in Ireland",
    "Resends EU-Region in Irland",
    "Región de la UE de Resend en Irlanda",
    "Resend, Inc. handles login links and forwarded mail in its EU region in Ireland",
    "Resend, Inc. verarbeitet Anmeldelinks und E-Mails in der EU-Region Irland",
    "Det kræver ingen amerikansk udbyder",
    "Your emails are stored in the EU",
    "Mails gemmes i EU",
    "Die E-Mails werden in der EU gespeichert",
    "Los correos se almacenan en la UE",
    "Alle dine data ligger i EU",
    "Dine data ligger i EU.",
    "Dine data forlader aldrig EU.",
    "CVR 39413892, data i EU.",
    "Your data never leaves the EU.",
    "Ihre Daten verlassen die EU nicht.",
    "Tus datos nunca salen de la UE.",
    "Resend stores emails in Ireland.",
    "Resend gemmer mails i Irland.",
    "Resend speichert E-Mails in der EU.",
    "Los correos se guardan en la UE.",
    "TimeWren has no US providers.",
    "Vi bruger ingen amerikanske leverandører.",
    "Ingen behandling af kundedata uden for EU/EØS i kernesystemet.",
    "Emails are only stored in the EU.",
    "Enkelte underleverandører, fx til mail og fejlrapporter, er amerikanske",
    "Your data stays in the EU.",
    "Dine data opbevares i EU.",
    "Deine Daten bleiben in der EU.",
    "Tus datos se guardan en la UE.",
    "Resend opbevarer mails i Irland.",
    "TimeWren hat keine US-Anbieter.",
    "We never send your data to the US.",
    "Komplet liste over alle databehandlere.",
    "Ingen fejlrapport sendes til Sentrys egen cloud.",
    "Ningún informe de errores va a la nube de Sentry.",
    "Fejlspor uses the Sentry protocol. Reports go to Mahope’s server",
    "Die Berichte gehen an den Server von Mahope",
    "højst et pseudonymt bruger-id, aldrig navne",
    "at most a pseudonymous user ID, never names",
    "Vi har indgået databehandleraftaler hvor relevant.",
    "Vi har databehandleraftaler med alle leverandører.",
    "This is the complete list of sub-processors.",
    "Hier ist die vollständige Liste aller Unterauftragsverarbeiter.",
    "Esta es la lista completa de subencargados.",
  ])("genkender den gamle påstand: %s", (claim) => {
    expect(wrongIn(claim)).not.toEqual([]);
  });

  it("påstår ingen steder, at mails bliver i EU", () => {
    expect(
      all.flatMap((file) =>
        wrongIn(read(file)).map((hit) => `${file}: ${hit}`),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "src/i18n/messages/da/legalCopy.json",
      /Resend gemmer mails, også indholdet, og logge i USA/,
    ],
    [
      "src/i18n/messages/en/legalCopy.json",
      /Resend stores the emails, including their content, and logs in the USA/,
    ],
    [
      "src/app/(marketing)/tillid/page.tsx",
      /Resend gemmer dem i USA, også indholdet/,
    ],
    [
      "src/app/(marketing)/tillid/page.tsx",
      /Mails med links og koder[^.]*sendes med amerikanske Resend/,
    ],
    [
      "src/i18n/timewren-site/da.json",
      /Resend gemmer mails, også indholdet, og logge i USA/,
    ],
    [
      "src/i18n/timewren-site/de.json",
      /speichert die E-Mails einschließlich ihres Inhalts sowie Protokolle in den USA/,
    ],
    [
      "src/i18n/timewren-site/en.json",
      /Resend stores the emails, including their content, and logs in the USA/,
    ],
    [
      "src/i18n/timewren-site/es.json",
      /Resend almacena los correos, incluido su contenido, y los registros en EE\. UU\./,
    ],
    [
      "src/i18n/timewren-site/pages/de.json",
      /E-Mails einschließlich ihres Inhalts und Protokolle speichert Resend in den USA/,
    ],
    [
      "src/i18n/timewren-site/pages/en.json",
      /It stores the emails, including their content, and logs in the US\b/,
    ],
    [
      "src/i18n/timewren-site/pages/en.json",
      /Reports from the website and the server go to Mahope’s server/,
    ],
    [
      "src/i18n/timewren-site/pages/de.json",
      /Berichte von der Website und dem Server gehen an den Server von Mahope/,
    ],
    [
      "src/i18n/messages/da/legalPages.json",
      /fejlbesked kan i sjældne tilfælde stadig indeholde andre oplysninger, fx et navn/,
    ],
    [
      "src/i18n/messages/en/legalPages.json",
      /In rare cases an error message can still contain other information, such as a name/,
    ],
    [
      "src/i18n/timewren-site/da.json",
      /fejlbesked kan i sjældne tilfælde indeholde et navn/,
    ],
    [
      "src/i18n/timewren-site/en.json",
      /In rare cases an error message can contain a name/,
    ],
    [
      "src/i18n/timewren-site/de.json",
      /In seltenen Fällen kann eine Fehlermeldung einen Namen enthalten/,
    ],
    [
      "src/i18n/timewren-site/es.json",
      /En raras ocasiones, un mensaje de error puede contener un nombre/,
    ],
    [
      "src/i18n/timewren-site/pages/es.json",
      /Resend, una empresa estadounidense que los almacena en EE\. UU\./,
    ],
    [
      "src/i18n/timewren-site/pages/ui.json",
      /emails in the US\b.*E-Mails in den USA.*correos en EE\. UU\./,
    ],
    [
      "content/guides/en/gdpr-time-tracking.mdx",
      /Resend, a US company that stores them in the US, including their content/,
    ],
    [
      "content/guides/de/zeiterfassung-dsgvo.mdx",
      /US-Unternehmen Resend aus Irland und speichert sie samt Inhalt in den USA/,
    ],
    [
      "content/guides/en/self-hosted-time-tracking.mdx",
      /Resend, a US company that stores them in the US, including their content/,
    ],
    [
      "content/guides/en/self-hosted-vs-cloud-time-tracking.mdx",
      /Resend, a US company that stores them in the US, including their content/,
    ],
    [
      "content/guides/de/zeiterfassung-open-source.mdx",
      /US-Unternehmen Resend aus Irland und speichert sie samt Inhalt in den USA/,
    ],
    [
      "src/i18n/timewren-site/pages/en.json",
      /files and backups are in Finland\. Emails go through Resend, a US company that stores them in the US\b/,
    ],
    [
      "src/i18n/timewren-site/pages/en.json",
      /files and backups in Finland\. Emails go through Resend, a US company that stores them in the US, including their content/,
    ],
    [
      "src/i18n/timewren-site/pages/de.json",
      /E-Mails laufen über das US-Unternehmen Resend, das sie in den USA speichert/,
    ],
    [
      "src/i18n/timewren-site/pages/de.json",
      /E-Mails laufen über das US-Unternehmen Resend, das sie samt Inhalt in den USA speichert/,
    ],
    [
      "src/app/(marketing)/databehandleraftale/page.tsx",
      /Resend sender dem fra Irland og gemmer dem i USA, også indholdet/,
    ],
    [
      "src/app/(marketing)/faq/page.tsx",
      /Resend, som gemmer vores mails i USA/,
    ],
    ["src/app/(marketing)/page.tsx", /Resend, som gemmer vores mails i USA/],
    [
      "src/app/(marketing)/pricing/page.tsx",
      /Resend, som gemmer vores mails i USA/,
    ],
  ])("%s siger, at Resend gemmer mails i USA", (file, sentence) => {
    expect(read(file)).toMatch(sentence);
  });
});

describe("noten om rettelsen på TimeWrens privatlivsside", () => {
  const notes: Record<string, RegExp> = {
    da: /^Rettet \{date\}: .*men Resend gemmer dem i USA, også indholdet.*Leverandøren er den samme\.$/,
    en: /^Corrected \{date\}: .*but Resend stores them in the USA, including their content.*The provider is the same\.$/,
    de: /^Berichtigt am \{date\}: .*aber Resend speichert sie samt Inhalt in den USA.*Der Anbieter ist derselbe\.$/,
    es: /^Corregido el \{date\}: .*pero Resend los almacena en EE\. UU\., incluido su contenido.*El proveedor es el mismo\.$/,
  };

  it.each(Object.keys(notes))("siger det samme på %s", (locale) => {
    const { legal } = JSON.parse(
      readFileSync(
        join(process.cwd(), `src/i18n/timewren-site/${locale}.json`),
        "utf8",
      ),
    );
    expect(legal.mailCorrection).toMatch(notes[locale]);
  });

  // Udgivelsen flytter linjen i CHANGELOG.md fra Unreleased til en version med
  // dato. Så skal noten have den samme dato. Indtil da er den tom.
  it("har udgivelsesdagen, når rettelsen er udgivet", () => {
    const changelog = readFileSync(join(process.cwd(), "CHANGELOG.md"), "utf8");
    const section = changelog
      .split(/^## /m)
      .find((part) =>
        part.includes("- Website: the pages say that Resend, a US company,"),
      );
    expect(section, "linjen om Resend i CHANGELOG.md").toBeDefined();
    const released = /^\[\d[^\]]*\] - (\d{4}-\d\d-\d\d)/.exec(section ?? "");
    expect(MAIL_CORRECTED_ON).toBe(released?.[1] ?? null);
    expect(LEGAL_LAST_UPDATED.privacy >= (released?.[1] ?? "")).toBe(true);
  });
});
