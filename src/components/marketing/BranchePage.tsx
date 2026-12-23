import Link from "next/link";
import type { Branche } from "@/lib/marketing/brancher";
import { FeatureRows } from "./FeatureRows";
import { mk } from "./mk";
import { PlanRows, ShotSection, StepRows } from "./PlanRows";
import { SEOPageLayout } from "./SEOPageLayout";
import { SHOTS, Shot } from "./Shot";

/**
 * Delt skabelon for branchesiderne (/timeregistrering-<branche>).
 * Alt brancheunikt indhold (intro, pains, benchmark, FAQ) kommer fra
 * datasættet i src/lib/marketing/brancher.ts.
 */
export function BranchePage({ branche }: { branche: Branche }) {
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: branche.faq.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };

  return (
    <SEOPageLayout
      badge={`Til ${branche.flertal}`}
      title={`Timeregistrering for ${branche.flertal}`}
      subtitle={branche.intro}
      jsonLd={faqSchema}
      faqItems={branche.faq.map((f) => ({
        question: f.question,
        answer: <p>{f.answer}</p>,
      }))}
      relatedLinks={[
        {
          href: "/timeregistrering-freelancer",
          title: "Timeregistrering for freelancere",
          description: "Det, der er ens, uanset hvad du laver.",
        },
        {
          href: "/timepris-beregner",
          title: "Timepris-beregner",
          description: `Find din rigtige timepris som ${branche.ental}.`,
        },
        {
          href: "/klippekort-prisberegner",
          title: "Klippekort-prisberegner",
          description: "Prissæt forudbetalte timepakker til faste kunder.",
        },
        {
          href: "/ufaktureret-tid-beregner",
          title: "Ufaktureret tid-beregner",
          description: "Hvad koster glemte timer dig om året?",
        },
      ]}
      ctaTitle={`Prøv TimeTrack som ${branche.ental}`}
      ctaSubtitle="Gratis at starte. Registrér tid pr. kunde og fakturér uden at gætte."
    >
      <FeatureRows
        title={`Dér taber ${branche.flertal} timerne`}
        items={branche.pains}
      />

      <ShotSection
        title="Ugen pr. kunde og projekt"
        intro="Start timeren, eller skriv tiden ind bagefter. Ugeoversigten viser, hvor timerne blev brugt, og hvad der mangler."
        tone="flade"
      >
        <Shot
          shot={SHOTS.uge}
          caption="Ugeoversigten i TimeTrack, med opdigtede testkunder."
        />
      </ShotSection>

      {branche.arbejdsgang && (
        <StepRows
          title={branche.arbejdsgang.title}
          intro={branche.arbejdsgang.intro}
          steps={branche.arbejdsgang.steps}
        >
          <p className={`${mk.body} mt-6`}>
            Sælger du timer på forhånd, trækkes de fra kundens{" "}
            <Link href="/klippekort" className={mk.link}>
              klippekort
            </Link>
            . Bruger du Billy eller{" "}
            <Link href="/dinero" className={mk.link}>
              Dinero
            </Link>
            , sender du fakturaen dertil.
          </p>
        </StepRows>
      )}

      <section
        className={`${mk.section} ${branche.arbejdsgang ? "bg-tt-flade" : ""}`}
      >
        <div
          className={`${mk.wrap} grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16 [&>*]:min-w-0`}
        >
          <h2 className={mk.h2}>Timepris for {branche.flertal}</h2>
          <div className={`${mk.body} space-y-4`}>
            <p>
              Den timepris, der står på fakturaen, er ikke den, du tjener. Skal
              du bruge 40 timer på arbejdet og kun kan fakturere 28 af dem,
              bliver 1.000 kr. i timen til 700 kr. Derfor skal også den tid, du
              ikke fakturerer, registreres.
            </p>
            <p>
              Regn din egen pris ud fra løn, udgifter og fakturerbare timer i{" "}
              <Link href="/timepris-beregner" className={mk.link}>
                timepris-beregneren
              </Link>
              .
            </p>
          </div>
        </div>
      </section>

      <PlanRows
        plans={["gratis", "selvstaendig", "team"]}
        tone={branche.arbejdsgang ? "papir" : "flade"}
      />
    </SEOPageLayout>
  );
}
