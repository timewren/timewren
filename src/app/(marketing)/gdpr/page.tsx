import type { Metadata } from "next";

import Link from "next/link";
import { Footer } from "@/components/Footer";
import {
  CorrectionNote,
  LEGAL_PAGES_UPDATED,
} from "@/components/marketing/CorrectionNote";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { Navigation } from "@/components/Navigation";
import { legalCopyT } from "@/i18n/legal-copy";
import { subProcessors } from "@/lib/legal/sub-processors";

export const metadata: Metadata = {
  title: "GDPR Compliance",
  description:
    "GDPR compliance hos TimeTrack: dine data tilhører dig. Læs om rettigheder, databehandlere, cookies og sikkerhedsforanstaltninger.",
  alternates: { canonical: "/gdpr" },
};

export default function GDPRPage() {
  const t = legalCopyT();
  return (
    <div className="min-h-screen bg-white">
      <Navigation />

      <MarketingHero
        title="GDPR Compliance"
        subtitle={`Sidst opdateret: ${LEGAL_PAGES_UPDATED}. TimeTrack overholder den europæiske databeskyttelsesforordning (GDPR)`}
      />

      {/* Content Section */}
      <section className="px-4 py-24 sm:px-6 lg:px-8">
        <div className="typeset typeset-doc mx-auto max-w-4xl">
          <CorrectionNote />
          <div className="rounded-2xl border border-brand-200 bg-brand-50 p-6">
            <p className="text-sm text-slate-700">
              <strong>TL;DR:</strong> Dine data tilhører dig. Vi beskytter dem,
              sælger dem aldrig, og du kan slette dem når som helst.
            </p>
          </div>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Dataansvarlig
          </h2>
          <div className="rounded-2xl bg-slate-50 p-6">
            <p className="text-slate-700">
              <strong>Firma:</strong> Mahope (Mahoje) v/ Mads Holst Jensen
              <br />
              <strong>CVR:</strong> 39413892
              <br />
              <strong>Email:</strong>{" "}
              <a
                href="mailto:timetrack@timetrack.dk"
                className="text-brand-600 hover:text-brand-700"
              >
                timetrack@timetrack.dk
              </a>
            </p>
          </div>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Dine GDPR-Rettigheder
          </h2>
          <p className="text-slate-600">
            I henhold til GDPR har du følgende rettigheder:
          </p>

          <div className="mt-8 grid gap-6">
            <div className="rounded-2xl border border-slate-200/60 p-6">
              <h3 className="mb-2 text-xl font-semibold text-slate-900">
                1. Ret Til Indsigt
              </h3>
              <p className="text-slate-600">
                Du kan anmode om en kopi af alle de personoplysninger, vi har om
                dig. Vi leverer dette i et struktureret, almindeligt anvendt og
                maskinlæsbart format.
              </p>
              <p className="mt-2 text-sm text-slate-500">
                <strong>Hvordan:</strong>{" "}
                <Link
                  href="/dashboard/settings/gdpr"
                  className="text-brand-600 hover:text-brand-700"
                >
                  Log ind → Indstillinger → GDPR → Download data
                </Link>
              </p>
              <p className="mt-1 text-sm text-slate-500">
                <strong>Responstid:</strong> Maksimalt 30 dage
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/60 p-6">
              <h3 className="mb-2 text-xl font-semibold text-slate-900">
                2. Ret Til Rettelse
              </h3>
              <p className="text-slate-600">
                Du kan opdatere eller rette unøjagtige personoplysninger direkte
                i din konto under Indstillinger.
              </p>
              <p className="mt-2 text-sm text-slate-500">
                <strong>Hvordan:</strong> Log ind → Indstillinger → Profil
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/60 p-6">
              <h3 className="mb-2 text-xl font-semibold text-slate-900">
                3. Ret Til Sletning ("Retten Til At Blive Glemt")
              </h3>
              <p className="text-slate-600">
                {t("deletion.gdpr")} {t("deletion.backup")}
              </p>
              <p className="mt-2 text-sm text-slate-500">
                <strong>Hvordan:</strong> Log ind → Indstillinger → Konto → Slet
                konto
              </p>
              <p className="mt-1 text-sm text-slate-500">
                <strong>Bemærk:</strong> {t("deletion.bookkeeping")}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/60 p-6">
              <h3 className="mb-2 text-xl font-semibold text-slate-900">
                4. Ret Til Dataportabilitet
              </h3>
              <p className="text-slate-600">
                Du kan eksportere alle dine data i JSON eller CSV format og
                flytte dem til en anden platform.
              </p>
              <p className="mt-2 text-sm text-slate-500">
                <strong>Hvordan:</strong>{" "}
                <Link
                  href="/dashboard/settings/data"
                  className="text-brand-600 hover:text-brand-700"
                >
                  Log ind → Indstillinger → Import og eksport
                </Link>
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/60 p-6">
              <h3 className="mb-2 text-xl font-semibold text-slate-900">
                5. Ret Til Begrænsning Af Behandling
              </h3>
              <p className="text-slate-600">
                Du kan anmode om at begrænse behandlingen af dine data i visse
                situationer.
              </p>
              <p className="mt-2 text-sm text-slate-500">
                <strong>Hvordan:</strong> Kontakt os på timetrack@timetrack.dk
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/60 p-6">
              <h3 className="mb-2 text-xl font-semibold text-slate-900">
                6. Ret Til Indsigelse
              </h3>
              <p className="text-slate-600">
                Du kan gøre indsigelse mod behandling af dine personoplysninger
                til direkte markedsføring.
              </p>
              <p className="mt-2 text-sm text-slate-500">
                <strong>Hvordan:</strong> Klik "afmeld" i vores emails eller
                kontakt os
              </p>
            </div>
          </div>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Cookies Og Tracking
          </h2>
          <p className="text-slate-600">
            TimeTrack bruger nødvendige cookies. Marketing-cookies fra Google
            Ads sættes kun, hvis du siger ja til dem. Vi bruger ikke
            analytics-cookies.
          </p>

          <div className="mt-6 overflow-hidden rounded-2xl border border-slate-200/60">
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Cookie Type
                  </th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Formål
                  </th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Varighed
                  </th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Påkrævet
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                <tr>
                  <td className="px-6 py-4 text-sm text-slate-900">
                    <strong>Session</strong>
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-600">
                    Login og session management
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-600">7 dage</td>
                  <td className="px-6 py-4 text-sm text-green-700">
                    <strong>Ja</strong>
                  </td>
                </tr>
                <tr>
                  <td className="px-6 py-4 text-sm text-slate-900">
                    <strong>Cookie Consent</strong>
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-600">
                    Gemmer dine cookie præferencer
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-600">1 år</td>
                  <td className="px-6 py-4 text-sm text-green-700">
                    <strong>Ja</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="mt-6 rounded-2xl border border-green-200 bg-green-50 p-6">
            <h3 className="mb-2 font-semibold text-slate-900">
              Cookieløs Analytics
            </h3>
            <p className="text-sm text-slate-700">
              Vores analytics (Umami) bruger INGEN cookies, og den kører hos
              Mahope i EU (stats.mahoje.dk). Vi tracker dig ikke på tværs af
              websites, og vi respekterer Do Not Track (DNT) og Global Privacy
              Control. Der gemmes ingen persondata, så statistikken indlæses
              uden samtykke.
            </p>
          </div>

          <p className="mt-4 text-sm text-slate-600">
            Læs mere i vores{" "}
            <Link
              href="/cookies"
              className="text-brand-600 hover:text-brand-700"
            >
              Cookie Politik
            </Link>
            .
          </p>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Datasikkerhed
          </h2>
          <p className="text-slate-600">
            Vi beskytter dine data med følgende sikkerhedsforanstaltninger:
          </p>
          <ul className="mt-4 space-y-2 text-slate-600">
            <li>
              <strong>Kryptering:</strong> SSL/TLS for all datatransmission
            </li>
            <li>
              <strong>Hosting:</strong> Databasen hostes hos Hetzner i Tyskland
              (EU). Filer og backup ligger i Helsinki, Finland (EU)
            </li>
            <li>
              <strong>Backups:</strong> Daglig automatisk backup af databasen.
              Den er krypteret og gemmes i omkring en måned. Gendannelse af den
              løbende backup testes automatisk hver måned
            </li>
            <li>
              <strong>Adgangskontrol:</strong> Multi-factor authentication
              tilgængelig for alle brugere
            </li>
            <li>
              <strong>Adgangskoder:</strong> Gemmes kun som envejs-hash, aldrig
              i klartekst
            </li>
            <li>
              <strong>Netværkssikkerhed:</strong> Firewall, DDoS beskyttelse og
              rate limiting
            </li>
          </ul>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Databehandlere
          </h2>
          <p className="text-slate-600">
            Her kan du se virksomheder, der behandler data for TimeTrack, og
            hvad de bruges til.
          </p>

          <h3 className="mb-3 mt-6 text-xl font-semibold text-slate-900">
            Kernetjenester (altid aktive)
          </h3>
          <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200/60">
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Tjeneste
                  </th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Formål
                  </th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Lokation
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {subProcessors("core").map((p) => (
                  <tr key={p.id}>
                    <td className="px-6 py-4 text-sm font-medium text-slate-900">
                      {p.name}
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-600">
                      {p.purpose}
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-600">
                      {p.location}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="mb-3 mt-6 text-xl font-semibold text-slate-900">
            Valgfrie tjenester (kun aktive hvis du vælger dem)
          </h3>
          <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200/60">
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Tjeneste
                  </th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Formål
                  </th>
                  <th className="px-6 py-3 text-left text-sm font-semibold text-slate-900">
                    Aktiveres ved
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {subProcessors("optional").map((p) => (
                  <tr key={p.id}>
                    <td className="px-6 py-4 text-sm font-medium text-slate-900">
                      {p.name}
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-600">
                      {p.purpose}
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-600">
                      {p.when}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="mt-6 text-slate-600">
            Vi bruger ikke Google Analytics eller Facebook Pixel. Googles
            annoncetag (Google Ads) indlæses kun, hvis du siger ja til
            marketing. Databehandlerne står med land på{" "}
            <Link
              href="/tillid"
              className="text-brand-600 hover:text-brand-700"
            >
              Tillid og data
            </Link>
            . Bruger du TimeTrack til oplysninger om andre, fx medarbejdere
            eller dine kunder, gælder{" "}
            <Link
              href="/databehandleraftale"
              className="text-brand-600 hover:text-brand-700"
            >
              databehandleraftalen
            </Link>{" "}
            for alle planer.
          </p>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            AI og Dataminimering
          </h2>
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
            <p className="text-sm text-slate-700">
              TimeTrack tilbyder valgfrie AI-funktioner. De er{" "}
              <strong>deaktiveret som standard</strong> og bruger den
              AI-udbyder, du selv vælger, med din egen API-nøgle.
            </p>
            <ul className="mt-3 space-y-2 text-sm text-slate-700">
              <li>
                <strong>Hvad der sendes:</strong> Kun det, funktionen skal
                bruge, fx opgavetekster, tidsdata, kalendertitler og navne på
                kunder og projekter. Bruger du AI til at lave e-mails om til
                opgaver, sendes mailens emne, indhold og afsender også. Din
                adgangskode til TimeTrack og dine betalingsoplysninger sendes
                aldrig.
              </li>
              <li>
                <strong>Din aftale med udbyderen:</strong> Data behandles under
                din egen konto og aftale med udbyderen. Tjek dér, hvor data
                behandles, og om de bruges til at træne modeller.
              </li>
              <li>
                <strong>Fravalg:</strong> Du kan deaktivere AI-funktioner når
                som helst under Indstillinger.
              </li>
              <li>
                <strong>{t("deletion.aiLogLabel")}</strong>{" "}
                {t("deletion.aiLog")}
              </li>
            </ul>
          </div>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Databrud
          </h2>
          <p className="text-slate-600">I tilfælde af et databrud vil vi:</p>
          <ul className="mt-4 space-y-2 text-slate-600">
            <li>Notificere Datatilsynet inden for 72 timer</li>
            <li>Notificere alle berørte brugere hurtigst muligt via email</li>
            <li>Tage øjeblikkelige skridt til at begrænse skaden</li>
            <li>Gennemføre en fuld sikkerhedsaudit</li>
          </ul>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Klager
          </h2>
          <p className="text-slate-600">
            Hvis du mener, vi ikke overholder GDPR, kan du:
          </p>
          <ol className="mt-4 space-y-2 text-slate-600">
            <li>
              1. Kontakte os på{" "}
              <a
                href="mailto:timetrack@timetrack.dk"
                className="text-brand-600 hover:text-brand-700"
              >
                timetrack@timetrack.dk
              </a>
            </li>
            <li>
              2. Klage til Datatilsynet:{" "}
              <a
                href="https://www.datatilsynet.dk"
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-600 hover:text-brand-700"
              >
                www.datatilsynet.dk
              </a>
            </li>
          </ol>

          <div className="mt-12 rounded-2xl border-2 border-brand-600 bg-brand-50 p-8">
            <h3 className="mb-4 text-xl font-bold text-slate-900">
              Spørgsmål Om GDPR?
            </h3>
            <p className="mb-4 text-slate-700">
              Kontakt os hvis du har spørgsmål om hvordan vi behandler dine data
              eller vil udøve dine GDPR-rettigheder.
            </p>
            <Link
              href="/contact"
              className="inline-flex items-center gap-2 rounded-2xl bg-brand-600 px-6 py-3 font-semibold text-white transition-colors hover:bg-brand-700"
            >
              Kontakt Os
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
