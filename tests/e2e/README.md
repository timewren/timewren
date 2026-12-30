# TimeTrack E2E-tests (Playwright)

Et lille, pålideligt kernesæt frem for fuld dækning. Den gamle suite fra
TimeCraft-æraen ligger stadig her, men er markeret `test.skip` med en
begrundelse øverst i hver fil — genoplives spec for spec efter behov.

## Kernesættet

| Fil                    | Dækker                                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.setup.ts`        | Registrér → bekræft e-mail (DB) → log ind → onboarding/trial → tour afvist. Gemmer sessionen i `.auth/<kørsel>/user.json` (gitignored)                |
| `core-flow.spec.ts`    | Opret kunde → projekt → tidspostering → ses i listen; beskyttede ruter; forkert adgangskode                                                  |
| `gratis-limit.spec.ts` | Egen bruger på Gratis: 4. aktive kunde blokeres med den rolige note, og serveren afviser                                                     |
| `dashboard-shell.spec.ts` | Log ud, brugerskift, udløbet session, manglende forbindelse, organisationsskift, udløbet prøve og forfalden betaling. Køres med og uden `DASHBOARD_SERVER_SHELL=1` |
| `public-pages.spec.ts` | `/`, `/pricing`, `/privat`, `/selvstaendig`, `/teams-og-bureauer`, `/virksomheder` loader uden konsolfejl; `/offline` hydrerer uden mismatch |
| `calendar-navigation.spec.ts` | Kalenderens pile flytter ét trin pr. klik i uge- og dagsvisning, begge pile som første klik efter sideindlæsning og første klik på den modsatte pil; vedhæfter skærmbilleder (#1403) |
| `accept-invitation.spec.ts` | Invitationssiden som nyt medlem, som eksisterende medlem, med et ældre link og med et ugyldigt link: ét kald pr. link. Tilmelding fra linket, bekræftet i samme browser, også når teamet er fuldt: prøv igen, næste login og eget arbejdsområde (kræver serverens `BETTER_AUTH_SECRET`) |
| `check-in.spec.ts` | Fremmødeboksen i to faner: den fane, der ikke ved, at man er checket ind eller ud i den anden, siger det og skifter knap; ét check-ind i databasen; gemmer skærmbilleder (#1727) |
| `mobile-nav.spec.ts`   | Bundmenuen ved 360 px: seks punkter med Klippekort, trykflader på mindst 44 px og tekst inden for sit felt; vedhæfter skærmbilleder i lys og mørk |

`helpers.ts` eksporterer en `test`-fixture, der blokerer alle eksterne requests
(Google Ads, Umami, Sentry …) og giver hver test sin egen `x-forwarded-for`,
så better-auths login-rate-limit ikke rammer ved gentagne kørsler.


Nye konti bruger en unik `+e2e-…@example.invalid`-adresse, så de genkendes
som testkonti. Testenes egne brugere ryddes op i fixture-teardown. Den fælles
setup-konto ryddes op, efter alle afhængige tests er færdige.

Før setup gemmer sessionen, kontrollerer det, at kontoen har rollen `user`,
at sessionens `activeOrganizationId` er tomt, og at organisationen har en
prøveperiode eller et aktivt abonnement. tRPC bruger den primære organisation
til at finde abonnementet for den session. En test holder også oprettelsen af
prøveperioden tilbage og kontrollerer, at kundeformularen først åbner bagefter.

## Kørsel lokalt

1. PostgreSQL med skemaet pushet: `npm run docker:up && npm run db:push`
   (eller en vilkårlig lokal Postgres via `DATABASE_URL`).
2. `DATABASE_URL` skal være sat i shell'en eller i `.env.local` — testene
   markerer e-mail som bekræftet og sætter Gratis-tieren direkte i DB.
3. `npm run test:e2e` — starter dev-serveren med registrering slået til
   (se `webServer` i `playwright.config.ts`), eller genbruger en dev-server,
   der allerede kører på port 3000. Ved genbrug skal serveren have samme
   miljø som Playwright, herunder `ADMIN_EMAIL=instance-admin@example.invalid`,
   så testkonti ikke bliver gjort til instansadmin på en tom database.
   `npm test` kører enhedstestene og kræver
   ingen database; E2E-suiten har sit eget script, fordi den kræver Postgres.

Kør mod en lokal database med eksterne nøgler (Resend, Stripe, OpenAI,
Alunta, Sentry) tomme, så intet rammer produktionstjenester. Uden
`RESEND_API_KEY` fejler afsendelsen af bekræftelsesmailen stille, og signup
lykkes stadig.

Kør kernetesten med `npx playwright test tests/e2e/core-flow.spec.ts --retries=0`.
Den fulde filsti afgrænser testen, også hvis worktree-mappen hedder noget med
`core-flow`. Brug eventuelt `--headed` til at vise browseren.

## Mod et bygget image

`scripts/e2e/release-smoke.sh <image>` starter en tom PostgreSQL 18 og imaget på
ledige porte og kører `core-flow.spec.ts` og `check-in.spec.ts` mod det. CI gør
det samme før hver udgivelse (`docs/RELEASING.md`). `E2E_BASE_URL` peger testene på en app, der
allerede kører, så Playwright ikke starter en dev-server.

Andre varianter: `npx playwright test --ui`, `npm run test:report`.
