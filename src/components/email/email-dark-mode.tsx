import { type BrandKey, getBrandConfigs } from "@/lib/brands/registry";
import { MAIL_DARK, MAIL_STATUS_DARK } from "./brand";

/**
 * Mørk tilstand for TimeTracks mails (EmailShell + PersonalEmailLayout).
 *
 * Mailene er designet lyse med faste farver. Klienter der læser
 * `prefers-color-scheme` (Apple Mail, iOS Mail, Outlook.com) får her den
 * mørke palet fra tokens via klasse-hooks; Outlook Android får de samme
 * regler under `[data-ogsc]`/`[data-ogsb]`. Gmail ignorerer det og viser
 * enten den lyse version eller inverterer selv; de faste farver er valgt,
 * så begge dele kan læses.
 */
const D = MAIL_DARK;
const STATUS = Object.entries(MAIL_STATUS_DARK);

/** Farve-regler (forgrund): `p` er tom eller `[data-ogsc] `. */
function colorRules(p: string) {
  return [
    `${p}.tt-card h1, ${p}.tt-card h2, ${p}.tt-card strong { color: ${D.text} !important; }`,
    `${p}.tt-card p, ${p}.tt-card td, ${p}.tt-card th, ${p}.tt-card div, ${p}.tt-card li { color: ${D.text} !important; }`,
    `${p}.tt-card .tt-kv-label, ${p}.tt-card .tt-muted, ${p}.tt-footer p, ${p}.tt-header .tt-muted { color: ${D.muted} !important; }`,
    `${p}.tt-card .tt-kv-value { color: ${D.text} !important; }`,
    // Brødtekst-links bliver lyse; knapper (links med baggrund) har egne regler.
    `${p}.tt-card a:not([style*="background"]), ${p}.tt-footer a { color: ${D.brand} !important; }`,
    `${p}.tt-header .tt-wordmark { color: ${D.text} !important; }`,
    `${p}.tt-card a.tt-btn { color: ${D.onBrand} !important; }`,
    `${p}.tt-card a.tt-btn-secondary { color: ${D.text} !important; }`,
    // Statusord, fx "Over fristen". Inline-farven er til lys baggrund.
    ...STATUS.map(
      ([tone, s]) =>
        `${p}.tt-card .tt-status-${tone} { color: ${s.text} !important; }`,
    ),
  ];
}

/** Baggrunds-regler: `p` er tom eller `[data-ogsb] `. */
function backgroundRules(p: string) {
  return [
    `${p}.tt-body, ${p}.tt-body > table > tbody > tr > td, ${p}.tt-page { background-color: ${D.page} !important; }`,
    `${p}.tt-card { background-color: ${D.card} !important; }`,
    // Lyse flader i kortet (callouts, nøgletal, kodebokse) bliver hævede
    // mørke flader. Knapper og klippekortets huller har egne regler.
    `${p}.tt-card table[style*="background"]:not(.tt-keep), ${p}.tt-card td[style*="background"]:not(.tt-btn-td):not(.tt-hul):not(.tt-status-box), ${p}.tt-card div[style*="background"], ${p}.tt-card p[style*="background"] { background-color: ${D.surface} !important; }`,
    `${p}.tt-card td.tt-btn-td, ${p}.tt-card a.tt-btn { background-color: ${D.brand} !important; }`,
    `${p}.tt-card td.tt-btn-td-secondary, ${p}.tt-card a.tt-btn-secondary { background-color: transparent !important; border-color: ${D.edge} !important; }`,
    `${p}.tt-card td.tt-hul-brugt { background-color: ${D.brand} !important; border-color: ${D.brand} !important; }`,
    `${p}.tt-card td.tt-hul-halv { background-color: ${D.brandLight} !important; border-color: ${D.brand} !important; }`,
    `${p}.tt-card td.tt-hul-tom { background-color: transparent !important; border-color: ${D.brand} !important; }`,
    `${p}.tt-card td, ${p}.tt-card th, ${p}.tt-card div, ${p}.tt-card table, ${p}.tt-card hr, ${p}.tt-card { border-color: ${D.line} !important; }`,
    // Advarsels- og bekræftelsesbokse beholder deres farve
    ...STATUS.map(
      ([tone, s]) =>
        `${p}.tt-card td.tt-status-box.tt-box-${tone} { background-color: ${s.bg} !important; border-color: ${s.border} !important; }`,
    ),
  ];
}

/**
 * TimeWrens grønne på knapper, links og klippekort. Skabelonerne har TimeTracks
 * farve inline (og i `bgcolor` til Outlook); klienter, der læser stylesheets,
 * får brandets egen. Står før mørk tilstand, som bruger samme selektorer og
 * derfor stadig vinder.
 */
function brandRules(key: BrandKey): string {
  if (key === "timetrack") return "";
  const { primary, primaryLight } = getBrandConfigs()[key].colors;
  return [
    `.tt-card td.tt-btn-td, .tt-card a.tt-btn { background-color: ${primary} !important; border-color: ${primary} !important; }`,
    `.tt-card a:not([style*="background"]) { color: ${primary} !important; }`,
    `.tt-card td.tt-hul-brugt { background-color: ${primary} !important; border-color: ${primary} !important; }`,
    `.tt-card td.tt-hul-halv { background-color: ${primaryLight} !important; border-color: ${primary} !important; }`,
    `.tt-card td.tt-hul-tom { border-color: ${primary} !important; }`,
    `.tt-card td.tt-status-box.tt-box-success { background-color: ${primaryLight} !important; border-color: ${primary} !important; }`,
  ].join("\n");
}

export const emailDarkModeCss = [
  ":root { color-scheme: light dark; supported-color-schemes: light dark; }",
  "@media (prefers-color-scheme: dark) {",
  ...colorRules(""),
  ...backgroundRules(""),
  "}",
  ...colorRules("[data-ogsc] "),
  ...backgroundRules("[data-ogsb] "),
  // Nøgletallene står side om side; på en smal skærm under hinanden, så lange
  // beløb ikke gør mailen bredere end skærmen.
  "@media only screen and (max-width: 480px) {",
  ".tt-stats td { box-sizing: border-box !important; display: block !important; margin: 0 0 8px !important; width: 100% !important; }",
  ".tt-stats td.tt-stats-gap { display: none !important; }",
  "}",
].join("\n");

/** Meta-tags + stylesheet til `<Head>`. */
export function EmailDarkModeHead({ brandKey }: { brandKey: BrandKey }) {
  return (
    <>
      <meta name="color-scheme" content="light dark" />
      <meta name="supported-color-schemes" content="light dark" />
      <meta name="x-apple-disable-message-reformatting" />
      <meta
        name="format-detection"
        content="telephone=no, date=no, address=no, email=no"
      />
      <style>
        {[brandRules(brandKey), emailDarkModeCss].filter(Boolean).join("\n")}
      </style>
    </>
  );
}
