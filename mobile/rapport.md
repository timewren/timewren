# RevenueCat i TimeTrack og TimeWren

Begge grene hedder `feat/revenuecat`. Serveren findes i mahope/timetrack på GitHub, appen i mahope/timetrack-app på Forgejo. Ingen PR, deploy, udgivelse, produktionsmigrering, butiksændring eller import er udført.

## Kræver hovedsessionen

1. Opret to projekter hos RevenueCat, **TimeTrack** og **TimeWren**, hver med én iOS-app og én Play-app. Brug Mahope som ejer. Tilføj App Store Connect- og In-App Purchase-nøgler, issuer-id og key-id, og kontrollér Paid Apps Agreement. Angiv den faktiske ikrafttrædelsesdato for Apple Small Business Program fra Apples godkendelse. Datoen er ikke oplyst.
2. Bevar TimeTracks eksisterende produkter og Play-basisplaner. Opret TimeWrens fire abonnementer i hver butik. Saml iOS-planerne i én abonnementsgruppe pr. brand med Solo over Privat. Sæt priser, perioder og lokaliseringer i butikkerne. Play-id’et efter kolon er basisplanen.
3. Forbind Play til RevenueCat med en servicekonto pr. adgangsområde, Android Publisher API og de nødvendige Play-rettigheder til køb og abonnementer. Bekræft legitimationsoplysningerne i RevenueCat. Bevar den eksisterende Play-push. Føj en RevenueCat-subscription til `projects/mahoje/topics/play-timetrack-rtdn`. Opret et separat emne til TimeWren, fx `projects/mahoje/topics/play-timewren-rtdn`, tillad publicering fra Google Play og forbind det til TimeWren-projektet. Send en test for hver pakke.
4. Skift TimeTracks App Store Server Notifications V2 fra app.timetrack.dk til RevenueCats URL for den rigtige app. Sæt først RevenueCats **Forwarding URL** til `https://app.timetrack.dk/api/webhooks/app-store`. Kontrollér videresendelse. TimeWren skal bruge sin egen RevenueCat-URL i App Store Connect. Brug separate sandbox-tests.
5. Opret entitlements `privat` og `solo` i begge projekter. Knyt Privat til privat og Solo til begge. Vælg **Keep with original App User ID** for at forhindre overførsel mellem brugere. Opret offering `default` for Privat og `solo` for Selvstændig. Begge har `$rc_monthly` og `$rc_annual`. Hver pakke kan kun vælge ét produkt pr. butik, derfor to offerings. Appen slår begge op efter navn.

| Projekt | iOS | Android |
|---|---|---|
| TimeTrack | dk.timetrack.app | dk.mahoje.timetrack |
| TimeWren | com.timewren.app | com.mahoje.timewren |

| Projekt og plan | App Store-produkt | Play-produkt med basisplan |
|---|---|---|
| TimeTrack Privat måned | dk.timetrack.app.privat.monthly | privat:monthly |
| TimeTrack Privat år | dk.timetrack.app.privat.yearly | privat:yearly |
| TimeTrack Solo måned | dk.timetrack.app.solo.monthly | solo:monthly |
| TimeTrack Solo år | dk.timetrack.app.solo.yearly | solo:yearly |
| TimeWren Privat måned | timewren_private_monthly | timewren_private_monthly:monthly |
| TimeWren Privat år | timewren_private_yearly | timewren_private_yearly:yearly |
| TimeWren Solo måned | timewren_solo_monthly | timewren_solo_monthly:monthly |
| TimeWren Solo år | timewren_solo_yearly | timewren_solo_yearly:yearly |

6. Sæt `EXPO_PUBLIC_REVENUECAT_IOS_KEY` og `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` i hvert brands buildmiljø. Brug de to offentlige SDK-nøgler fra det rigtige projekt. Uden platformsnøgle skjules køb lokalt. Produktion kræver begge nøgler, hvis EAS_BUILD_PLATFORM ikke er sat. En ny native build bliver nødvendig efter godkendelse.
7. Klargør først webgrenen. Behold `STORE_BILLING_ENABLED=1`, den gamle Apple/Google-verifikation, Play-push og afstemning indtil alle tidligere abonnementer er importeret og afstemt eller udløbet. Ingen ny databasemigration. Kontrollér `MULTIBRAND_ENABLED=1` og `TIMEWREN_APP_ENABLED=1` for TimeWren. Sæt for hvert brand `REVENUECAT_TIMETRACK_WEBHOOK_SECRET`, `REVENUECAT_TIMETRACK_IOS_APP_ID`, `REVENUECAT_TIMETRACK_ANDROID_APP_ID` og tilsvarende med TIMEWREN i stedet for TIMETRACK. Brug forskellige hemmeligheder og RevenueCats interne app-id’er. Konfigurér en abonnementswebhook pr. projekt med Authorization `Bearer <hemmelighed>` til henholdsvis `https://app.timetrack.dk/api/webhooks/revenuecat` og `https://app.timewren.com/api/webhooks/revenuecat`. Kun isolerede testservere må have `REVENUECAT_ALLOW_SANDBOX=1`.
8. Tilføj separat webhook for alle hændelser i begge miljøer til `https://mahope-automation.tail823278.ts.net/notify-relay-revenuecat?projekt=timetrack` og tilsvarende `?projekt=timewren`. Brug relæets egen `RELAY_REVENUECAT_TOKEN` som Authorization efter mahope-automation/docs/notify-relay.md. Tilføj `projekter.timetrack` og `projekter.timewren` i mahope-automation/config/revenuecat.json med felterne `navn`, `rc_projekt`, `app_ids` (begge RevenueCat-app-id’er), `umami_website` og `umami_hostname`. Kontrollér Discord og serverens omsætningsevent. Appen har ingen Umami-klient, så ingen klientevents er sendt eller tilføjet.
9. Følg webrepoets docs/store-billing.md. Gennemgå først `node_modules/.bin/tsx scripts/import-revenuecat.ts` i dry-run. Giv kun importmiljøet APPLE_IAP_KEY_PATH, APPLE_IAP_KEY_ID, APPLE_IAP_ISSUER_ID, REVENUECAT_TIMETRACK_IOS_KEY og REVENUECAT_TIMETRACK_ANDROID_KEY. Efter godkendelse køres samme kommando med `--apply`. [RevenueCats API](https://www.revenuecat.com/docs/api-v1/transactions) kræver Apples signerede transaktion. Scriptet henter den med original-id’et og sender den eller Play-tokenet til /v1/receipts. Kontrollér fejl og afstem aktive abonnementer. Der sendes kun kendte TimeTrack-produkter fra Production. Nye appinstallationer synkroniserer én gang pr. konto efter login med genforsøg ved fejl.
10. Godkend [udkast til vilkår og privatliv](docs/store-billing.md) før offentliggørelse. Kontrollér databehandleraftalen og EU-standardkontraktbestemmelserne. Opdater App Privacy og Play Data safety som beskrevet i README. Vurder især om “ikke koblet” er korrekt, når købet knyttes til et konto-id.
11. Afprøv begge brands på begge platforme med sandbox-køb, pris, afbrudt køb, gendannelse, kontoskift, fornyelse, planskift, refundering og udløb. Kontrollér webplaner, køb fra den anden butik, gamle appversioner og et selvhostet TimeWren-login. Overvåg afviste rc:-hændelser i store_billing_events. En ekstern checkout og et appkøb startet samtidigt kan ikke gøres atomiske på tværs af udbyderne. Afstem konflikter manuelt.

## Review og PR-forslag

**App** — Flyt butikskøb i TimeTrack og TimeWren til RevenueCat

Erstat expo-iap med react-native-purchases. Match butikkens lokaliserede pris med serverens produkter, log ind med bruger-id og kontrollér betalingsstatus igen ved checkout. Webplaner kan kun administreres på web. Gratis funktioner forbliver gratis for alle. Ved første opstart registrerer rc-existing-install, om IS_FIRST_TIME allerede var false. Flaget giver ingen betalte rettigheder. De gamle betalingstests for expo-iap, direkte verifikation og finishTransaction er erstattet af tests for pakker, synkronisering, kontoskift, køb, gendannelse og webblokering. Testen for kontosletning forventer nu kun butikkens navn ved åbning af abonnementslisten. Login- og migrationstests er uændrede. Medtag udkastene fra docs/store-billing.md i reviewet.

**Web** — Handle RevenueCat subscriptions and import legacy store purchases

Apply authenticated events to existing subscriptions, preserve legacy verification and protect web subscriptions. Enable TimeWren products only for compatible clients. Include a dry-run receipt importer. Review the store integration tests, Stripe guard and configuration before rollout.

## Pakkevurdering

RevenueCat vedligeholder react-native-purchases siden 2018. Seneste version 12.4.0 kræver React Native 0.88. Appen bruger 0.81.5, så vi har valgt 11.1.1 fra 30/11/2026, den nyeste stabile med minimum 0.80. Forgængeren 11.1.0 kom 26/11. De samme tre transitive RevenueCat-pakker følger med. purchases-typescript-internal og purchases-js-hybrid-mappings er 20.16.0 fra 30/11 og purchases-js er 1.78.1 fra 23/11. Ingen install-hooks fundet. Gennemgang af JS-pakkerne viste ingen læsning af miljøvariabler eller netværkskald ved import. SDK’et bruger netværket under drift. Konklusion: installér med `--ignore-scripts`.

Forgejo CI bruger secrets TIMETRACK_REVENUECAT_IOS_KEY, TIMETRACK_REVENUECAT_ANDROID_KEY og TIMEWREN_REVENUECAT_ANDROID_KEY til produktionskonfigurationen. Sæt dem før PR-kørslen. Ingen nøgler er indsat i CI eller repoet. Lokal konfigurationsinspektion af billeder og tilladelser bruger kun testværdier.

## Retterunde

Alle fem P1, begge P2 og P3 er taget med. Første synkronisering afventer SDK-svaret og prøver igen efter fejl. Appen kontrollerer kontoen efter SDK-opslaget. Webplaner stopper købet før opslaget. Serveren afviser køb ved pause og betalingsforsøg. Hvis Play ikke sender en afsluttende hændelse efter en betalingsfejl, skal hovedsessionen afstemme ordren med Play, før spærringen fjernes. Venteteksten forsvinder ved serverbekræftelse af det relevante produkt. Typekontrollen kræver revenueCatUserId, når routeren understøtter RevenueCat-input. Begge veje til abonnementslisten bruger kun butiksnavnet.

## Bevis fra første runde

- App, `taskset -c 0-5 pnpm check-all` gav exit 0. 187 suites, 1.900 tests og 3 snapshots bestod. Typecheck, ESLint (34 advarsler), oversættelser, klassenavne, tilladelser og billeder bestod. Jest advarede om en worker, der ikke lukkede normalt. To ekstra pnpm-diagnosekørsler stoppede uden fejltekst. Direkte `TZ=Europe/Copenhagen node --max-old-space-size=1024 node_modules/jest/bin/jest.js --runInBand --detectOpenHandles src/features/billing` gav exit 0 med 26 tests uden åbne handles. Begge platformes produktionskonfiguration blev separat afvist med exit 1 uden SDK-nøgle som forventet.
- Web, `npm run typecheck` og `npm run lint` gav exit 0. Biome rapporterede 16 advarsler i repoet, ingen på de ændrede TS-filer. `npm test` gav exit 1 med 9.535 bestået, 420 sprunget over og to fejl. Miljødokumentationen manglede sandbox-flaget, og fallback.test.ts fik timeout. Efter dokumentationsrettelsen gav `node_modules/.bin/vitest run src/lib/timewren-docs/__tests__/content.test.ts src/i18n/__tests__/fallback.test.ts` exit 0, 48 bestået. Ingen ny fuld webkørsel.
- `node_modules/.bin/vitest run src/lib/store-billing/ src/lib/billing/__tests__/timewren-checkout.test.ts` gav exit 0, 150 tests med isoleret PostgreSQL 18 efter lokal db:migrate. Containeren blev fjernet. Ingen produktionsdata. De første nye tests fejlede ved modulindlæsning før implementering. Der var ingen mutationstest af de øvrige nye tests.
- Ingen native simulator eller tilsluttet enhed på denne Linux-worker, derfor ingen skærmbilleder. UI er testet med React Native Testing Library. Ingen release, rigtig butik, RevenueCat-projekt, live webhook eller rigtig import afprøvet.

## Bevis fra retterunden

- Webcommit `cb9fe7a5f`. `npm run typecheck` og `npm run lint` gav exit 0 med 16 lintadvarsler. `taskset -c 6-13 npm test` gav exit 0 med 9.541 beståede og 421 oversprungne tests. `node_modules/.bin/vitest run src/lib/store-billing` bestod med 121 tests efter `npm run db:migrate` på isoleret lokal Postgres 18. Før rettelsen tillod routeren et nyt køb under pause, og to webhooktests for betalingsfejl fejlede.
- Appen fejlede før rettelsen på kontoskift, manglende svar fra synkroniseringen og venteteksten. Uden købsværnet fejlede webplantesten på ét uventet SDK-kald. Værnet blev genindsat. `pnpm test --runInBand --detectOpenHandles src/features/billing src/features/settings/delete-account-screen.test.tsx` bestod med 46 tests. Ny besked om pause og betalingsforsøg på dansk, engelsk, tysk og spansk. Første fulde kørsel fangede manglende tysk og spansk samt en lintfejl. Efter rettelse bestod `taskset -c 0-5 pnpm check-all` med 1.903 tests i 187 suiter, typecheck, oversættelser og lint med 34 advarsler.
- En separat typekontrol mod webgrenen afslørede inkompatible interne tRPC-typer. Med appens @trpc/server som fælles typekilde bestod `tsc --noEmit` også mod webgrenen. Den normale kontrol bruger den ældre webrouter.
- Ingen native builds, simulator, skærmbilleder eller rigtige køb. Test begge brands på iOS og Android i sandbox før udgivelse.
