# Sager (håndværk): API til web og mobilapps

Funktionen samler timer, materialer, kørsel, billeder, timeseddel med kundens kvittering og
fakturering på en sag. En sag er et almindeligt projekt; alt virker for alle brancher. Branchen
(`organizations.industry`) styrer kun standarder: ordet "sag" i stedet for "projekt", og om
sagsfelterne vises åbne på projektsiden.

Mobilapps følger i et senere paritetsjob. Denne side beskriver de endpoints, de skal bruge.

## Datamodel

| Tabel / kolonne                                         | Indhold                                                                                                                       | Migration |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------- |
| `organizations.industry`                                | `freelance_it`, `kreativ`, `konsulent`, `haandvaerk`, `andet` eller `null`                                                    | 0177      |
| `organizations.mileage_rate_per_km`                     | Organisationens egen kørselssats i kr. pr. km; `null` = statens takst for turens år (`src/lib/jobs/mileage-rates.ts`, med kilder) | 0177      |
| `projects.site_address`                                 | Arbejdsadresse (fritekst, en linje)                                                                                           | 0178      |
| `project_expenses`                                      | Materialer og udlæg: dato, beskrivelse, antal, enhed, kostpris, avance %, salgspris, moms %, fakturerbar, faktura-id, arkiv    | 0179      |
| `mileage_entries`                                       | Kørsel: dato, fra, til, km, formål, sats (gemt ved oprettelse), fakturerbar, faktura-id, arkiv. Sag er valgfri.                | 0180      |
| `project_files`                                         | Billeder og bilag på sagen, evt. knyttet til en tidspost eller et materiale. Billeder i S3 (som opgavebilleder), PDF i databasen | 0181      |
| `job_timesheets`                                        | Timeseddel: periode, fastfrosset indhold (`snapshot`), status, link-token (kun hash), underskrift (SVG-sti), navn, tidspunkt   | 0182      |
| `invoice_lines.line_kind`, `expense_id`, `mileage_entry_id` | Linjens oprindelse (`time`, `material`, `mileage`, `fixed_price`, `on_account`)                                           | 0183      |
| `invoice_lines.project_id`                              | Sagen bag en linje fra sagen; fast pris- og a conto-linjer summeres til restbeløbet (kreditnotaer kopierer feltet)            | 0184      |

Alle migrationer er additive (nye tabeller og nullable kolonner).

Beløb er ekskl. moms. `vat_rate` på et materiale er købsmomsen på bilaget. Fakturaen lægger
salgsmoms på efter sin egen momsbehandling. Beregningerne ligger i `src/lib/jobs/calc.ts`:
salgspris = kostpris × (1 + avance/100), medmindre der er tastet en salgspris; kørsel = km × sats.
Tal fra web er strenge og læses af `parseDecimalInput`: hele strengen skal være et tal
("1.234,56", "1234,56" og "12.5" er gyldige; "12abc" afvises). Formularen bruger samme funktion.

## Rettigheder

| Handling                                         | Procedure                              | Hvem                                                       |
| ------------------------------------------------ | -------------------------------------- | ---------------------------------------------------------- |
| Se materialer, kørsel, timesedler på en sag      | `moduleReadProcedure("projects")`      | Ejere og admins ser alle medarbejderes, medlemmer egne     |
| Se billeder på en sag                            | `moduleReadProcedure("projects")`      | Alle, der kan læse sagen                                   |
| Registrere materialer, kørsel, billeder, timesedler | `moduleWriteProcedure("time")`      | Som tidsregistrering                                       |
| Rette eller arkivere                             | `moduleWriteProcedure("time")`         | Egne poster (admins alle), kun så længe de ikke er faktureret |
| Fakturakladde                                    | `moduleWriteProcedure("invoices")`     | Som fakturering                                            |
| Branche og kørselssats                           | `orgAdminProcedure`                    | Ejere og admins                                            |

Moduler: hele `jobs.*` kræver projektmodulet, og `jobs.invoicing.*` kræver også
faktureringsmodulet (`guardedRouter` i `routers/index.ts` og `jobs.ts`). Kørsel uden for en sag
og kørselsoversigten (`jobs.mileage.create/update/archive/report/exportCsv`) hører til
tidsregistreringen og er undtaget. Upload og visning af filer kræver også projektmodulet, og
upload kræver et aktivt abonnement som de øvrige skrivninger.

Kvitteringer (`project_files` med `expense_id`) følger udlægget: de vises kun for udlæggets ejer
og for dem, der ser alle medarbejderes tid, både i `jobs.files.list` og i
`GET /api/project-files/<id>`. Billeder uden udlæg er sagens dokumentation og vises for alle, der
kan læse sagen.

Kundebegrænsede medlemmer (`memberClientAccess`) kan kun bruge sager for kunder, de har adgang
til. Det gælder også egne poster: mister et medlem adgangen til kunden, kan det ikke længere åbne
sine timesedler, udstede links eller rette og arkivere sine materialer, ture og billeder på sagen,
og ture og materialer på sagen udelades af medlemmets rapporter. Alt er scopet til `organizationId`. Intet slettes: poster arkiveres, og en sag med
materialer, kørsel, billeder eller timesedler kan kun arkiveres, ikke slettes permanent.

## tRPC (`jobs.*`)

| Procedure                         | Input                                                                                                              | Svar |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---- |
| `jobs.summary`                    | `{ projectId }`                                                                                                    | Antal og beløb for materialer, km og beløb for kørsel, antal billeder |
| `jobs.expenses.list`              | `{ projectId, includeArchived? }`                                                                                  | Materialer med `totals` (kost, salg, dækningsbidrag, købsmoms) og `receipts` |
| `jobs.expenses.create`            | `{ projectId, date, description, quantity?, unit?, unitCost?, markupPercent?, unitPrice?, costIncludesVat?, vatRate?, billable? }` | Rækken. Tal kan være number eller streng med komma |
| `jobs.expenses.update`            | Som `create` med `id` i stedet for `projectId`                                                                     | Rækken |
| `jobs.expenses.archive`           | `{ id, archived? }`                                                                                                | `{ success }` |
| `jobs.mileage.list`               | `{ projectId, includeArchived? }`                                                                                  | Ture med `amount` |
| `jobs.mileage.create` / `update`  | `{ projectId?, date, km, fromAddress?, toAddress?, purpose?, billable? }` (+ `id` ved update)                      | Rækken. Satsen gemmes ved oprettelse |
| `jobs.mileage.archive`            | `{ id, archived? }`                                                                                                | `{ success }` |
| `jobs.mileage.report`             | `{ from, to, userId? }`                                                                                            | Ture og summer pr. medarbejder (godtgørelse) |
| `jobs.mileage.exportCsv`          | `{ from, to, userId? }`                                                                                            | `{ filename, csv }` (semikolon, decimalkomma, BOM) |
| `jobs.expenses.report`            | `{ from, to, userId? }`                                                                                            | Materialer på tværs af sager: `lines`, `projects` (pr. sag) og `totals` med kost, salg, dækningsbidrag, købsmoms og ufaktureret salg |
| `jobs.expenses.exportCsv`         | `{ from, to, userId? }`                                                                                            | `{ filename, csv }` til bogholderen |
| `jobs.files.list`                 | `{ projectId, timeEntryId?, kind? }`                                                                               | Billeder og bilag med `url`, og for billeder på en tidspost `timeEntryDate` og `timeEntryDescription` |
| `jobs.files.update` / `archive`   | `{ id, caption?, tag? }` / `{ id }`                                                                                | `{ success }` |
| `jobs.timesheets.preview`         | `{ projectId, from, to }`                                                                                          | Indholdet (`JobTimesheetSnapshot`) uden at gemme |
| `jobs.timesheets.create`          | `{ projectId, from, to }`                                                                                          | Timesedlen (status `pending`) |
| `jobs.timesheets.list` / `get`    | `{ projectId }` / `{ id }`                                                                                         | Listen har kun status, periode og `totals`; `get` giver indhold (`snapshot`) og underskrift |
| `jobs.timesheets.signOnDevice`    | `{ id, signerName, signature }`                                                                                    | Underskrevet timeseddel (`signedVia: "device"`) |
| `jobs.timesheets.createLink`      | `{ id, expiresInDays? }`                                                                                           | `{ url }` til `/portal/timeseddel/<token>`. Vises én gang |
| `jobs.timesheets.void`            | `{ id }`                                                                                                           | `{ success }` |
| `jobs.invoicing.preview`          | `{ projectId, mode: "time_and_materials" \| "fixed_price", onAccountAmount?, includeExtras? }`                     | Linjer, total, antal ture uden sats, `fixedPriceInvoiced`, `fixedPriceRemaining` og `onAccountExceedsRemaining` |
| `jobs.invoicing.createDraft`      | Som `preview` + `notes?`                                                                                           | `{ invoice, lineCount, total }` |
| `organization.setIndustry`        | `{ industry \| null, onlyIfUnset? }`                                                                               | `{ industry, changed }` |
| `organization.setMileageRate`     | `{ ratePerKm: "3,94" \| null }`                                                                                    | `{ mileageRatePerKm }` |
| `projects.create` / `update`      | `siteAddress` (valgfri; udeladt ved update = uændret)                                                              | |

Offentlige (uden login, med token fra linket): `publicPortal.getJobTimesheet({ token })` og
`publicPortal.signJobTimesheet({ token, signerName, signature })`, rate-limitet pr. IP
(`jobTimesheetLink`, 30 pr. 15 min).

`signature` er SVG-stidata i præcis det format, signaturfeltet skriver: `M x y` fulgt af `M x y`
eller `L x y`, hele tal og ét mellemrum som eneste skilletegn (`SIGNATURE_PATH_FORMAT` i
`src/lib/jobs/signature.ts`), tegnet i et felt på 600 × 200. Serveren afviser alt andet (også
kommaer, dobbelte mellemrum og decimaler), så en underskrift aldrig kan bære markup.
Underskriften skal også indeholde mindst én synlig streg (samlet længde af `L`-stykkerne mindst
10): mellemrum eller enkelttryk (kun `M`) godkendes ikke. Underskrift via link opdaterer kun,
mens linket stadig er det gældende og ikke er udløbet, og et nyt link udstedes kun til en
seddel, der venter.

## Upload af billeder og bilag

`POST /api/upload/project-file` (multipart, login-session):

| Felt          | Påkrævet | Værdi                                   |
| ------------- | -------- | --------------------------------------- |
| `file`        | ja       | JPEG, PNG, WebP, HEIC (højst 10 MB) eller PDF (højst 5 MB) |
| `projectId`   | ja       | Sagens id                               |
| `kind`        | nej      | `photo` (standard) eller `receipt`      |
| `tag`         | nej      | `before` eller `after`                  |
| `caption`     | nej      | Tekst, højst 300 tegn                   |
| `timeEntryId` | nej      | Tidspost på sagen                       |
| `expenseId`   | nej      | Materiale på sagen (kvittering)         |

Billeder skaleres til højst 1920 px JPEG. Med S3 lægges de privat i samme bucket og nøgleform som
opgavebillederne; uden S3 (selvhost) og for PDF gemmes filen i databasen. Upload kræver
skriveadgang til tid, projektmodulet og et aktivt abonnement (svar 403 ellers). Filen hentes med
`GET /api/project-files/<id>`, som kræver login i samme organisation, læseadgang til projekter og
projektmodulet; en kvittering kun for udlæggets ejer og dem, der ser alle medarbejderes tid.

## REST (`/api/v1`)

| Metode og sti                           | Scope         | Svarer til              |
| --------------------------------------- | ------------- | ----------------------- |
| `GET /api/v1/projects/{id}/expenses`    | `projects:read` | `jobs.expenses.list`  |
| `POST /api/v1/projects/{id}/expenses`   | `time:write`  | `jobs.expenses.create`  |
| `GET /api/v1/projects/{id}/mileage`     | `projects:read` | `jobs.mileage.list`   |
| `POST /api/v1/projects/{id}/mileage`    | `time:write`  | `jobs.mileage.create`   |

Projekter i REST-API'et har `siteAddress`. Beskrevet i OpenAPI (`/api/v1/openapi.json`, tag "Jobs").

## Fakturering

- **Tid og materialer:** ufaktureret, fakturerbar og godkendt tid på sagen (ikke klippekort) som én
  linje pr. post, fakturerbare materialer og ture som egne linjer. Tid med en eksplicit anden kunde
  (fx fra før sagen skiftede kunde) kommer ikke med; det samme gælder timesedlen. Ture har altid
  en sats (egen eller statens takst); en sats på 0 springes over og tælles i `skippedMileageCount`.
- **Fast pris:** slutafregningen fakturerer sagens `fixedPrice` minus det, der allerede er
  faktureret som fast pris eller a conto på sagen (ikke-slettede fakturaer, netto efter
  kreditnotaer). Er alt faktureret, er der intet at fakturere. Et a conto-beløb kan ikke overstige
  resten (`BAD_REQUEST`). Tidsposterne røres ikke (de bruges til efterkalkulation).
  `includeExtras` tager fakturerbare materialer og kørsel med.
- Kladden laves i én transaktion: grundlaget læses og låses (`FOR UPDATE`), og materialer og ture
  markeres kun, hvis de stadig ligger på sagen, er fakturerbare, aktive og ledige. Rettelse og
  arkivering af en post lykkes kun, mens den ikke er faktureret.
- Den første faktura i organisationen kræver virksomhedsoplysninger (`COMPANY_PROFILE_REQUIRED`,
  som `invoices.create`); web viser vejen til Indstillinger.
- Underskrevne timesedler for samme kunde, som dækker mindst én af kladdens poster, nævnes i
  fakturaens noter ("Timeseddel 1.12.2026 til 7.12.2026 godkendt af …") og knyttes til fakturaen.
  Sedlens kunde gemmes i `snapshot.clientId`. Sagsadressen står også i noterne. Godkendelsen
  følger kun med, hvis sedlens poster på kladden har præcis det godkendte indhold: dato,
  beskrivelse, timer, antal og enhed, km samt turens kørselstekst (rute, ellers formål) og formål
  (`sheetsCoveredBy` i `src/lib/jobs/timesheet-coverage.ts`). Undtagelse: sedler udstedt før
  formålet blev gemt i snapshottet, sammenlignes kun på kørselsteksten. Har turen adresser, følger
  godkendelsen på en sådan ældre seddel derfor med, selv om formålet er rettet, så længe ruten er
  den samme. Formålet vises ikke via underskriftslinket (`publicPortal.getJobTimesheet`), kun
  kørselsteksten.
- Sletter man kladden, frigives materialer, ture og timesedler igen (som tidsposter); sletter man en
  linje, frigives linjens materiale eller tur.
- Billy-, Dinero- og e-conomic-eksporten tager linjer med `line_kind` `material`, `mileage`,
  `fixed_price` og `on_account` med (`src/lib/jobs/export-lines.ts`). Har fakturaen ingen
  tidsposter, erstatter de standardlinjen med hele beløbet. Totalen afstemmes mod fakturaens gemte
  beløb: afviger summen (en manuel linje, en rettet tidslinje), kommer forskellen med som linjen
  "Øvrige linjer". e-conomics samlede tidslinje bruger fakturaens beløb minus sagens linjer.

## Branche fra signup

`?branche=haandvaerk` på et link til appen gemmes i cookien `tt_branche` som
`<branche>.<tidspunkt>` (`AttributionCapture`). Serveren læser cookien i selve signup-requesten og
sætter branchen på den arbejdsplads, der oprettes til den nye konto (`createPersonalWorkspace` i
`src/lib/auth.ts`). Inviterede brugere og konti, der kobles på en eksisterende organisation, får
ingen branche sat, så en eksisterende organisation skifter aldrig branche af et kampagnelink.
`IndustryFromSignup` sletter cookien, når brugeren er inde i appen. Onboardingen kan sætte branchen
med `organization.setIndustry({ industry, onlyIfUnset: true })`.

## Rapporter

- Kørsel: `/dashboard/mileage` (`jobs.mileage.report`/`exportCsv`), pr. medarbejder til skattefri
  godtgørelse.
- Materialer og udlæg: `/dashboard/reports/materials` (`jobs.expenses.report`/`exportCsv`) med
  kost, salg, dækningsbidrag, købsmoms og ufaktureret salg pr. sag for en periode. Kræver
  rapportmodulet og rollens læseret til både rapporter og projekter.
