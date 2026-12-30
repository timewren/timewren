import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Den daglige backup af databasen gemmes i omkring en måned, og nogle ældre
 * kopier er ikke slettet. Kopier af mailserveren kan ligge længere. Siderne må
 * derfor ikke love 30 dage eller én grænse for alt. Databehandleraftalen
 * ændres kun som en ny version.
 */
const PAGES = "src/app/(marketing)";
const FILES = [
  "src/i18n/messages/da/legalCopy.json",
  "src/i18n/messages/en/legalCopy.json",
  "docs/SIKKERHED.md",
  ...readdirSync(join(process.cwd(), PAGES), { recursive: true })
    .map(String)
    .filter((file) => file.endsWith("page.tsx"))
    .map((file) => `${PAGES}/${file}`),
].filter((file) => existsSync(join(process.cwd(), file)));

const COPIES = String.raw`\b(?:back-?ups?(?:pen|en|per|perne)?|sikkerhedskopi\w*|\w*dumps?)\b`;
const DAYS = String.raw`\b(?:(?:14|30|31|fjorten|tredive|thirty|fourteen)[ -](?:dag|day)\w*|seneste 30|last 30)\b`;
const promisesIn = (text: string) =>
  text
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    // Noten om rettelsen gengiver det gamle løfte.
    .replace(/(Rettet|Corrected) \{date\}: [^.]*30 (dage|days)\./g, "")
    // "dvs." slutter ikke en sætning; et tidspunkt at gendanne til er ikke en frist.
    .replace(/\bdvs\./g, "dvs")
    .replace(/til et tidspunkt i de seneste 14 dage/g, "")
    .match(
      new RegExp(
        `${COPIES}[^"]{0,160}?${DAYS}|${DAYS}[^".]{0,80}?${COPIES}`,
        "gi",
      ),
    ) ?? [];

describe("hvor længe slettede data ligger i backup", () => {
  it.each([
    "Slettede data forsvinder fra vores backup senest 30 dage efter.",
    "Deleted data disappears from our backups within 30 days.",
    "Slettede data forsvinder fra backuppen, når den sidste backup med dem er udløbet, dvs. senest efter 30 dage.",
    "Daglig automatisk backup af databasen, de seneste 30 gemmes.",
    "Den daglige databasedump krypteres på serveren. Nøglen opbevares separat. Opbevaring 30 dage.",
    "Efter 30 dage er dine data også væk fra backup.",
    "løbende backup (PITR). Den gemmes i 14 dage.",
  ])("genkender løftet: %s", (promise) => {
    expect(promisesIn(promise)).not.toEqual([]);
  });

  it("loves ikke som et antal dage på TimeTracks sider", () => {
    expect(FILES).toContain(`${PAGES}/tillid/page.tsx`);
    expect(
      FILES.flatMap((file) =>
        promisesIn(readFileSync(join(process.cwd(), file), "utf8")).map(
          (hit) => `${file}: ${hit}`,
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "src/i18n/messages/da/legalCopy.json",
      /Den daglige backup af databasen er krypteret og gemmes i omkring en måned\. Nogle ældre kopier ligger der stadig\. Kopier af mailserveren hos Scaleway kan ligge i op til cirka 65 dage\./,
    ],
    [
      "src/i18n/messages/en/legalCopy.json",
      /The daily database backup is encrypted and kept for about a month\. Some older copies are still there\. Copies of the mail server at Scaleway can remain for up to about 65 days\./,
    ],
    [
      `${PAGES}/tillid/page.tsx`,
      /Den daglige backup af databasen er krypteret og gemmes i omkring en måned\. Nogle ældre kopier ligger der stadig\. Kopier af mailserveren hos Scaleway kan ligge i op til cirka 65 dage\./,
    ],
    [
      `${PAGES}/gdpr/page.tsx`,
      /backup af databasen\. Den er krypteret og gemmes i omkring en måned/,
    ],
  ])("%s siger, hvor længe backuppen gemmes", (file, sentence) => {
    expect(
      readFileSync(join(process.cwd(), file), "utf8").replace(/\s+/g, " "),
    ).toMatch(sentence);
  });
});
