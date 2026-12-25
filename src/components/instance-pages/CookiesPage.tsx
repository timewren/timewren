import type { Metadata } from "next";

import Link from "next/link";
import { CookieSettingsButton } from "@/components/CookieSettingsButton";
import { Footer } from "@/components/Footer";
import { MarketingHero } from "@/components/marketing/MarketingHero";
import { Navigation } from "@/components/Navigation";
import { legalCopyT } from "@/i18n/legal-copy";
import { getBrand } from "@/lib/brand";
import { getGoogleAdsId } from "@/lib/google-ads";
import { isTimeTrackCloud } from "@/lib/marketing-guard";

// Uden Google Ads-konto (selvhost, demo) findes der ingen marketingcookies
const usesGoogleAds = Boolean(getGoogleAdsId());

export const metadata: Metadata = {
  title: "Cookiepolitik",
  description: legalCopyT()(
    usesGoogleAds ? "cookies.metaDescription" : "cookies.metaDescriptionNoAds",
  ),
  alternates: { canonical: "/cookies" },
};

export default function CookiesPage() {
  const brand = getBrand();
  const t = legalCopyT();
  const contactEmail = isTimeTrackCloud()
    ? "timetrack@timetrack.dk"
    : brand.supportEmail;
  return (
    <div className="min-h-screen bg-white">
      <Navigation />

      <MarketingHero title="Cookiepolitik" subtitle={t("cookies.updated")} />

      {/* Content Section */}
      <section className="px-4 py-24 sm:px-6 lg:px-8">
        <div className="typeset typeset-doc mx-auto max-w-4xl">
          <div className="rounded-2xl border border-green-200 bg-green-50 p-6">
            <p className="text-sm text-slate-700">
              {t(usesGoogleAds ? "cookies.summary" : "cookies.summaryNoAds")}
            </p>
          </div>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Hvad Er Cookies?
          </h2>
          <p className="text-slate-600">
            Cookies er små tekstfiler, der gemmes på din enhed når du besøger et
            website. De bruges til at huske dine præferencer og give dig en
            bedre brugeroplevelse.
          </p>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Hvilke Cookies Bruger Vi?
          </h2>
          <p className="text-slate-600">
            {t("cookies.intro", { brand: brand.name })}
          </p>

          <div className="mt-8 space-y-6">
            {/* Nødvendige Cookies */}
            <div className="rounded-2xl border border-slate-200/60 p-6">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-xl font-semibold text-slate-900">
                  Nødvendige Cookies
                </h3>
                <span className="rounded-full bg-red-100 px-3 py-1 text-sm font-medium text-red-800">
                  Kan ikke fravælges
                </span>
              </div>
              <p className="mb-4 text-slate-600">
                Disse cookies er nødvendige for at platformen kan fungere. Uden
                disse cookies kan du ikke logge ind eller bruge {brand.name}.
              </p>

              <div className="overflow-x-auto rounded-2xl border border-slate-200/60">
                <table className="w-full">
                  <CookieTableHead />
                  <tbody className="divide-y divide-slate-200">
                    {[
                      ["better-auth", "session", "sevenDays"],
                      ["better-auth.signup_browser", "signup", "threeDays"],
                      ["tt_consent", "consent", "oneYear"],
                      ["tt_statistics", "statistics", "oneYear"],
                      ["locale", "locale", "oneYear"],
                      ["tt_kode", "campaign", "thirtyDays"],
                      // Beregnerne findes kun på timetrack.dk.
                      ...(brand.id === "timetrack"
                        ? [["tt_udkast", "draft", "oneDay"]]
                        : []),
                      ["*_oauth_*, *_grant_state", "integration", "tenMinutes"],
                    ].map(([name, purpose, duration]) => (
                      <CookieRow
                        key={name}
                        name={name}
                        purpose={t(`cookies.necessary.${purpose}`)}
                        duration={t(`cookies.necessary.${duration}`)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Statistik "Cookies" (Cookieløs) */}
            <div className="rounded-2xl border border-green-200 bg-green-50 p-6">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-xl font-semibold text-slate-900">
                  Statistik (Cookieløs)
                </h3>
                <span className="rounded-full bg-green-100 px-3 py-1 text-sm font-medium text-green-800">
                  Ingen cookies
                </span>
              </div>
              <p className="mb-4 text-slate-600">
                Vi bruger Umami Analytics til at forstå hvordan brugere anvender{" "}
                {brand.name}. Umami er 100% cookieløs, gemmer ingen persondata
                og kører hos Mahope i EU (stats.mahoje.dk). Den indlæses uden
                samtykke.
              </p>

              <div className="space-y-3 text-sm text-slate-700">
                <div className="flex items-start gap-2">
                  <span className="text-green-600">✓</span>
                  <span>{t("cookies.statisticsNoCookies")}</span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="text-green-600">✓</span>
                  <span>Ingen tracking på tværs af websites</span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="text-green-600">✓</span>
                  <span>
                    Respekterer Do Not Track (DNT) og Global Privacy Control
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="text-green-600">✓</span>
                  <span>Anonymiseret data - kan ikke identificere dig</span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="text-green-600">✓</span>
                  <span>Selfhosted - ingen data deles med tredjeparter</span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="text-green-600">✓</span>
                  <span>GDPR-compliant by design</span>
                </div>
              </div>

              <p className="mt-4 text-sm text-slate-600">
                Læs mere om Umami:{" "}
                <a
                  href="https://umami.is"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand-600 hover:text-brand-700"
                >
                  umami.is
                </a>
              </p>
            </div>

            {/* Marketing Cookies */}
            <div className="rounded-2xl border border-slate-200/60 p-6">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-xl font-semibold text-slate-900">
                  Marketing Cookies
                </h3>
                <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-800">
                  {t(
                    usesGoogleAds
                      ? "cookies.marketingBadge"
                      : "cookies.marketingUnusedBadge",
                  )}
                </span>
              </div>
              {usesGoogleAds ? (
                <>
                  <p className="mb-4 text-slate-600">
                    {t("cookies.marketingBody")}
                  </p>
                  <div className="overflow-x-auto rounded-2xl border border-slate-200/60">
                    <table className="w-full">
                      <CookieTableHead />
                      <tbody className="divide-y divide-slate-200">
                        <CookieRow
                          name="tt_attr"
                          purpose={t("cookies.marketingRow.attribution")}
                          duration={t("cookies.necessary.thirtyDays")}
                        />
                        <CookieRow
                          name="_gcl_*"
                          purpose={t("cookies.marketingRow.google")}
                          duration={t("cookies.marketingRow.ninetyDays")}
                        />
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-4 text-slate-600">
                    {t("cookies.googleTag")}
                  </p>
                </>
              ) : (
                <p className="text-slate-600">{t("cookies.marketingUnused")}</p>
              )}
            </div>
          </div>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Hvad Vi IKKE Bruger
          </h2>
          <ul className="mt-4 space-y-2 text-slate-600">
            {["analytics", "pixel", "recordings", "fonts"].map((key) => (
              <li key={key}>{t(`cookies.notUsed.${key}`)}</li>
            ))}
          </ul>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Administrer Dine Cookie Præferencer
          </h2>
          <p className="text-slate-600">
            {usesGoogleAds && t("cookies.manage")}
          </p>
          {usesGoogleAds && (
            <CookieSettingsButton label={t("cookies.manageButton")} />
          )}
          <p className="mt-4 text-slate-600">{t("cookies.manageBrowser")}</p>
          <ul className="mt-4 space-y-2 text-slate-600">
            <li>
              <strong>Chrome:</strong> Indstillinger → Privatliv og sikkerhed →
              Slet browserdata
            </li>
            <li>
              <strong>Firefox:</strong> Indstillinger → Privatliv og sikkerhed →
              Cookies og webstedsdata
            </li>
            <li>
              <strong>Safari:</strong> Indstillinger → Privatliv → Håndter
              webstedsdata
            </li>
            <li>
              <strong>Edge:</strong> Indstillinger → Cookies og
              webstedstilladelser
            </li>
          </ul>

          <div className="mt-8 rounded-2xl bg-slate-50 p-6">
            <p className="text-sm text-slate-600">
              <strong>Bemærk:</strong> Hvis du sletter nødvendige cookies, vil
              du blive logget ud af {brand.name} og skal logge ind igen.
            </p>
          </div>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Ændringer Til Denne Politik
          </h2>
          <p className="text-slate-600">
            Vi kan opdatere denne cookie-politik fra tid til anden. Væsentlige
            ændringer vil blive notificeret via email eller gennem platformen.
          </p>

          <h2 className="mb-4 mt-12 text-2xl font-bold text-slate-900">
            Spørgsmål?
          </h2>
          <p className="text-slate-600">
            Hvis du har spørgsmål om vores brug af cookies, er du velkommen til
            at kontakte os:
          </p>
          <div className="mt-4 rounded-2xl bg-slate-50 p-6">
            <p className="text-slate-700">
              <strong>Email:</strong>{" "}
              <a
                href={`mailto:${contactEmail}`}
                className="text-brand-600 hover:text-brand-700"
              >
                {contactEmail}
              </a>
            </p>
          </div>

          <div className="mt-12 rounded-2xl border-2 border-brand-600 bg-brand-50 p-8">
            <h3 className="mb-4 text-xl font-bold text-slate-900">
              Relaterede Politikker
            </h3>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Link
                href="/privacy"
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-6 py-3 font-semibold text-slate-900 shadow-sm transition-colors hover:bg-slate-50"
              >
                Privatlivspolitik
              </Link>
              <Link
                href="/gdpr"
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-6 py-3 font-semibold text-slate-900 shadow-sm transition-colors hover:bg-slate-50"
              >
                GDPR Compliance
              </Link>
              <Link
                href="/terms"
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-6 py-3 font-semibold text-slate-900 shadow-sm transition-colors hover:bg-slate-50"
              >
                Servicevilkår
              </Link>
            </div>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}

function CookieTableHead() {
  return (
    <thead className="bg-slate-50">
      <tr>
        <th className="px-2 py-3 text-left sm:px-4 text-sm font-semibold text-slate-900">
          Cookie
        </th>
        <th className="px-2 py-3 text-left sm:px-4 text-sm font-semibold text-slate-900">
          Formål
        </th>
        <th className="px-2 py-3 text-left sm:px-4 text-sm font-semibold text-slate-900">
          Varighed
        </th>
      </tr>
    </thead>
  );
}

function CookieRow({
  name,
  purpose,
  duration,
}: {
  name: string;
  purpose: string;
  duration: string;
}) {
  return (
    <tr>
      <td className="min-w-32 px-2 py-3 font-mono text-slate-900 text-sm wrap-anywhere sm:px-4">
        {name}
      </td>
      <td className="px-2 py-3 text-sm text-slate-600 sm:px-4">{purpose}</td>
      <td className="px-2 py-3 text-sm text-slate-600 sm:px-4">{duration}</td>
    </tr>
  );
}
