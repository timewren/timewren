import { legalCopyT } from "@/i18n/legal-copy";

/**
 * Den ene liste over virksomheder, der behandler data for TimeTrack. Den vises
 * på /privacy, /gdpr og /tillid; teksterne står i kataloget `legalCopy` under
 * `processors.<id>`. Skift, tilføj eller fjern en udbyder her, i samme ændring
 * som driften. Databehandleraftalens bilag C ændres kun som en ny version med
 * varsel: sub-processors.test.tsx viser, hvor de to er forskellige.
 */
type Entry = {
  id: string;
  /** Altid i brug, eller kun når kunden selv slår det til. */
  group: "core" | "optional";
  outsideEu: boolean;
  /**
   * Navnet i databehandleraftalens bilag C. `null`: står der ikke endnu.
   * "own": TimeTracks eget formål eller egen drift, ikke en underdatabehandler.
   */
  dpa: string | null;
};

export const SUB_PROCESSORS = [
  {
    id: "hetzner",
    group: "core",
    outsideEu: false,
    dpa: "Hetzner Online GmbH",
  },
  { id: "netcup", group: "core", outsideEu: false, dpa: null },
  { id: "scaleway", group: "core", outsideEu: false, dpa: null },
  { id: "alunta", group: "core", outsideEu: false, dpa: "own" },
  { id: "resend", group: "core", outsideEu: true, dpa: "Resend, Inc." },
  { id: "fejlspor", group: "core", outsideEu: false, dpa: null },
  {
    // Kun mobilappen til og med 1.0.2. Fjernes, når den ikke bruges mere.
    id: "sentry",
    group: "core",
    outsideEu: true,
    dpa: "Functional Software, Inc. / Sentry (USA)",
  },
  { id: "umami", group: "core", outsideEu: false, dpa: "own" },
  { id: "discord", group: "core", outsideEu: true, dpa: "Discord Inc." },
  { id: "googleAds", group: "core", outsideEu: true, dpa: "own" },
  { id: "cloudflare", group: "core", outsideEu: true, dpa: "own" },
  { id: "revenuecat", group: "optional", outsideEu: true, dpa: null },
  { id: "appStore", group: "optional", outsideEu: true, dpa: null },
  { id: "googlePlay", group: "optional", outsideEu: true, dpa: null },
  { id: "stripe", group: "optional", outsideEu: true, dpa: "own" },
  {
    id: "accounting",
    group: "optional",
    outsideEu: false,
    dpa: "Billy, Dinero, e-conomic",
  },
  {
    id: "login",
    group: "optional",
    outsideEu: true,
    dpa: "Google, Apple, GitHub, Discord",
  },
  {
    id: "microsoft",
    group: "optional",
    outsideEu: true,
    dpa: "Microsoft (Entra ID)",
  },
  {
    id: "calendar",
    group: "optional",
    outsideEu: true,
    dpa: "iCloud-kalender",
  },
  { id: "messagebird", group: "optional", outsideEu: false, dpa: null },
  {
    id: "expo",
    group: "optional",
    outsideEu: true,
    dpa: "650 Industries, Inc.",
  },
  { id: "ai", group: "optional", outsideEu: true, dpa: "AI-udbyder" },
  {
    id: "webhooks",
    group: "optional",
    outsideEu: true,
    dpa: "Slack, Microsoft Teams, Discord (webhooks)",
  },
] as const satisfies readonly Entry[];

export interface SubProcessor {
  id: string;
  name: string;
  purpose: string;
  location: string;
  basis: string;
  outsideEu: boolean;
  /** Hvornår tjenesten bliver brugt; kun for de valgfrie. */
  when?: string;
}

export function subProcessors(
  group: Entry["group"],
  t = legalCopyT(),
): SubProcessor[] {
  return SUB_PROCESSORS.filter((p) => p.group === group).map((p) => ({
    id: p.id,
    outsideEu: p.outsideEu,
    name: t(`processors.${p.id}.name`),
    purpose: t(`processors.${p.id}.purpose`),
    location: t(`processors.${p.id}.location`),
    basis: t(`processors.${p.id}.basis`),
    when: group === "optional" ? t(`processors.${p.id}.when`) : undefined,
  }));
}
