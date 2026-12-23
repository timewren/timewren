#!/usr/bin/env node
/**
 * Laver de to PDF-skabeloner i public/skabeloner:
 *   klippekort-aftale.pdf  samme syv afsnit som klippekort-aftale.docx, plus et
 *                          klippekort med 20 felter til at udfylde i hånden
 *   timeseddel-uge.pdf     samme felter som timeseddel-uge.xlsx, til print
 *
 * Ret teksten her, når Word- eller Excel-filen rettes, og kør:
 *   node scripts/marketing/skabelon-pdf.mjs
 */
import { createWriteStream } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import {
  SCHIBSTED_BOLD_BASE64,
  SCHIBSTED_REGULAR_BASE64,
} from "../../src/lib/pdf/fonts/schibsted-grotesk.ts";

const OUT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../public/skabeloner",
);
const INK = "#1b1f1d";
const MUTED = "#5b625e";
const GREEN = "#1E5B47";
const LINE = "#b9c0bb";
const LEFT = 56;
const RIGHT = 595.28 - 56;
const WIDTH = RIGHT - LEFT;

function open(file, title, layout = "portrait") {
  const doc = new PDFDocument({
    size: "A4",
    layout,
    margin: 0,
    lang: "da-DK",
    info: {
      Title: title,
      Author: "TimeTrack",
      // Fast dato, så filen er ens, hver gang den laves.
      CreationDate: new Date("2026-12-22T00:00:00Z"),
    },
  });
  // docs/BRAND.md: Schibsted Grotesk i alt, også PDF.
  doc.registerFont("regular", Buffer.from(SCHIBSTED_REGULAR_BASE64, "base64"));
  doc.registerFont("bold", Buffer.from(SCHIBSTED_BOLD_BASE64, "base64"));
  doc.pipe(createWriteStream(join(OUT, file)));
  return doc;
}

const text = (doc, value, x, y, options = {}) => {
  const { size = 10.5, bold = false, color = INK, ...rest } = options;
  doc
    .font(bold ? "bold" : "regular")
    .fontSize(size)
    .fillColor(color)
    .text(value, x, y, { lineGap: 2, ...rest });
  return doc.y;
};
const rule = (doc, x1, y, x2) =>
  doc.moveTo(x1, y).lineTo(x2, y).lineWidth(0.7).strokeColor(LINE).stroke();

/** Ledetekst og en linje at skrive på. */
function field(doc, label, y, x = LEFT, to = RIGHT, labelWidth = 178) {
  text(doc, label, x, y);
  rule(doc, x + labelWidth, y + 13, to);
  return y + 27;
}

function footer(doc, value, y = 800) {
  text(doc, value, LEFT, y, { size: 8.5, color: MUTED, width: WIDTH });
}

function agreement() {
  const doc = open("klippekort-aftale.pdf", "Klippekort-aftale");
  text(doc, "Klippekort-aftale", LEFT, 50, { size: 22, bold: true });
  text(
    doc,
    "Aftale om forudbetalt timepakke (klippekort) mellem nedenstående parter.",
    LEFT,
    80,
    { color: MUTED },
  );

  let y = 112;
  const heading = (value) => {
    text(doc, value, LEFT, y, { size: 12, bold: true, color: GREEN });
    y += 21;
  };
  const paragraph = (value) => {
    y = text(doc, value, LEFT, y, { width: WIDTH }) + 5;
  };

  heading("1. Parter");
  y = field(doc, "Leverandør (navn, CVR)", y);
  y = field(doc, "Kunde (navn, CVR)", y) + 4;
  heading("2. Klippekortet");
  y = field(doc, "Antal timer", y);
  y = field(doc, "Pris pr. time, ekskl. moms", y);
  y = field(doc, "Samlet pris, ekskl. moms", y);
  y = field(doc, "Gyldig til (fx 12 måneder)", y) + 4;
  heading("3. Anvendelse og trækning");
  y = field(doc, "Timerne kan bruges til", y);
  y = field(doc, "Mindste trækning, fx 15 min.", y);
  y = field(doc, "Transporttid afregnes med", y);
  paragraph(
    "Leverandøren registrerer forbrugt tid pr. opgave og trækker den fra saldoen. Kunden får en opgørelse over forbrug og restsaldo hver måned, medmindre andet er aftalt.",
  );
  y += 6;
  heading("4. Betaling");
  paragraph(
    "Klippekortet faktureres ved aftalens indgåelse med en betalingsfrist på ____ dage. Timerne kan bruges, når betalingen er modtaget.",
  );
  y += 6;
  heading("5. Udløb og refusion");
  paragraph(
    "Ubrugte timer udløber, når gyldighedsperioden slutter, og refunderes ikke, medmindre andet aftales skriftligt. Leverandøren giver besked, når saldoen er lav, og senest 30 dage før udløb.",
  );
  y += 6;
  heading("6. Øvrige vilkår");
  paragraph(
    "Opgaver uden for klippekortet kræver en særskilt aftale. Prisen reguleres ikke i gyldighedsperioden. Dansk ret finder anvendelse.",
  );
  y += 6;
  heading("7. Underskrifter");
  y = field(doc, "Leverandør, dato og navn", y + 4);
  field(doc, "Kunde, dato og navn", y + 4);
  footer(
    doc,
    "Skabelon fra timetrack.dk. Skabelonen er et udgangspunkt og ikke juridisk rådgivning.",
  );

  // Side 2: klippekortet, 20 felter i fire rækker.
  doc.addPage();
  text(doc, "Klippekort", LEFT, 50, { size: 22, bold: true });
  text(
    doc,
    "Sæt et kryds eller en dato for hver time, der er brugt. Skriv opgaven i listen nedenfor.",
    LEFT,
    80,
    { color: MUTED },
  );
  field(doc, "Kunde", 116, LEFT, LEFT + 290, 44);
  field(doc, "Udløber", 116, LEFT + 310, RIGHT, 50);
  const cell = WIDTH / 5;
  for (let i = 0; i < 20; i++) {
    const x = LEFT + (i % 5) * cell;
    const top = 152 + Math.floor(i / 5) * 62;
    doc
      .roundedRect(x + 3, top, cell - 6, 54, 6)
      .lineWidth(1)
      .strokeColor(GREEN)
      .stroke();
    text(doc, String(i + 1), x + 10, top + 7, { size: 9, color: MUTED });
  }
  const columns = [
    ["Dato", LEFT, 70],
    ["Opgave", LEFT + 78, 250],
    ["Brugte timer", LEFT + 336, 70],
    ["Timer tilbage", LEFT + 412, 72],
  ];
  const head = 418;
  for (const [label, x] of columns)
    text(doc, label, x, head, { size: 9.5, bold: true });
  for (let i = 0; i < 14; i++) {
    const line = head + 17 + i * 24;
    for (const [, x, w] of columns) rule(doc, x, line, x + w);
  }
  footer(doc, "Skabelon fra timetrack.dk.");
  doc.end();
}

function timesheet() {
  const doc = open("timeseddel-uge.pdf", "Timeseddel for en uge");
  text(doc, "Timeseddel", LEFT, 50, { size: 22, bold: true });
  field(doc, "Navn", 96, LEFT, LEFT + 230, 78);
  field(doc, "Uge og år", 96, LEFT + 250, RIGHT, 62);
  field(doc, "Kunde/projekt", 126, LEFT, RIGHT, 78);

  const widths = [62, 58, 48, 48, 60, 50];
  const heads = ["Dag", "Dato", "Start", "Slut", "Pause (min)", "Timer"];
  widths.push(WIDTH - widths.reduce((a, b) => a + b, 0));
  heads.push("Hvad har du lavet?");
  const rows = [
    "Mandag",
    "Tirsdag",
    "Onsdag",
    "Torsdag",
    "Fredag",
    "Lørdag",
    "Søndag",
  ];
  const top = 172;
  const height = 42;
  doc.rect(LEFT, top, WIDTH, 24).fill("#eef3f0");
  let x = LEFT;
  heads.forEach((label, i) => {
    text(doc, label, x + 6, top + 8, { size: 9, bold: true, lineBreak: false });
    x += widths[i];
  });
  rows.forEach((day, r) => {
    const y = top + 24 + r * height;
    text(doc, day, LEFT + 6, y + 15, { size: 10 });
  });
  const bottom = top + 24 + rows.length * height;
  for (let r = 0; r <= rows.length; r++)
    rule(doc, LEFT, top + 24 + r * height, RIGHT);
  rule(doc, LEFT, top, RIGHT);
  x = LEFT;
  for (const w of [0, ...widths]) {
    x += w;
    doc
      .moveTo(x, top)
      .lineTo(x, bottom)
      .lineWidth(0.7)
      .strokeColor(LINE)
      .stroke();
  }
  text(doc, "I alt", LEFT + 220, bottom + 14, { size: 11, bold: true });
  rule(doc, LEFT + 276, bottom + 27, LEFT + 326);

  let y = bottom + 60;
  text(doc, "Bemærkninger", LEFT, y, { size: 10, bold: true });
  for (let i = 1; i <= 3; i++) rule(doc, LEFT, y + 10 + i * 24, RIGHT);
  y += 118;
  field(doc, "Medarbejder, dato og navn", y, LEFT, RIGHT, 168);
  field(doc, "Leder eller kunde, dato og navn", y + 34, LEFT, RIGHT, 168);
  footer(
    doc,
    "Timer = slut minus start minus pause. 7 timer og 30 minutter er 7,5. Skabelon fra timetrack.dk.",
  );
  doc.end();
}

agreement();
timesheet();
