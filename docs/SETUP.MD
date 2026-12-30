# Lokal opsætning

Kort guide til at køre TimeTrack/TimeWren lokalt. Selvhosting (Docker Compose, Coolify, Dokploy, Helm) står i [self-hosting.md](self-hosting.md).

## Kom i gang

```bash
npm install
cp .env.example .env.local   # sæt DATABASE_URL, BETTER_AUTH_SECRET, NEXT_PUBLIC_APP_URL, CRON_SECRET
npm run dev:setup            # docker (Postgres) + migrate + seed + dev-server
```

Trin for trin: `npm run docker:up`, `npm run db:migrate`, `npm run dev`.

## Skemaet

Alle tabeller (ca. 170) er defineret i `src/lib/db/schema.ts` (Drizzle). Det er den eneste kilde; denne fil gengiver det ikke.

- Ny migration efter skemaændring: `npm run db:generate` (filer i `drizzle/`).
  Drizzle bruger det aktuelle klokkeslæt som `when` i `drizzle/meta/_journal.json`.
  Hvis den nye posts `when` er mindre end eller lig med den foregående posts,
  sæt den nye værdi til den foregående plus 1, inden du kører migrationen.
  Er der imens kommet en nyere migration på `main`, så flyt din post sidst i journalen, og sæt dens `when` højere end den nyeste på `main`. Ellers springer Drizzle den over uden fejl i databaser, der er opdateret.
  Kontrollér journalen med `node scripts/check-migration-journal.mjs`; den sammenligner også med `origin/main`.
  Drizzle nummererer efter den sidste posts `idx` plus 1, ikke efter filnavnene, så nummeret kan være brugt, og en ældre `drizzle/meta/NNNN_snapshot.json` kan blive overskrevet. Kontrollér derfor `git status` lige efter `db:generate`:
  1. Omdøb den nye SQL-fil, dens snapshot og dens `tag` i journalen til det højeste nummer blandt filerne i `drizzle/` og `drizzle/meta/` plus 1.
  2. Blev en eksisterende snapshot-fil overskrevet, så gendan den bagefter med `git restore drizzle/meta/NNNN_snapshot.json`.
  3. Kør `npm run db:generate` igen. Den skal svare "No schema changes"; Drizzle sammenligner med det snapshot, der står sidst i navneorden.
- Nye migrationer skal være expand-only: `node scripts/check-migration-safety.mjs` (regler og undtagelser i [RELEASING.md](RELEASING.md)).
- Kør migrationer: `npm run db:migrate` (sikker tilstand). `db:push` er kun til lokal udvikling.
- Container og Helm sætter `MIGRATE_ON_START=1` (se `docker-compose.yml` og `charts/timewren/templates/app.yaml`), så migrationer kører ved opstart. Uden variablen kører de ikke af sig selv. Kør dem da i containeren med `node scripts/runtime/migrate-safe.mjs` (arbejdsmappe `/app`, fx `docker compose exec app node scripts/runtime/migrate-safe.mjs`); imaget har hverken npm eller tsx. Fra en kildekode-checkout bruges `npm run deploy:migrate`.

## Cron-sidecaren i prod

Tidsplanen står i `cron/entrypoint.sh`, og imaget bygges af `cron/`. Intet skal bygges eller pushes i hånden:

1. Push til `main` bygger og pusher `ghcr.io/mahope/timetrack-cron:main` (`.github/workflows/docker-build.yml`). Det deployes ikke.
2. Autodeploy er slået fra på appen og cron-sidecaren, så prod får først en ny version, når nogen udlægger den i Dokploy, se [RELEASING.md](RELEASING.md#deploying-production). Et udgivelses-tag (`vX.Y.Z`) pusher `:latest`, og deploy-jobbet i `ci.yml` beder derefter Dokploy om at udlægge appen og cron-sidecaren igen med de images, der er valgt dér, efter de samme checks. Det kræver secret'en `DOKPLOY_CRON_APP_ID`; mangler den, viser kørslen en advarsel, og sidecaren bliver på det gamle image.

En ændring i `cron/**` når altså først prod ved næste udgivelse.

Et nyt job skal have en rute i `src/app/api/cron/`, en linje i `cron/entrypoint.sh`, et interval i `src/lib/cron/expected-schedule.ts` og en række i [cron-jobs.md](cron-jobs.md). `crontab-consistency.test.ts` fejler, hvis en af dem mangler.

Drift i prod fanger stabilitetsvagten (`cron_stale`): den holder `expected-schedule.ts` op mod `cron_job_logs` og alarmerer på Discord, når et job er gået i stå eller aldrig er kommet i gang. Fristen for et job, der aldrig har kørt, er ét interval plus højst to døgn (mindst en time, `ai-suggestions` fire døgn). For månedsjobbene `vacation-accrual` og `monthly-summary` kan alarmen derfor komme op til en måned efter den første mistede kørsel d. 1., fordi vagten ser på `cron_job_logs` og ikke på sidecarens crontab. Se [runbooken](runbooks/timer-fejlsoegning.md#i-cron-job-kører-ikke-cron_stale).

## Tests

- `npm test`: enhedstests (Vitest), ingen database nødvendig.
- `npm run test:e2e`: Playwright-kernesættet, kræver Postgres. Se [tests/e2e/README.md](../tests/e2e/README.md).

## Dashboardets skal fra serveren (`DASHBOARD_SERVER_SHELL`)

Slået fra som standard. Uden flaget henter browseren først sessionen, så profil
og abonnement, og først derefter sidens egne data. Med `DASHBOARD_SERVER_SHELL=1`
slår `src/lib/dashboard/initial-shell.ts` skallens data op, mens HTML'en laves,
og browseren begynder med dem i cachen. Den tjekker stadig selv sessionen
bagefter. Fejler ét af opslagene, eller tager de over et sekund, følger siden den
almindelige vej. Sessionens token sendes aldrig med.

Flaget læses ved kørsel, så det kan slås til og fra med en genstart. Kør
`tests/e2e/dashboard-shell.spec.ts` begge veje, når skallen eller login ændres:
med `E2E_SERVER_SHELL=1`, når serveren kører med flaget.
