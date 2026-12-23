/**
 * Datasæt til branchesiderne (/timeregistrering-<branche>). Én kilde,
 * fem sider — programmatic SEO med unikt indhold pr. branche (10x-3).
 * Kvalitetsgate: ingen side uden egne pains, benchmark og FAQ.
 */

import { FREE_MAX_ACTIVE_CLIENTS } from "@/lib/billing/plan-caps";
import { AFTER_TRIAL_SOLO, PLAN_PRICES } from "./pricing-copy";

export interface Branche {
  slug: string;
  /** Bestemt form til overskrifter, fx "fotografer" */
  flertal: string;
  /** Ental til brødtekst, fx "fotograf" */
  ental: string;
  intro: string;
  pains: { title: string; text: string }[];
  /** Fra opgave til faktura, trin for trin, med et regneeksempel. */
  arbejdsgang?: {
    title: string;
    intro: string;
    steps: { title: string; text: string }[];
  };
  faq: { question: string; answer: string }[];
}

export const BRANCHER: Branche[] = [
  {
    slug: "fotograf",
    flertal: "fotografer",
    ental: "fotograf",
    intro:
      "Som freelancefotograf er selve optagelsen kun toppen af isbjerget: research, kørsel, kulling, redigering og levering æder timerne. Det er præcis de timer, der sjældent når fakturaen.",
    pains: [
      {
        title: "Redigeringstimerne forsvinder",
        text: "En times shoot bliver til tre timers redigering. Uden registrering pr. opgave fakturerer du shootet og forærer redigeringen væk.",
      },
      {
        title: "Kørsel og opsætning",
        text: "Transport, opsætning og nedtagning er arbejdstid. Registrér den pr. kunde, så du kan se om dine pakkepriser reelt hænger sammen.",
      },
      {
        title: "Pakkepriser uden bund",
        text: "Bryllupper og events sælges som pakker. Men ved du hvad din reelle timepris ender på? Uden tidsdata er pakkeprisen et gæt.",
      },
    ],
    faq: [
      {
        question: "Hvad skal en freelancefotograf tage i timen?",
        answer:
          "Regn baglæns: løn, udstyr, forsikring og andre udgifter delt med de timer, du kan fakturere. Tag redigering og kørsel med i pakkeprisen, ellers bliver den reelle timepris langt lavere end den, du aftalte. Timepris-beregneren gør regnestykket for dig.",
      },
      {
        question: "Skal jeg fakturere redigeringstid?",
        answer:
          "Ja, enten som en del af pakkeprisen (prissat ud fra reelle tidsdata) eller som separat linje. Registrér redigering pr. kunde, så du har dokumentationen.",
      },
      {
        question: "Kan jeg sælge klippekort som fotograf?",
        answer:
          "Ja. Klippekort passer perfekt til faste kunder med løbende behov (produktfoto til webshops, content til SoMe). Kunden forudbetaler fx 10 timer, og du trækker fra saldoen.",
      },
    ],
  },
  {
    slug: "udvikler",
    flertal: "udviklere",
    ental: "udvikler",
    intro:
      "Som freelanceudvikler jonglerer du typisk flere kunder, support-afbrydelser og 'lige en hurtig rettelse'. Det er kontekstskiftene og småopgaverne der siver ud af fakturaen, ikke de store funktioner.",
    pains: [
      {
        title: "Support og småfixes",
        text: "Ti minutters bugfix her, et deploy dér. Enkeltvis er de ligegyldige. Over en måned er de fakturerbare dage. Timer-knappen skal være ét klik væk.",
      },
      {
        title: "Flere kunder, samme dag",
        text: "Kontekstskift mellem projekter gør bagudrettet registrering håbløs. Registrér mens du arbejder, med kunde og projekt valgt på forhånd.",
      },
      {
        title: "Estimater uden feedback",
        text: "Uden faktisk tid pr. opgave lærer dine estimater aldrig. Sammenlign estimat og forbrug, og prissæt næste projekt bedre.",
      },
    ],
    faq: [
      {
        question: "Hvad skal en freelanceudvikler tage i timen?",
        answer:
          "Regn baglæns: løn, pension, ferie og udgifter delt med de timer, du kan fakturere. Møder, support og salg er også arbejde, så regn ikke med 37 fakturerbare timer om ugen. Timepris-beregneren gør regnestykket for dig.",
      },
      {
        question: "Hvordan fakturerer jeg support-aftaler?",
        answer:
          "Klippekort er den oplagte model: kunden forudbetaler fx 10 timers support, du trækker registreret tid fra saldoen, og genkøb sker når saldoen er lav.",
      },
      {
        question: "Kan jeg starte timeren fra browseren?",
        answer:
          "Ja. TimeTrack har en browser-extension, hvor du starter timeren med ét klik direkte fra fanen, du arbejder i.",
      },
    ],
  },
  {
    slug: "konsulent",
    flertal: "konsulenter",
    ental: "konsulent",
    intro:
      "Registrér møder, forberedelse, kørsel og opfølgning pr. kunde, og send en faktura, hvor kunden kan se, hvad timerne er gået til. Til dig, der arbejder alene eller er få konsulenter.",
    pains: [
      {
        title: "Forberedelse og opfølgning",
        text: "Mødet varede to timer, men du brugte fire. Uden registrering af forberedelse og opfølgning fakturerer du halvdelen af dit arbejde.",
      },
      {
        title: "Dokumentationskrav",
        text: "Større kunder kræver specifikation: hvad blev der lavet, hvornår, og hvor længe? En rapport pr. periode gør fakturaen uangribelig.",
      },
      {
        title: "Retainer-aftaler der skrider",
        text: "Fast månedligt honorar uden tidsdata bliver til scope creep. Registrér timerne mod aftalen, så du kan genforhandle på fakta.",
      },
    ],
    arbejdsgang: {
      title: "En måned med to kunder",
      intro:
        "Et eksempel: én kunde på timepris og én med klippekort. Tallene er opdigtede.",
      steps: [
        {
          title: "Opret kunden, og sæt timeprisen",
          text: "Slå CVR-nummeret op, og vælg fx 1.100 kr. i timen. Prisen kan være forskellig fra kunde til kunde og fra projekt til projekt.",
        },
        {
          title: "Registrér mødet og det rundt om mødet",
          text: "To timers workshop, en times forberedelse og 45 minutters referat er 3,75 timer. Skriv en kort tekst på hver, for det er den, kunden læser.",
        },
        {
          title: "Lad klippekortet passe sig selv",
          text: "Den anden kunde har købt 20 timer. Hver registrering trækkes fra, og kunden kan selv følge saldoen i kundeportalen.",
        },
        {
          title: "Lav fakturaen den sidste dag i måneden",
          text: "Vælg kunden og perioden. De 3,75 timer bliver til 4.125 kr. ekskl. moms med dato og tekst på hver linje, og timerne kan ikke faktureres to gange.",
        },
      ],
    },
    faq: [
      {
        question: "Hvad koster TimeTrack for en selvstændig konsulent?",
        answer: `Gratis har plads til ${FREE_MAX_ACTIVE_CLIENTS} aktive kunder, med fakturering og klippekort. Har du flere, koster Selvstændig ${PLAN_PRICES.selvstaendig.price} ekskl. moms. ${AFTER_TRIAL_SOLO}`,
      },
      {
        question: "Skal jeg fakturere transporttid?",
        answer:
          "Aftal det på forhånd, og skriv det i aftalen: fuld timepris, en lavere pris eller kun kilometer. Registrér transporten uanset hvad, så du kan se, hvad kunderne langt væk koster dig.",
      },
      {
        question: "Hvordan dokumenterer jeg mine timer over for kunden?",
        answer:
          "Med en timerapport pr. periode med opgavebeskrivelser. I TimeTrack kan kunden også selv følge med i kundeportalen.",
      },
      {
        question: "Skal jeg registrere pr. kunde eller pr. projekt?",
        answer:
          "Begge dele, hvis du kan: kunde, projekt og opgave. Det giver den bedste specifikation til fakturaen.",
      },
      {
        question: "Hvad hvis kunden vil have faste pakker?",
        answer:
          "Brug klippekort med forudbetalte timer, så kunden kan se saldo og historik.",
      },
    ],
  },
  {
    slug: "designer",
    flertal: "designere",
    ental: "designer",
    intro:
      "Som freelancedesigner lever du af kreativt arbejde der er svært at sætte på formel, og netop derfor er tidsdata dit vigtigste værn mod endeløse rettelsesrunder og priser der udhules.",
    pains: [
      {
        title: "Rettelsesrunde 7",
        text: "'Lige en lille justering' er sjældent lille. Registrér tid pr. rettelsesrunde, så du kan håndhæve de to inkluderede runder og fakturere resten.",
      },
      {
        title: "Kreativ tid tæller også",
        text: "Skitser, moodboards og research ER arbejdet. Uden registrering ender 'idéfasen' som gratis tilgift til kunden.",
      },
      {
        title: "Fastpris uden facit",
        text: "Logo til fast pris? Fint, men kun hvis du bagefter kan se om projektet tog 12 eller 40 timer. Ellers gentager du fejlprisen.",
      },
    ],
    faq: [
      {
        question: "Hvad skal en freelancedesigner tage i timen?",
        answer:
          "Regn baglæns: løn, programmer og andre udgifter delt med de timer, du kan fakturere. Research og rettelsesrunder skal med, også når du sælger til fast pris. Timepris-beregneren gør regnestykket for dig.",
      },
      {
        question: "Hvordan undgår jeg endeløse rettelsesrunder?",
        answer:
          "Skriv antal inkluderede runder i aftalen, og registrér tiden pr. runde. Når runde 3 starter, har du både hjemmel og dokumentation til at fakturere ekstra.",
      },
      {
        question: "Fastpris eller timepris som designer?",
        answer:
          "Fastpris fungerer når du kender dit tidsforbrug, og det kræver tidsdata fra tidligere projekter. Mange kombinerer: fastpris på veldefinerede leverancer, timepris (eller klippekort) på løbende arbejde.",
      },
    ],
  },
  {
    slug: "oversaetter",
    flertal: "oversættere",
    ental: "oversætter",
    intro:
      "Som freelanceoversætter afregner du ofte pr. ord eller linje, men din indtjening afgøres af timerne bag. Kender du din reelle timepris pr. opgavetype, ved du hvilke opgaver du skal sige ja til.",
    pains: [
      {
        title: "Ordpris skjuler timeprisen",
        text: "To opgaver til samme ordpris kan give vidt forskellig timeløn: fagsprog, research og formatering æder tiden. Registrér tiden pr. opgave og regn baglæns.",
      },
      {
        title: "Korrektur og revision",
        text: "Kundens 'små ændringer' efter levering er arbejdstid. Registrér dem, så gentagne revisioner kan faktureres eller prises ind.",
      },
      {
        title: "Mange små opgaver",
        text: "Ti opgaver á 45 minutter for fem kunder på én uge. Uden systematisk registrering bliver faktureringen et puslespil med manglende brikker.",
      },
    ],
    faq: [
      {
        question: "Hvordan regner jeg ordprisen om til en timepris?",
        answer:
          "Del prisen for opgaven med de timer, den tog, inklusive research og korrektur. En tekst til 3.000 kr., der tog 5 timer, giver 600 kr. i timen. Registrér tiden pr. opgave, så kan du se, hvilke teksttyper der betaler sig.",
      },
      {
        question: "Ordpris eller timepris?",
        answer:
          "Brancher afregner typisk pr. ord, men DIN beslutning om at tage opgaven bør bygge på timeprisen bag. Tidsdata pr. opgavetype viser hvilke opgaver der betaler sig.",
      },
      {
        question: "Kan jeg bruge klippekort som oversætter?",
        answer:
          "Ja. Faste kunder med løbende behov (webshops, bureauer) kan forudbetale et antal timer, som du trækker fra ved hver opgave. Det fjerner minimums-fakturaer og rykkere.",
      },
    ],
  },
];
