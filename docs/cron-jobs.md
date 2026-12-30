# Cron Jobs Configuration

Alle cron jobs kræver `CRON_SECRET` environment variabel sat i Dokploy.

## Environment Variable

```bash
CRON_SECRET=your-secure-random-string-here
```

Generer en sikker secret:
```bash
openssl rand -hex 32
```

---

## Deployment

Cron jobs køres via en dedikeret **cron sidecar container** (`cron/Dockerfile`) der bygges og pushes som `ghcr.io/mahope/timetrack-cron` via GitHub Actions. `:latest` flytter og redeployes kun ved en udgivelse, se [SETUP.MD](SETUP.MD#cron-sidecaren-i-prod).

### Dokploy Setup

1. Opret en ny **Application** i Dokploy
2. Sæt image til `ghcr.io/mahope/timetrack-cron:latest`
3. Tilføj environment variables:
   - `CRON_SECRET` = samme værdi som i app-servicen
   - `APP_URL` = `https://timetrack.dk`
4. Tilføj GHCR registry credentials (PAT med `read:packages` scope)

---

## Cronjobs

Tidsplanerne følger `Europe/Copenhagen` og kommer fra [cron-sidecarens crontab](../cron/entrypoint.sh).
Ejer angiver det kodeområde, der skal undersøges, hvis jobbet fejler.
Se [cronjobs uden betaling](cron-uden-betaling.md) for forskelle mellem TimeTrack Cloud og selvhostede instanser.

| Endpoint | Tidsplan | Ejer | Formål |
| --- | --- | --- | --- |
| `/api/cron/data-export` | `*/2 * * * *` | Dataportabilitet | Behandler eksportkøen. |
| `/api/cron/import` | `*/2 * * * *` | Dataportabilitet | Behandler større importer fra køen. |
| `/api/cron/timer-cleanup` | `*/5 * * * *` | Tid | Rydder fastlåste stop-intentioner efter fem minutter. |
| `/api/cron/webhook-retry` | `*/5 * * * *` | Integrationer | Prøver forfaldne webhookleveringer igen med backoff. |
| `/api/cron/email-sync` | `*/5 * * * *` | Mail | Henter IMAP-beskeder til opgavekøen. |
| `/api/cron/refresh-tokens` | `*/5 * * * *` | Regnskab | Fornyer Dinero-tokens tæt på udløb. |
| `/api/cron/calendar-sync` | `*/15 * * * *` | Kalender | Synkroniserer aktive kalenderforbindelser, dem der har ventet længst først. Starter ingen nye efter 4 minutter; `remaining` i loggen viser, hvor mange næste kørsel tager. Google: kun ændringer, plus en fuld læsning af vinduet (30 dage tilbage, 90 dage frem) én gang om ugen pr. forbindelse. |
| `/api/cron/invoice-sync` | `*/15 * * * *` | Regnskab | Synkroniserer fakturastatus fra Billy, Dinero og e-conomic. |
| `/api/cron/end-of-day` | `*/15 * * * *` | Notifikationer | Sender dagsoversigt på brugerens lokale tidspunkt og fredag kl. 14 lokal tid en pushbesked ved manglende timer i det primære arbejdsområde. |
| `/api/cron/idle-warning` | `*/15 * * * *` | Tid | Advarer om timere, der har kørt for længe. |
| `/api/cron/stability-watch` | `*/15 * * * *` | Drift | Finder stabilitetsfejl, udeblevne cronjobs og en presset database og alarmerer ved tilstandsskift. |
| `/api/cron/recurring` | `0 * * * *` | Tid | Opretter tidsregistreringer fra gentagelsesskabeloner. |
| `/api/cron/migration-drift` | `30 * * * *` | Drift | Kontrollerer afvigelser i databasens migrationshistorik, se [Migrationsafvigelser](#migrationsafvigelser). |
| `/api/cron/demo-cleanup` | `15 * * * *` | Drift | Sletter demokonti efter 24 timer, kun med `DEMO_MODE=1`. |
| `/api/cron/timewren-orphan-subs` | `35 * * * *` | Abonnementer | Opsiger TimeWren-abonnementer i Stripe, hvis organisation er slettet (genforsøg efter sletning, checkout betalt efter sletning). Kl. 06:35 UTC sammenlignes Stripes TimeWren-abonnementer også med vores (kun læsning), og forskelle alarmeres. No-op uden Stripe. |
| `/api/cron/scheduled-rates` | `5 0 * * *` | Tid | Anvender forfaldne satsændringer. |
| `/api/cron/daily-digest` | `0 8 * * *` | Notifikationer | Opsummerer dagens opgaver og gårsdagens aktivitet. |
| `/api/cron/webhook-cleanup` | `0 3 * * *` | Integrationer | Rydder gamle webhookleveringer, timerhændelser og cronlog. Lægger AI-loggens rækker over 90 dage sammen til anonyme dagstal i `ai_usage_daily` og sletter dem (`src/lib/ai/usage-rollup.ts`). Tæller gamle rækker i de øvrige logtabeller; de slettes først, når tabellen får en periode i `src/lib/retention/policies.ts`. |
| `/api/cron/calendar-webhook-renew` | `0 3 * * *` | Kalender | Fornyer udløbende kalender-webhookabonnementer. |
| `/api/cron/prepaid-alerts` | `0 9 * * *` | Klippekort | Advarer om lav saldo eller udløb. |
| `/api/cron/budget-alerts` | `45 8 * * *` | Projekter | Advarer om projekter, der nærmer sig eller har overskredet budgettet. |
| `/api/cron/invoice-overdue` | `15 6 * * *` | Fakturering | Markerer sendte fakturaer med overskredet betalingsfrist. |
| `/api/cron/report-schedules` | `5 7 * * *` | Rapporter | Sender planlagte rapporter. |
| `/api/cron/manager-digest` | `30 5 * * *` | Enterprise | Sender ledere deres planlagte opsummering. |
| `/api/cron/compliance-forecast` | `0 6 * * 5` | Enterprise | Varsler om næste uges forventede arbejdstids- og hviletidsbrud. |
| `/api/cron/seat-reconciliation` | `20 7 * * *` | Abonnementer | Afstemmer fakturerede pladser med organisationernes behov. Er `AUTOMATIC_SEAT_STOPS` præcis `true`, og bruges ingen ekstra pladser, stoppes fornyelsen, og bruges de igen inden slutdatoen, fortsætter den. Ellers opsiges intet, og antallet står i `emptySeatsHeld`. Stoppede kunden pladserne, mens de var ved at blive genoptaget, gør jobbet stoppet færdigt og prøver hver dag, til det lykkes (`pendingStops`). Løber ekstra pladser stadig, selv om et betalt køb udtrykkeligt har erstattet dem, opsiges de kun med samme indstilling; ellers får admin besked. Er det ikke entydigt, får admin kun besked. Jobbet gemmer ekstra pladser, der er betalt længere end en afsluttet plan. |
| `/api/cron/store-billing-sweep` | `15 5 * * *` | Abonnementer | Kontrollerer butikskøb for statusændringer ved tabte notifikationer. |
| `/api/cron/alunta-duplicate-subs` | `40 6 * * *` | Abonnementer | Finder dubletter blandt Alunta-abonnementer. Tæller også rækker, der er ude af trit med Alunta (`cancellationDrift`), pladsabonnementer, der løber uden et løbende hovedabonnement (`seatsWithoutPlan`) eller for en konto, der er slettet hos os (`seatsOfDeletedAccounts`), begge med beløb pr. måned i mindste enhed uden moms og `ikke målt`, når tallet ikke kan fastslås, særaftaler, hvor pladserne selv er planen (`seatsLinkedToLiveRow`, kun et tal), og TimeTrack-rækker, der kun har et Stripe-id (`stripeOnlyTimetrackRows`, forventet 0). |
| `/api/cron/client-status-report` | `10 8 * * *` | Rapporter | Sender tilvalgte kundeoversigter ved månedsskiftet med mulighed for indhentning. |
| `/api/cron/prepaid-renewals` | `45 6 * * *` | Klippekort | Behandler forfaldne fornyelser. |
| `/api/cron/recurring-invoices` | `50 6 * * *` | Fakturering | Opretter kladder fra forfaldne fakturaskabeloner. |
| `/api/cron/invoice-reminders` | `40 7 * * *` | Fakturering | Behandler planlagte betalingspåmindelser. |
| `/api/cron/churn-playbooks` | `30 8 * * *` | Abonnementer | Behandler fastholdelsesforløb. |
| `/api/cron/ai-suggestions` | `30 8 * * 1-5` | Opgaver | Genererer planlagte AI-forslag på hverdage. |
| `/api/cron/deadline-alerts` | `0 9 * * *` | Opgaver | Sender påmindelser om deadlines. |
| `/api/cron/drip-emails` | `0 * * * *` | Abonnementer | Tjekker dag 2-mailen og bekræftelsespåmindelserne hver time i sendevinduet (08-20 dansk tid) og de øvrige livscyklusmails kl. 09. Kl. 08 indhentes dag 2-mails, der blev udskudt i løbet af natten. Dag 2-mailen går til brugere, hvis første rigtige tidspost blev oprettet for 20-24 timer siden, og hvis seneste post er fra samme dag i København (flere poster samme dag tæller som første dag). Eksempeldata tæller ikke. Nye ubekræftede konti med adgangskode får højst to nye bekræftelseslinks: ved første kørsel mindst 1 time efter tilmelding og igen efter 24 timer. Efter 48 timer sendes ingen påmindelse. Afviste adresser, spamklager og afmeldinger springes over. Ved en klar afvisning fra mailudbyderen (fx HTTP 429) kan næste kørsel prøve velkomsten igen eller gentage en påmindelse inden for samme tidsvindue. Ved ukendt leveringsstatus gentages forsøget ikke. |
| `/api/cron/inactivity-check` | `0 10 * * *` | Notifikationer | Registrerer anden aktive dag og aktivitet på dag 7–14 efter tilmelding. Påminder brugere efter 14–29 dages inaktivitet. |
| `/api/cron/dunning` | `0 10 * * *` | Abonnementer | Følger op på mislykkede abonnementsbetalinger: påmindelse på dag 3 og sidste advarsel på dag 7. Varianten med betalingslink til fakturaen er slukket, se [Startdatoer for betalingsmails](#startdatoer-for-betalingsmails). |
| `/api/cron/unbilled-reminder` | `0 10 * * *` | Fakturering | Påminder om ufaktureret tid efter brugerens valgte hyppighed. |
| `/api/cron/coverage-reminder` | `30 6 * * *` | Tid | Advarer, når gårsdagens dækningsgrad var under brugerens tærskel. |
| `/api/cron/trial-reminder` | `0 9 * * *` | Abonnementer | Påminder om kommende udløb af prøveperiode. Kan også sende mails, når et opsagt abonnement slutter, se [Mails, når et opsagt abonnement slutter](#mails-når-et-opsagt-abonnement-slutter), og varsle før første betaling, se [Varsel før første betaling](#varsel-før-første-betaling-slukket). Begge er slukket. |
| `/api/cron/trial-expire` | `0 2 * * *` | Abonnementer | Afslutter forfaldne prøveperioder. |
| `/api/cron/weekly-summary` | `0 8 * * 1` | Rapporter | Opsummerer ugentlig aktivitet og omsætning. |
| `/api/cron/admin-digest` | `0 8 * * 1` | Drift | Sender den ugentlige driftsoversigt til administratorerne. |
| `/api/cron/timesheet-reminder` | `0 12 * * 5` | Enterprise | Påminder om aflevering af timesedlen. |
| `/api/cron/timesheet-autopilot` | `0 21 * * *` | Tid | Fører sikre tidsseddelforslag for i dag og i går for brugere med autoføring slået til, i hver af deres organisationer. Kun regler og historik, ingen AI. |
| `/api/cron/vacation-year-rollover` | `30 4 * * *` | Enterprise | Håndterer udløbne ferieår uden overførsel. |
| `/api/cron/period-closing` | `45 4 * * *` | Enterprise | Opgør senest afsluttede måned eller kvartal. |
| `/api/cron/monthly-summary` | `0 9 1 * *` | Rapporter | Opsummerer månedens fakturaer og klippekort. |
| `/api/cron/vacation-accrual` | `15 4 1 * *` | Enterprise | Bogfører ferieoptjening for den foregående måned. |

### Lange kørsler

En kørsel springes over, mens forrige kørsel af samme job er i gang. Et job, der
arbejder, melder sig i live hvert minut (`heartbeatAt` i rækkens `metadata` i
`cron_job_logs`). Er der ingen melding i 5,5 minutter, regnes processen for død,
og næste kørsel må starte.

### Startdatoer for betalingsmails

En ny betalingsmail tændes med en dato og ikke med til/fra, så første tænding
ikke rammer gamle hændelser (`src/lib/billing/mail-start.ts`). Værdien er en
ISO-dato med klokkeslæt og tidszone (`ÅÅÅÅ-MM-DDTtt:mm:ss+01:00`). Der er ingen
standardværdi. Mangler den, eller er den tom, ugyldig (også en dato uden tid)
eller i fremtiden, er mailen slukket.

| Variabel | Gælder | Når den er tændt |
| --- | --- | --- |
| `FIRST_PAYMENT_NOTICE_FROM` | Prøver, der begyndte på eller efter tidspunktet. | Se [Varsel før første betaling](#varsel-før-første-betaling-slukket). |
| `PLAN_END_NOTICE_FROM` | Opsigelser på eller efter tidspunktet. | Se [Mails, når et opsagt abonnement slutter](#mails-når-et-opsagt-abonnement-slutter). |
| `DUNNING_INVOICE_LINK_FROM` | Restancer, der begyndte på eller efter tidspunktet (`past_due_since`). | `dunning` sender sidste advarsel på dag 5 i stedet for 7 og linker til betaling af den åbne faktura uden login (`/api/billing/pay-invoice`). Linket gælder i 72 timer, virker én gang og dør, når variablen fjernes. Uden en åben faktura med betalingsside bruges den gamle mail. |

De tre kan tændes hver for sig og i alle kombinationer: varslet gælder tiden før
første betaling, rykkerne en betaling, der er afvist, og de sidste mails en
opsigelse efter prøven. Slukkes varslet midt i en prøve, får en kunde, der har
fået det, ikke også den neutrale mail. Det gælder også et varsel, der måske
ikke kom frem, og er beløb eller dato ændret siden, kommer der ingen rettelse.
Meldingen om manglende besked er også slukket, så se efter i
`email_delivery_logs`, før varslet slukkes.

Siger en kunde op i appen med en ubetalt faktura hos Alunta, venter `dunning`
på beskeden derfra, som sætter kontoen på Gratis
(`src/lib/billing/cancellation-message.ts`). Der ventes højst to døgn, for
Alunta prøver i 44 timer og 36 minutter, og kun når der bagefter er en kørsel
til at advare, før adgangen lukkes. Kommer beskeden ikke, rykkes der igen. Det
gælder uanset datoerne, men ikke TimeWren-kunder hos Stripe, og ikke når
opsigelsen mangler en dato eller er fra før, betalingen fejlede.
`payment-mail-settings.integration.test.ts` prøver alle otte kombinationer.

### Migrationsafvigelser

`migration-drift` sammenligner antallet af migrationer i det kørende image med
antallet i databasen. Hver kørsel gemmer tallene i `metadata` i `cron_job_logs`.

- **Databasen er bagud, eller opslaget fejler:** rød alarm i Discord hver time, til det er løst.
- **Databasen er foran:** normalt mellem beta-migrationen og deployet (se [RELEASING.md](RELEASING.md)). De første 24 timer bliver det kun logget. Derefter kommer der en rolig besked, højst én gang i døgnet.

Alderen regnes fra den første kørsel i `cron_job_logs`, der så databasen foran,
så den nulstilles ikke af en genstart. `created_at` i
`drizzle.__drizzle_migrations` kan ikke bruges: den indeholder journalens `when`,
ikke tidspunktet for migreringen. `aheadSince` og `aheadNoticeSent` i `metadata`
viser, hvornår perioden begyndte, og om kørslen sendte beskeden.

### Mails efter 14, 30 og 60 dage uden aktivitet

`inactivity-check` sender kun påmindelsen efter 14 dage, og `drip-emails` kun
`drip_win_back_30` og `drip_win_back_60`, når
`WIN_BACK_EMAILS_FROM` er en ISO-dato med klokkeslæt og tidszone
(`ÅÅÅÅ-MM-DDTtt:mm:ss+01:00`). Der er ingen standardværdi. Mangler den, eller
er den tom, ugyldig (også en dato uden tid) eller i fremtiden, er de slukket.
Kun brugere, der når 14, 30 eller 60 dage på eller efter tidspunktet, får mailen,
så intet bliver sendt bagud. Sæt den til nu eller senere, også efter en ny
pause; en dato i fortiden sender til dem, der nåede grænsen siden da.

En bruger, hvis win-back holdes tilbage, får ingen anden drip-mail i stedet,
heller ikke fx `drip_need_help`. Sekvensen fortsætter, når brugeren er aktiv
igen. Påmindelsen om, at prøven slutter (`drip_upgrade_reminder`), velkomst, bekræftelseslinks og mails uden for `drip-emails` er uændrede.

Uden betalingsudbyder (selvhost) er påmindelsen efter 14 dage altid tændt, og
de to andre sendes aldrig. `inactivity-check` registrerer aktivering uanset
datoen.

### Mails, når et opsagt abonnement slutter

`trial-reminder` kan sende to servicemails til en kunde, der har sagt op: én ca.
syv dage før perioden slutter og én, når den er slut
(`src/lib/billing/plan-end-notice.ts`). De er slukket, indtil
`PLAN_END_NOTICE_FROM` er sat til en ISO-dato med klokkeslæt og tidszone
(`ÅÅÅÅ-MM-DDTtt:mm:ss+01:00`). Der er ingen standardværdi. Mangler den, eller er
den tom, ugyldig (også en dato uden tid) eller i fremtiden, sendes intet, og
Alunta spørges ikke. Kun opsigelser på eller efter tidspunktet tæller.

Slutdatoen læses hos Alunta (`end_date`), for den står ikke altid på rækken. For
Stripe er det `current_period_end`. Mailen før slutningen sendes kun, når rækken
stadig er aktiv, og når opsigelsen er mindst syv dage gammel, for bekræftelsen
på opsigelsen har allerede datoen. Er planen genoptaget, sendes intet.

Hver opsigelse giver højst én mail af hver slags. Den reserveres i
`email_delivery_logs` (`template_type` `plan_ending` og `plan_ended`) lige før
afsendelsen, og abonnement og modtager læses igen bagefter. En række med status
`sending` eller `failed` med "delivery outcome unknown" er måske afleveret og
sendes aldrig igen.

### Hvem får tips, hjælp og besked om prøvens udløb

- **Tips om funktioner** (`drip_client_no_klippekort`, `drip_klippekort_tips`,
  `drip_ai_features`, `drip_extension_tips`) kræver, at brugeren selv har slået
  "Tips og tricks" til, og at onboarding-mails ikke er slået fra. Står et tip
  for tur hos en bruger uden tips, sendes der ingen anden drip-mail i stedet.
  Tippet noteres som `skipped` i `email_delivery_logs`, og rækken fortsætter
  tidligst 48 timer senere, som hvis det var sendt.
- **`drip_need_help`, `drip_getting_started` og `drip_first_week_stats`** sendes
  kun til konti under 45 dage (`ACTIVATION_DRIP_MAX_AGE_DAYS`).
- **Prøven slutter:** `trial-reminder` skriver ca. 7 dage og 1 dag før. Er der
  valgt en plan hos Alunta, sendes i stedet én `drip_upgrade_reminder` de sidste
  5 dage, for Alunta har ingen webhook om prøvens udløb. TimeWren-prøver hos
  Stripe varsles af webhooken `trial_will_end`, og køb i appen af butikken.
  `trial-notices.integration.test.ts` viser hver gruppe.
  Er varslet før første betaling tændt (nedenfor), får de prøver, det dækker,
  kun `drip_upgrade_reminder`, når varslet ikke kan sendes.
- **Udsendelser fra admin** kræver et registreret ja (`src/lib/email/news-consent.ts`).
  Det findes ikke endnu, så ingen kan modtage dem.

### Varsel før første betaling (slukket)

`trial-reminder` kan sende `first_payment_7d` og `first_payment_1d` ca. 7 dage og
1 dag før den første betaling hos Alunta: plan, beløb, interval, dato og hvordan
man opsiger. Det er en servicemail uden afmelding, uafhængig af
onboarding-mails. Den sendes kun, når `FIRST_PAYMENT_NOTICE_FROM` er en ISO-dato
med klokkeslæt og tidszone, efter samme regler som `WIN_BACK_EMAILS_FROM`, og
kun for TimeTrack-konti, hvis prøve begynder på eller efter datoen. Slukket er
alt som før, og Alunta bliver ikke spurgt.

- **Kilden er Alunta, lige før hver mail** (`src/lib/billing/first-payment.ts`,
  kun læsning): abonnementet (status, slutdato, prøve, binding) og
  `upcoming-invoices`, hvor beløbet er det, der bliver trukket, med rabat og
  moms. Passer noget ikke sammen, eller mangler det, sendes varslet ikke.
- **Prøvens dato kommer også fra Alunta,** både i varslet og i den neutrale
  mail. Aluntas API-beskrivelse siger, at `trial` er udfyldt, når abonnementet
  har eller har haft en prøve, men koden forudsætter det ikke. Kun en prøve med
  `is_active` og en slutdato, der ikke er passeret, tæller som løbende. Ellers
  sendes ingen af mailene, og kunden meldes efter prøven. Er `trial` væk, når
  prøven er slut, meldes kunden også, hvis Alunta har vist den før. Ellers
  afgør startdatoen, om planen er købt efter prøven.
- **Trækkes kortet senere end dagen efter prøven,** har mailen den rigtige
  betalingsdato, men tidspunktet for varslerne og meldingen følger prøven: kun
  en opsigelse senest på prøvens sidste dag stopper betalingen. Flyttes kun
  betalingen, mens prøven løber, varsles den nye dato. Flyttes den, efter at
  prøven er slut, får kunden ikke besked.
- **Slutter prøven en anden dag hos Alunta end hos os,** er en besked derfra
  ikke nået frem. `trial-reminder` melder `first_payment_moved` hver dag, indtil
  datoerne passer, eller prøven er slut hos os. Har kunden allerede fået den
  neutrale mail, ses der ikke efter.
- **Ekstra pladser** er deres eget abonnement hos Alunta. En opsigelse i appen
  stopper begge fornyelser (fra 0.47.2), men pladserne kan fornyes en anden dag
  og mangle på fakturaen, og varslet har kun ét beløb og én dato. Kundens
  abonnementer slås derfor også op. Løber der et andet, tælles kunden som
  `terms_unclear` og får den neutrale mail.
- **Hvornår:** det første varsel, når der er 2-7 dage til dagen efter prøven, så
  en plan valgt sent også kommer med. Det sidste på prøvens sidste dag,
  medmindre det første om samme betaling og samme beløb kom dagen før.
  Vælges planen på prøvens sidste dag efter dagens sidste kørsel kl. 19, når
  varslet ikke at komme. Den dag prøver `drip-emails` alle fra kl. 8, så det
  sidste varsel sendes normalt af det job og ikke kl. 9 af `trial-reminder`.
- **Ændret pris:** beløb og valuta gemmes i kravets `metadata`. Havde det seneste
  varsel, der er sendt i prøven, et andet beløb i samme valuta, nævner mailen
  datoen og det gamle beløb. Et varsel uden svar (`unknown`) tæller ikke.
  Ændres prisen i de få sekunder mellem opslaget og afsendelsen, eller efter det
  sidste varsel, får kunden ikke besked.
- **Opsagt hos Alunta:** svarer opslaget `cancelled`, sendes hverken varsel eller
  neutral mail den dag. En ukendt status er ikke en opsigelse (`unreadable`).
  Før en neutral mail, der blev afbrudt eller har ukendt udfald, sendes igen,
  bliver Alunta også spurgt. Kunden kan stadig få en almindelig onboarding-mail
  samme dag.
- **Svarer Alunta ikke,** venter både varsel og neutral mail, for kunden kan være
  opsagt. `drip-emails` prøver igen hver time resten af dagen (til kl. 19), og
  morgenens kørsel prøver igen dagen efter. En afvist mail prøves også igen,
  medmindre den neutrale er sendt i stedet for varslet. En neutral mail med
  ukendt udfald tages først igen næste morgen, hvis prøven stadig løber.
- **En afbrudt kørsel** tages op igen samme dag, når kravet er over 15 minutter
  gammelt, med samme nøgle hos Resend, så gentagelsen ikke giver to mails. Den
  første mail kan være sendt, så den anden slags sendes ikke i stedet, heller
  ikke når den afbrudte ikke længere er mulig. Dagen efter sendes den ikke igen.
  Bliver den afvist, når den tages igen, bliver den stående som afbrudt og
  prøves igen samme dag. På prøvens sidste dag er også kunder med, som kørslen
  ikke nåede.
- **Bliver beløb eller dato usikkert efter et varsel,** fx fordi kunden køber
  ekstra pladser, kommer der hverken et varsel mere eller en neutral mail.
  `trial-reminder` melder `first_payment_unclear` hver morgen, så længe prøven
  løber, så kunden kan få besked i hånden. Sker det efter prøvens sidste
  morgenkørsel, meldes det ikke.
- **Tidsgrænse:** cron venter i 5 minutter. Efter 3,5 minut begynder et job ikke
  på flere kunder, og opslagene for én kunde kan tage op til 90 sekunder: højst
  45 sekunder ad gangen, og timekørslen kan slå op to gange. Dem, der ikke blev
  nået, tages af de næste timekørsler, de tidligste prøver først, og kørslen
  melder en fejl.
- **Fik kunden ingen mail, eller er den sidste ikke bekræftet sendt,** melder
  `trial-reminder` efter prøven `first_payment_missed` som fejl med
  abonnementets id, én gang pr. prøve (`email_delivery_logs`, `template_type`
  `first_payment_missed`). Det gælder en mail, der blev afvist, afbrudt eller
  har ukendt udfald, og en spærret adresse. Også kunder, hvis kort er afvist,
  eller som opsagde efter betalingen, er med. Der ses på prøver, der sluttede
  de seneste tre dage, så en kørsel, der udebliver, og en fejl hos én kunde
  indhentes dagen efter. Svarer Alunta ikke, skrives `first_payment_report`,
  og på den tredje dag meldes kunden alligevel. Meldingen kører før
  varslerne og begynder ikke på flere opslag efter et minut. De, der ikke blev
  nået, tages næste morgen, og på den tredje dag meldes de uden opslag.
- **Det bliver ikke meldt:** en kunde, der har fravalgt den neutrale, når et
  varsel aldrig blev forsøgt, fx på grund af ekstra pladser. Stopper processen
  lige efter, at meldingen er gemt, men før fejlen er sendt, kommer den ikke
  igen.
- **Fejl i loggen:** begge job skriver mislykkede forsøg med abonnementets id.
  Kan den neutrale ikke sendes kl. 9, skriver `drip-emails` kun, at en modtager
  fejlede.
- **Sendt betyder,** at mailtjenesten tog imod mailen. Kommer den retur senere,
  prøves der ikke igen.
- **Varsel eller neutral mail, aldrig begge i samme prøve:** når `drip-emails`
  når til `drip_upgrade_reminder` i dens normale vindue, prøver det først
  varslet (`remindOrNotify`). Kan det ikke sendes (ekstra pladser, faktura,
  uklar pris, afvist mail), og er der ikke sendt et i prøven, går den neutrale
  afsted samme dag. Derefter kommer der intet varsel i prøven,
  heller ikke hvis det bliver muligt. Brugerrækken låses, mens det afgøres, så
  de to job kl. 9 ikke sender hver sin.
- **Ingen dubletter:** kravet står i `email_delivery_logs` pr. abonnement,
  betalingsdato og varsel. Flyttes datoen, varsles den nye. Et afvist
  varsel tages igen senere samme dag og næste dag, hvis den neutrale ikke er
  sendt; et varsel uden svar sendes ikke igen (`unknown`).
- **Optælling:** `metadata.first_payment` i `cron_job_logs` har antal afsendte og
  grunde til ikke at sende (`cancelled`, `not_in_trial`, `no_charge`, `blocked`,
  `terms_unclear`, `price_unclear`, `period_unclear`, `unreadable`, `not_due`,
  `already_told`, `recipient_skipped`, `failed`, `lookup_failed`, når Alunta
  ikke svarer, og `not_reached`, når tiden var brugt). Nåede `drip-emails` først,
  står varslet som `already_told`; `sent_emails` har alle afsendte.

`first-payment-notices.integration.test.ts` viser forløbene dag for dag.

### Compliance forecast (#513)

`compliance-forecast` runs Friday at 06:00 Europe/Copenhagen and checks the
following Monday–Sunday against recorded time and fixed work plans. Each day
gets its own rolling window; the highest projected average is reported, so
hours leaving the reference period later in the week cannot hide an earlier
breach. It uses
the organization's rolling 4/12-month reference period, neutral absence and
the existing 45/48-hour thresholds. Rest below 12 hours warns (below 11 hours
is a projected breach). Disabled rules and self-schedulers are excluded.
The notification bus sends to the employee and their managers, including
Teams when configured, independently of manager digest settings. A successful
weekly forecast is recorded in `org_audit_logs` to suppress repeated runs. The
row is written before sending, with `status: "sending"`, under a short
PostgreSQL advisory lock, so concurrent runs do not send twice and no
transaction is open during delivery. Failed delivery removes the row, and a
row left by a run that died is taken over after 10 minutes, so the forecast
stays retryable; a partial delivery can repeat successful channels
on retry. No schema migration is required.

The forecast follows the engine's ISO-week denominator and the work-plan
module's existing rules for holidays, deviations and whole-day absence.
Open-ended absence is only known through today. The message is advisory and
does not prevent changing a plan or recording time.

### Genforsøg af webhookleveringer

- **Backoff:** næste forsøg ligger tidligst 1, 5, 30, 120 og derefter 360 min efter forrige fejl (`scheduled_for`). En fejlet levering kan derfor stå urørt i lang tid uden at cron'en er gået i stå.
- **Claim:** hver kørsel tager højst 50 forfaldne leveringer med `FOR UPDATE SKIP LOCKED` og skubber `scheduled_for` 15 min frem som lease, så overlappende kørsler ikke leverer de samme rækker. Leveringerne sendes 5 ad gangen.
- **SSRF-værn:** redirects følges ikke (3xx tæller som fejl), og fejler DNS-opslaget af webhook-URL'en, afvises leveringen. Svar-body læses højst 16 KB inden for timeouten.

### Webhook Cleanup

Sletter gamle webhook delivery logs (succesfulde: 30 dage, fejlede: 90 dage)
og `timer_events` ældre end 30 dage.

Hændelser i `webhook_events` slettes efter 90 dage uden undtagelser. Det gælder
også rækken `store_overlap`, som husker, at admin har fået besked om en konto,
der opkræves både af Stripe og af en butik. Er sagen stadig uløst, giver det en
ny besked ca. hver 90. dag.

Sletter også cronjobbenes egen log (`cron_job_logs`) ældre end
`CRON_LOG_RETENTION_DAYS` (standard 90 dage, mindst 62, så tavshedstjekket for
det månedlige job stadig ser sidste kørsel). Adminsidens cronoversigt
(`getCronJobsOverview`) kigger ikke længere tilbage end samme grænse og slår
op i indexet `cron_job_logs_job_name_started_at_idx` (migration 0166, #1367).
Et job uden kørsel i vinduet vises som "Ingen kørsel i N dage", ikke "Aldrig
kørt": ældre kørsler er slettet, så oversigten kan ikke se, om jobbet nogensinde
har kørt.

Forespørgselsplanen (EXPLAIN ANALYZE, PostgreSQL 18, 40 job med kørsel hvert
15. minut i 90 dage, ca. 345.000 rækker): seneste kørsel pr. job er en
`Index Scan Backward` og 24-timerstallene en `Bitmap Index Scan`, begge på
`cron_job_logs_job_name_started_at_idx`, uden sekventiel scanning (0,35 ms).
Før #1367 lavede oversigten sekventielle scanninger af hele tabellen (ca. 90 ms
på 296.000 rækker). Databasetesten `src/lib/admin/__tests__/cron-overview.dbtest.ts`
fejler, hvis planen ikke bruger indexet; `CRON_OVERVIEW_EXPLAIN=1` udskriver
planen.


## Fejlfinding

### Test et endpoint manuelt:

```bash
curl -v -H "Authorization: Bearer $CRON_SECRET" https://timetrack.dk/api/cron/calendar-sync
```

### Forventet response:

```json
{
  "success": true,
  "timestamp": "2026-02-15T12:00:00.000Z",
  "results": { ... }
}
```

### Fejl responses:

- `401 Unauthorized` - Forkert eller manglende CRON_SECRET
- `500 Internal Server Error` - Se server logs for detaljer

### Tjek cron container logs:

```bash
docker logs <cron-container-id> --tail 50
```
