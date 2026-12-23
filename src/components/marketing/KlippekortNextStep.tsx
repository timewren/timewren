import { appLinkHref } from "@/lib/config";
import { AFTER_TRIAL_SOLO, TRIAL_DAYS } from "@/lib/marketing/pricing-copy";
import { CampaignLink } from "./CampaignLink";
import { mk } from "./mk";

/**
 * Fra skabelon eller prisberegner til et rigtigt klippekort: oprettelsen ender
 * på "Nyt klippekort" i appen i stedet for på forsiden. Timer og pris fra
 * beregneren følger ikke med, for de må ikke stå i en adresse.
 */
export function KlippekortNextStep({
  signupRef,
}: {
  signupRef: "klippekort-skabelon" | "klippekort-prisberegner";
}) {
  const href = appLinkHref(
    `/register?ref=${signupRef}&redirect=${encodeURIComponent("/dashboard/klippekort/new")}`,
  );
  return (
    <section className="mx-auto mt-12 max-w-3xl rounded-[14px] bg-tt-flade p-6 sm:p-8">
      <h2 className="text-2xl font-bold tracking-[-0.02em] text-tt-blaek">
        Opret kortet, så saldoen passer sig selv
      </h2>
      <ol className={`${mk.body} mt-4 list-decimal space-y-2 pl-6`}>
        <li>Opret en konto. Du lander direkte på siden Nyt klippekort.</li>
        <li>Skriv kunden, antal timer og prisen fra aftalen.</li>
        <li>
          Registrér tid på kunden. Timerne trækkes fra, og kunden kan følge med.
        </li>
      </ol>
      <CampaignLink
        href={href}
        data-signup-location="klippekort"
        data-cta=""
        className={`${mk.btnPrimary} mt-6`}
      >
        Prøv gratis i {TRIAL_DAYS} dage
      </CampaignLink>
      <p className={`${mk.fine} mt-4`}>{AFTER_TRIAL_SOLO}</p>
    </section>
  );
}
