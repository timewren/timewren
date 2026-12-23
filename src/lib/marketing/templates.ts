/**
 * De gratis skabeloner i public/skabeloner. /skabeloner viser dem alle, og de
 * enkelte sider viser deres egne, så en ny fil kun skrives ét sted.
 * PDF'erne laves af scripts/marketing/skabelon-pdf.mjs.
 */
export type Template = {
  file: string;
  format: "Excel" | "Word" | "PDF";
  title: string;
  description: string;
  /** Siden, der forklarer skabelonen. */
  page?: string;
};

export const TEMPLATES = {
  "timeseddel-uge": {
    file: "/skabeloner/timeseddel-uge.xlsx",
    format: "Excel",
    title: "Timeseddel for en uge",
    description:
      "Start, slut og pause pr. dag. Arket regner timerne og ugens sum ud.",
    page: "/timeseddel-skabelon",
  },
  "timeseddel-pdf": {
    file: "/skabeloner/timeseddel-uge.pdf",
    format: "PDF",
    title: "Timeseddel til print",
    description: "Den samme uge på ét A4-ark med plads til underskrifter.",
    page: "/timeseddel-skabelon",
  },
  "timeregistrering-maaned": {
    file: "/skabeloner/timeregistrering-maaned.xlsx",
    format: "Excel",
    title: "Timeregistrering for en måned",
    description:
      "Kunde, opgave, timer og timepris på hver linje. Beløb og totaler regnes ud.",
    page: "/timeregistrering-excel",
  },
  "faktura-skabelon": {
    file: "/skabeloner/faktura-skabelon.xlsx",
    format: "Excel",
    title: "Faktura med dansk moms",
    description:
      "Dansk faktura med de lovpligtige felter, fakturalinjer og 25 % moms.",
    page: "/faktura-skabelon",
  },
  "klippekort-aftale": {
    file: "/skabeloner/klippekort-aftale.docx",
    format: "Word",
    title: "Klippekort-aftale",
    description:
      "Aftale om forudbetalte timer: pris, gyldighed, trækning og udløb. Kan rettes.",
    page: "/blog/klippekort-skabelon",
  },
  "klippekort-saldo": {
    file: "/skabeloner/klippekort-saldo.xlsx",
    format: "Excel",
    title: "Klippekort-saldo",
    description:
      "Skriv købte og brugte timer. Arket regner ud, hvor mange der er tilbage.",
    page: "/blog/klippekort-skabelon",
  },
  "klippekort-pdf": {
    file: "/skabeloner/klippekort-aftale.pdf",
    format: "PDF",
    title: "Klippekort-aftale til print",
    description:
      "Aftalen til at udfylde i hånden, med et klippekort med 20 felter på side 2.",
    page: "/blog/klippekort-skabelon",
  },
  "tilbud-skabelon": {
    file: "/skabeloner/tilbud-skabelon.docx",
    format: "Word",
    title: "Tilbudsskabelon",
    description:
      "Opgave, leverancer, pris, forudsætninger, rettelsesrunder og accept.",
  },
} as const satisfies Record<string, Template>;

export type TemplateKey = keyof typeof TEMPLATES;
export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];
