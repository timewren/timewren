# Detaljeret Feature-liste for TimeTrack (timetrack.dk)

> Samlet feature-katalog (freelance + enterprise, roller, indstillinger, PR-referencer): [ENTERPRISE-FEATURES.md](ENTERPRISE-FEATURES.md) — opdatér begge ved hver feature-PR.

## Kom i gang på første dag

En ny bruger kan registrere tid på Hjem med det samme: skriv “2 t logo til Bager Hansen”, og kunden oprettes sammen med tidsposten. Et projekt kan vælges eller oprettes i feltet “Projekt (valgfrit)” lige under. Uden kunder kan tiden gemmes som intern tid, også fra timeren. Kundevælgerne kan oprette en kunde ud fra det, man skriver. Tjeklisten på Hjem viser fem rolige trin: første tid, en kunde med timepris, klippekort eller faktura, timeren på computer, telefon eller i browseren og (valgfrit) en kollega. Dag 2-mailens knap starter timeren direkte. Står man fast på “Tjek din indbakke”, kan man åbne sin webmail, sende linket igen eller få et login-link fra login-siden.

## TimeLog-import

Administratorer og ejere kan teste og importere CSV under Enterprise → Indstillinger. Medarbejdere matches på e-mail i organisationen. Kunder, projekter, afsluttede opgaver og aktiviteter oprettes efter behov. Gentagne rækker springes over. Tomme beskrivelser og rækker med teksten “Importeret fra TimeLog” holdes adskilt på tværs af portioner.

## Import og kundeloftet på Gratis

Importerne på web (Toggl, Clockify, Harvest, Effihub, Trello, Todoist, TimeOps, TimeLog, kunder fra CSV og kontakter fra Billy, Dinero og e-conomic) viser, hvor mange nye kunder der er, og hvor mange der er plads til. Er der ikke plads til alle, vælger brugeren selv. Kunder, der allerede findes, tæller ikke som nye, og deres tid kan altid importeres. Trello og Todoist samler opgaverne under én kunde, så de afvises, hvis den ikke findes, og der ikke er plads til den. TimeOps fortæller ikke på forhånd, om der er tid uden projekt, så her kan man importere uden at vælge nye kunder: kun den tid og det, der hører til nuværende kunder, kommer med. Har en kunde flere rækker i filen, og kan den første ikke gemmes, prøves den næste; kunden tæller kun én gang. Resultatet viser de udeladte kunder og det, der hørte til dem.

Import under Indstillinger → Import og eksport, tid fra CSV og Enterprise-importerne af medarbejdere og tid læser datoer og tal med `src/lib/imports/values.ts`. En værdi, der kan læses på to måder (05/11/2026, eller 1.000 som beløb), meldes og gemmes ikke. Timer på én linje er under 1000, så 1.250 timer er 1,25. Spring duplikater over finder klippekort på navn, kunde, timer, timepris, købs- og udløbsdato og opgaver på titel, beskrivelse, projekt, kunde og deadline. En opgave uden kunde regnes for at høre til projektets kunde. Kolonnerne findes i `src/lib/imports/columns.ts`, som henter navnene i vores egen eksport på dansk, engelsk, tysk og spansk fra eksportens tekster. Projektet på en opgave og på tid fra CSV (også via `POST /api/v1/time-entries/batch`) findes på navn og kunde sammen med `src/lib/imports/project-match.ts`; passer flere, eller hører projektet til en anden kunde, meldes rækken. CSV-filerne læses med `readTable` i `src/lib/enterprise/import.ts`. Kolonner, der ikke importeres, vises før importen, undtagen for Enterprise. Linjer med forkert antal felter og citationstegn uden afslutning meldes med linjenummer. Linjerne efter et citationstegn uden afslutning er kun med, når de alle passer til kolonnerne. CSV-eksporten har ikke kundens land og noter, projektets beskrivelse eller fakturaens noter; dem har JSON-eksporten. Importerne fra Toggl, Clockify, Harvest, Todoist, Trello, TimeOps og Effihub har egne regler.

## Sager til håndværkere

En sag er et projekt med de felter, en håndværker har brug for på pladsen. Alt virker for alle, men vælger organisationen branchen **Håndværk** (Indstillinger → Virksomhed, eller via signup-linket fra `/haandvaerker`), hedder projekter "sager", og felterne står åbne på sagen. Andre brancher finder dem i en fold-ud nederst på projektsiden. API og datamodel: [jobs-api.md](jobs-api.md).

- **Arbejdsadresse** - Adresse på sagen med et link, der åbner kortet på telefonen. Står på timesedlen og i fakturaens noter.
- **Materialer og udlæg** - Én linje på telefonen: hvad, antal, enhed og kostpris. Avance i procent eller en fast salgspris, købsmoms, dato, fakturerbar ja/nej og kvittering som billede eller PDF. Kostpris tastet inkl. moms omregnes. Medarbejdere ser og retter egne, ejere og admins alle. Fakturerede materialer er låst. Momsfrie bilag vælges under "Mere", og tal tastes på dansk (1.234,56). Kvitteringen kan tilføjes senere eller sendes igen, hvis uploaden fejler. **Materialerapporten** (Rapporter → Materialer, `/dashboard/reports/materials`) viser kost, salg, dækningsbidrag og købsmoms pr. sag for en periode og kan hentes som CSV.
- **Kørsel** - Km pr. tur med fra, til og formål. Satsen er statens takst for skattefri kørselsgodtgørelse for turens år (kilde i `src/lib/jobs/mileage-rates.ts`), medmindre organisationen har sat sin egen (Indstillinger → Virksomhed). Satsen gemmes på turen, så en ny sats ikke ændrer gamle ture. **Kørselsoversigten** (`/dashboard/mileage`) viser ture og beløb pr. medarbejder for en periode og kan hentes som CSV til skattefri godtgørelse.
- **Billeder** - Før-, efter- og dokumentationsbilleder på sagen, taget direkte med kameraet, og eventuelt knyttet til en af sagens tidsposter. Billederne ligger privat og vises kun for organisationen. Kvitteringer vises kun for den, der har lagt udlægget ud, og for ejere og admins.
- **Timeseddel med kundekvittering** - Lav en timeseddel for en periode med tid, materialer og kørsel. Kunden skriver navn og underskrift med fingeren på håndværkerens telefon, eller får et link (gyldigt i 14 dage) og godkender uden login. Indholdet fastfryses, når sedlen laves, og godkendelsen gemmes med tidspunkt. En underskrift skal være en synlig streg.
- **Fakturér sagen** - **Tid og materialer** samler ufaktureret tid, fakturerbare materialer og kørsel i én fakturakladde med egne linjer. **Fast pris** fakturerer sagens faste pris minus det, der allerede er faktureret a conto, og **a conto** et delbeløb, der ikke kan overstige resten; begge eventuelt med ekstra materialer og kørsel. Kundens godkendelse af timesedlen står i noterne på en faktura til samme kunde med sedlens poster. Billy, Dinero og e-conomic får materialer og kørsel med som linjer, og totalen afstemmes mod fakturaen.

## Fredagspåmindelse

Fredag kl. 14 lokal tid får brugeren en pushbesked ved manglende timer i sit primære arbejdsområde. Arbejdsplanen har forrang, derefter normtimerne for ugens ansættelsesperioder og til sidst det personlige ugemål. Ved periodeskift fordeles hver ugenorm på arbejdsdagene, før den samlede norm afrundes til to decimaler. En norm på 23,675 timer kræver 23,68 registrerede timer. Uger helt uden ansættelse springes over, når der findes ansættelseshistorik. Uden timemål tjekkes arbejdsdage til og med fredag. Nye konti starter med funktionen slået til. Eksisterende konti følger deres pushvalg for påmindelser. Skift valget under Indstillinger → Notifikationer.

## Huller i ugen og udfyld med ét klik

Ugevisningen (Tidsregistrering → ugeoversigt) har en række "Mangler" under totalen. Den sammenligner hver dag med arbejdsplanen (Indstillinger → arbejdstid, inkl. fridage og helligdage): et flueben når dagen er dækket (15 min tolerance), ellers hvor meget der mangler. Fremtidige dage og dage uden normtid vises ikke som huller. En tom arbejdsdag, der er gået, har knappen **Udfyld**: den kopierer egne poster fra den seneste tidligere dag med tid (højst 14 dage tilbage) til dagen. Kopierne er nye manuelle poster med satsen på den nye dato, uden klippekort- og faktureret-status, og toasten har **Fortryd**. Låste uger kan ikke udfyldes.

## Klippekort og budget på timeren

Mens timeren kører, viser timerlinjen øverst (på skærme fra 1280 px) hvor meget der er tilbage på kundens klippekort (det kort timeren trækker fra), talt ned med timerens tid. Uden klippekort vises projektets månedsbudget. Når der er 15 min eller 10 % tilbage (det største), bliver den gul, og der kommer én advarsel; når timeren går over, bliver den rød med én advarsel mere. Advarslerne kommer på alle skærmbredder og gælder pr. timersession, så en ny timer på samme lave saldo advarer igen, og saldoen hentes igen hvert minut, mens timeren kører, så en kollegas registrering på samme kort eller projekt tæller med. Saldoen trækkes stadig først, når tiden gemmes.

## Afrunding på fakturaen

Med "Brug afrunding på fakturaer" slået til på kunden (slået fra som standard) gælder afrundingsreglerne (projekt → kunde → bruger, fx op til nærmeste 15 min) også, når en faktura laves fra tidsregistreringer: hver post afrundes på sin fakturalinje, og "Generér faktura" og "Fakturér nu" viser de afrundede timer og beløbet. "Generér faktura" viser også de registrerede timer, når de er forskellige. De registrerede minutter ændres ikke. Har hverken projekt eller kunde en regel, gælder reglen for den person, der har registreret tiden.

## Mandagens ugeoverblik

Ugeopsummeringen, der sendes mandag kl. 8 (cron `weekly-summary`), har fået en række mere under timer og omsætning: fakturerbare timer (af alle registrerede), belægningsgrad (fakturerbare timer i forhold til normtiden fra arbejdsplanen, med fridage og helligdage trukket fra) og hvor mange timer ugen mangler. Hullerne tælles som i ugevisningens "Mangler"-række, så mail og ugevisning giver samme tal, og mailen peger på **Udfyld**. Uden normtid vises kun fakturerbare timer. Beregningen står i `src/lib/reports/weekly-overview.ts`.

## 🎯 MVP - Kritiske Funktioner (Fase 1)

### Kundehåndtering (Customer Management)

- **Aktive kunder liste** - Oversigt over alle aktive kunder med søgning, filtrering og sortering
- **Opret/rediger kunder manuelt** - Formular til at tilføje nye kunder med felter for navn, CVR, kontaktinfo, adresse, betalingsbetingelser
- **Kundearkivering** - Mulighed for at arkivere inaktive kunder så de ikke vises i hovedlisten, men data bevares
- **CVR-opslag integration** - Automatisk udfyldning af kundedata ved indtastning af CVR-nummer via offentlig API
- **Kundedetaljer** - Kundeoversigt med projekter, timer, klippekort, fakturaer og historik
- **Timer i perioden** - Se registrerede timer i alt og pr. projekt, inklusive timer uden projekt. Vælg denne måned (standard), sidste måned, i år, sidste år eller egne datoer. Perioderne følger dansk kalender, og tallene følger kundens rapport og dens afrundingsindstillinger. Rapportens links til tidslisten medtager også projektposter uden en direkte kundetilknytning.

### Timeregistrering (Time Tracking)

- **Den anden arbejdsdag** - Efter den første tidsregistrering får nye brugere én mail med en genvej til timeren, hvis de ikke har registreret mere tid efter 20 til 24 timer. Falder hele tidsrummet uden for sendetiden, kommer mailen tidligst kl. 08 dansk tid. På selvhostede instanser henvises iPhone- og iPad-brugere til webappen. Det gælder også Android på selvhostet TimeTrack. På Hjem kommer forslaget om at hente timeren til telefon, computer eller browser før fakturering, indtil brugeren har registreret tid på to forskellige datoer.
- **Dagsoversigt** - Nye brugere får som udgangspunkt en mail kl. 17 lokal tid de første 14 dage. Et valg under Indstillinger → Notifikationer gælder også efter de 14 dage. Eksisterende konti beholder deres indstillinger.

- **Indbygget stopur** - Start/stop timer direkte fra opgaver og projekter med realtids visning
- **Pauset tid erstattes ikke** - Startes en ny timer, mens en anden er på pause med tid, der ikke er gemt, spørger webappen først: gem tiden, fortsæt den pausede timer, eller kassér den. Det gælder også en pause fra en anden enhed. Medarbejdere i en virksomhed uden timerbjælke får i stedet en besked med et link til tidssiden. "Timer startet" vises kun, når en timer er startet
- **Stop på dårlig forbindelse** - Får stoppet intet svar fra serveren, åbner gem-dialogen alligevel, og tiden gemmes, når forbindelsen er tilbage. "Stoppet fra en anden enhed" vises kun, når det er sket
- **Påmindelse om glemt timer** - Har stopuret kørt i 10 timer, viser timerbjælken én venlig påmindelse med en knap til at stoppe det (én gang pr. timer). Varigheden er den, serveren har bekræftet efter seneste genindlæsning eller fokus, så en gammel fane ikke advarer om en timer, der lige er startet et andet sted
- **Ret en glemt timer ved stop** - En timer på over 12 timer vises som alle andre, også i en browser, den ikke er startet i. Når den stoppes, viser gem-dialogen starttidspunktet og et felt til sluttidspunktet, og tiden regnes om. Var timeren sat på pause, er sluttidspunktet pausen, uanset hvor lang timeren er, og hvilken enhed den blev pauset på. Lukkes dialogen uden at gemme, forbliver en pauset timer på pause, også efter "Stop timeren kl." i inaktivitetsdialogen, mens en kørende kører videre. Et døgn eller mere kan først gemmes, når sluttidspunktet er rettet. Blev timeren pauset på en anden enhed, i en anden fane eller af serveren, oplyser serveren tidspunktet ved stop. Er det ukendt, fx uden forbindelse, vises feltet ikke, og posten kan rettes efter gem.
- **Manuel timeoprettelse** - Tilføj timer manuelt med dato, fra/til tidspunkt, beskrivelse og kunde/projekt
- **Timeoversigt** - Liste over alle registrerede timer med filtrering på dato, kunde, projekt og status
- **Redigering af timer** - Mulighed for at rette i registrerede timer (tidspunkt, beskrivelse, tilknytning)
- **Timer per kunde/projekt** - Grupperet visning af timer fordelt på kunder og projekter
- **Aktivitetstyper** (#1418) - Faste opgavetyper (fx bogføring, løn, moms, årsregnskab) defineres én gang under **Indstillinger → Aktivitetstyper** og vælges på tid for alle kunder, uden at oprette de samme opgaver pr. kunde. Alle konti har dem, ikke kun enterprise. Ét klik giver et neutralt startsæt (Administration, Møder, Rådgivning, Kundekontakt, Andet). Aktiviteten er valgfri og vælges på timeren (topbjælken ved siden af projektet på brede skærme, ellers under "Mere", widgetten og gem-dialogen efter stop; et skift mens timeren kører gælder den kørende timer), i hurtig-registrering, på "Registrér tid" og i redigering; den sidst brugte pr. projekt forvælges. Et projekt kan begrænse de tilladte typer ("Tilladte aktiviteter" på projektsiden), og serveren afviser en type, projektet ikke tillader. Tidslisten viser aktiviteten, kan filtrere på den og gruppere efter den. Ændringer kræver ejer/admin. Public API (`activityTypeId` på POST/PATCH `/api/v1/time-entries`) og MCP (`list_activity_types`, `activityTypeId` på `create_time_entry`/`update_time_entry`) understøtter dem
- **Ugentlig/månedlig rapportering** - Automatisk sammenfatning af timer i kalenderperioder

### Klippekort System (Prepaid Hours)

- **Opret klippekort** - Definer klippekort med antal timer, pris, gyldighedsperiode og tilknyt til kunde
- **Klippekort-typer** - Forskellige typer: Engangskort, periodiske (månedlige), bundlede pakker
- **Automatisk klip** - Træk automatisk timer fra klippekort når der registreres tid på tilknyttede projekter
- **Manuel klip-funktion** - Træk timer uden en tidspost. Tilladt overtræk registreres som gæld. Ved blokering eller fakturering viser dialogen det største træk, som restsaldoen kan dække efter afrunding op til hele klip.
- **Tilknyt og flyt tid** - Find ufaktureret tid efter projekt og dato. Markér **Vis også tid på andre klippekort** for at flytte tid fra kundens øvrige kort. Bladr mellem resultaterne, og se de valgte timer, den forventede saldo og hvilke timer der flyttes eller kan faktureres uden klippekort.
  Tilknyttet tid bliver på projektet og trækkes fra klippekortets saldo. Ved blokeret overtræk viser dialogen den resterende saldo og den længste postering, saldoen kan dække (trækket beregnes pr. postering og rundes op til hele klip og hundrededele af en time, højst 999,99 t pr. postering), og forklarer, hvor overtræk kan tillades. Hvis saldoen ikke dækker ét klip, viser dialogen også det mindste træk. Listen viser en posterings længde i hundrededele af en time, når den ikke går op i hele minutter.
- **Massehandlinger på Tid** - Flyt valgte tidsposteringer til et projekt, fjern dem fra deres projekter og behold tiden på kunden, eller tilknyt op til 200 posteringer fra samme kunde til et aktivt klippekort. Klippekortets saldo og eventuelt fakturerbart overtræk vises inden bekræftelse. Fakturerede og låste poster kan ikke fjernes fra projektet eller tilknyttes et klippekort. Markeringen ryddes, når perioden eller et filter ændres.
- **Når kortet løber tomt** - Vælg pr. kort, om træk ud over saldoen afvises, føres som overtræk (gæld på kortet) eller faktureres som normal tid. Politikken kan også ændres på et eksisterende kort under Rediger. Får kortet timer igen, dækker de først overtrækket, og ved fornyelse følger resten med til det nye kort.
- **Klippekort saldo** - Realtids visning af resterende timer på aktive klippekort
- **Udløbshåndtering** - Automatisk markering/sletning af udløbne klippekort med varslinger
- **Klippekort historik** - Log over alle klip med dato, beskrivelse og resterende saldo

### Projektstyring (Project Management)

- **Opret projekter** - Definer projekter med navn, beskrivelse, kunde, budget, deadline og status
- **Projekt-til-kunde tilknytning** - Link projekter til specifikke kunder for korrekt time- og økonomistyring
- **Projektbudget** - Angiv timebudget og se løbende forbrug i forhold til estimat. Projektlisten og projektsiden viser budgetstatus som tekst med brugte og budgetterede timer.
- **Betalingsbetingelser og fakturatekst pr. projekt** - Et projekt kan have sin egen betalingsfrist og en fast tekst til fakturaen (fx indkøbs- eller arbejdsordrenummer). De bruges, når alle poster på en faktura er fra projektet; ellers gælder kundens betingelser. Nyttigt når én kunde (fx en mellemmand) fakturerer flere slutkunder med hver sine vilkår.
- **Projektstatus** - Workflow med statusser: Ikke startet, I gang, On hold, Afsluttet, Faktureret
- **Projektoversigt** - Dashboard med alle projekter, deres status, timeforbrug og økonomi

### Opgavestyring (Task Management)

- **Opret opgaver** - Definer opgaver med titel, beskrivelse, deadline, prioritet og tilknyt til projekt/kunde
- **Opgave-stopur integration** - Start timer direkte fra opgaver og få automatisk tilknytning
- **Opgavestatus** - Egne kolonner på opgavetavlen (navn, farve, rækkefølge), som hver tæller som ikke startet, i gang, afsluttet eller annulleret
- **Opgavetavle** - Kort med kunde og projekt, manuel rækkefølge i hver kolonne, sortering efter deadline/prioritet/kunde, kolonner kan foldes sammen, og kort kan flyttes med tastaturet
- **Opgaveliste** - Oversigt over alle opgaver med filtrering og sortering
- **Deadline-varsling** - Visuel indikation af kommende og overskredte deadlines

### Tarifhåndtering (Rate Management)

- **Global standardsats** - Definer en standard timepris der bruges som fallback
- **Kundespecifik sats** - Tilsidesæt global sats med kundespecifikke priser
- **Projektspecifik sats** - Tilsidesæt kunde/global sats med projektspecifikke priser (højeste prioritet)
- **Tarif-hierarki** - Klar visning af hvilken sats der anvendes: Projekt → Kunde → Global

## ⭐ Vigtige Funktioner (Fase 2)

### Fakturering & Økonomi

- **Billy.dk integration** - Synkroniser kunder, projekter og send fakturaer direkte til Billy
- **Dinero.dk integration** - Alternativ til Billy med samme funktionalitet
- **Eksport med fakturaens egne linjer** - Billy, Dinero og e-conomic får de linjer og den valuta, PDF'en viser. Det gælder også kreditnotaer, omvendt betalingspligt, eksport og andre momssatser end 25 %: du vælger én gang under Indstillinger → Integrationer, hvor den slags salg hører til, og kladden sammenlignes med PDF'en, før den bogføres ([detaljer](integrations/accounting-vat.md))
- **Fakturakladde fra timer** - Generer fakturaer automatisk baseret på ikke-fakturerede timer. På **Ny faktura** er ingen timer valgt på forhånd: beløbet er tomt, indtil man vælger tidsposter, og udregnes da kun af de valgte. Man kan også selv taste beløbet til en faktura uden tidsposter.
- **Fakturering af klippekort** - Opret fakturaer for solgte klippekort
- **Fakturering af klippekort-rest** - Fakturer ikke-forbrugte timer på udløbne klippekort (valgfrit)
- **Fakturastatus tracking** - Markér timer/klippekort som faktureret og spor betalingsstatus
- **Kreditnota håndtering** - Opret kreditnotaer for tilbagebetalinger
- **E-faktura (OIOUBL 2.1 og Peppol BIS 3)** - Hent en udstedt faktura som XML til Nemhandel, offentlige kunder og EU-kunder; EAN/GLN, Peppol-ID og omvendt betalingspligt på kunden (#1359, se [integrations/einvoice.md](integrations/einvoice.md))

### Rapportering (Reporting)

- **Omsætningsrapport** - Vis total omsætning fordelt på kunder, projekter og perioder
- **Timefaktureringsrapport** - Oversigt over fakturerede vs. ikke-fakturerede timer
- **Klippekort rapport** - Status på alle aktive klippekort med saldo og forbrug
- **Rapport pr. klippekort** - Gruppér en rapport pr. klippekort (Tilpas → Gruppering). Tid kan ligge på et projekt og samtidig være trukket fra et kort, så tallene pr. kort kan afvige fra tallene pr. projekt. Tid uden kort samles under "Uden klippekort". Tomme grupper navngives på rapportens sprog.
- **Projektbudget rapport** - Sammenligning af budgetterede vs. faktiske timer per projekt
- **Handshop rapport** (muligvis "Handler rapport") - Transaktion/handelshistorik
- **PDF/CSV eksport** - Download alle rapporter som PDF eller CSV til videre analyse
- **Kundespecifikke rapporter** - Generer rapporter filtreret på individuelle kunder

### Kundeportal (KundeHUB)

- **Kunde-login system** - Giv kunder personlig adgang til deres data
- **Nyt link eller ny adgangskode** - Kunden bliver logget ud og skal åbne det nye link eller logge ind igen. Har linket en udløbsdato, gælder kundens login højst til den dato
- **Projektoverblik for kunde** - Vis projektets status, forbrug og dokumenter
- **Timeoversigt for kunde** - Transparens om registrerede timer på kundens projekter
- **Klippekort-saldo for kunde** - Kunder kan se deres klippekort-status i realtid
- **Dokumentdeling** - Del projektfiler, fakturaer og rapporter med kunden
- **Kunde-notifikationer** - Automatiske emails ved projektmilepæle, lav klippekort-saldo, nye fakturaer

## 🤖 AI-funktioner (Fase 1.5 - IMPLEMENTERET!)

### Email-to-Task System

- **Unik email-adresse** - Hver bruger får en personlig `task+{id}@timetrack.dk` adresse
- **AI-parsing** - Automatisk udtræk af titel, beskrivelse, deadline og prioritet fra emails
- **Projekt-kategorisering** - AI gætter relevant projekt baseret på afsender og indhold
- **Privacy-mode** - Valgfri: Behandl emails direkte uden AI-processing

### AI Task Management

- **Smart kategorisering** - Automatisk matching af tasks til projekter og klienter
- **Tidsestimering** - AI foreslår tidsestimat baseret på beskrivelse og historik
- **Prioriteringsforslag** - Daglige/ugentlige AI-forslag til top 3 vigtigste opgaver
- **Keyword-baseret fallback** - Hurtig matching uden AI for simple opgaver

### AI Autonomi-niveauer

- **Foreslå (Anbefalet)** - AI foreslår, du godkender alt
- **Auto (lavrisiko)** - AI håndterer simple opgaver automatisk
- **Manuel** - Deaktiver AI, alt manuelt

### BYOK (Bring Your Own Key)

- **Brug egen API-nøgle** - Understøt egen OpenAI eller Azure OpenAI nøgle
- **Self-hosted LLMs** - Integrer med Ollama, LocalAI eller andre OpenAI-kompatible endpoints
- **Fuld datakontrol** - AI-kald går direkte til din egen provider

## 🔄 Avancerede Funktioner (Fase 3)

### Periodisk & Automatisering

- **Periodiske klippekort** - Automatisk udstedelse af månedlige/årlige klippekort til faste kunder
- **Tilbagevendende opgaver** - Opret opgaver der gentages dagligt, ugentligt eller månedligt
- **Automatiske timeposter** - Regel-baseret oprettelse af timer (fx fast månedlig vedligeholdelse)
- **Automatisk fakturering** - Send fakturaer automatisk på fastlagte datoer for abonnementskunder
- **Påmindelser og varsler** - Automatiske notifikationer ved deadlines, lav klippekort-saldo, manglende timeregistrering

### Integration & Betalinger

- **Betalingsgateway integration** - Lad kunder betale klippekort direkte online (Stripe, Nets, MobilePay)
- **Kunde kan købe klippekort** - Webshop-lignende funktion hvor kunder selv kan købe klippekort
- **Economic integration** - Synkronisering med e-conomic bogføringssystem
- **Webhook support** - Giv eksterne systemer mulighed for at lytte på events i TimeTrack

### Samarbejde & Team

- **Flere brugere per konto** - Tillad flere teammedlemmer med forskellige roller
- **Brugerroller og rettigheder** - Admin, Projektleder, Medarbejder med forskellige adgangsniveauer
- **Interne meddelelser** - Chat/besked-system til kommunikation om kunder og projekter
- **Aktivitetslog** - Fuld historik over hvem der har gjort hvad og hvornår
- **Teammedlem-tildeling** - Tildel specifikke opgaver og projekter til teammedlemmer

### Avanceret Projektstyring

- **Projekt-templates** - Genbrugelige projektskabeloner med foruddefinerede opgaver
- **Farvemarkering** - Visuel kategorisering af projekter med farver
- **Gantt-chart visning** - Tidslinje-baseret projektvisualisering
- **Drag-and-drop planlægning** - Omarranger opgaver visuelt i boards eller kalender
- **Milepæle** - Definer og spor vigtige projektmilepæle
- **Projektbudget-varsling** - Automatisk notifikation når projektbudget er ved at blive overskredet
- **Projekt-afhængigheder** - Marker opgaver der er afhængige af hinanden

### Klippekort Avanceret

- **Bundlede klippekort** - Pakker med forskellige typer timer til forskellige priser
- **Klippekort-deltagelse** - Tillad flere kunder at dele samme klippekort
- **Klippekort-overførsel** - Flyt ubrugte timer mellem klippekort eller kunder
- **Tilbagebetalingsregler** - Automatiske eller manuelle tilbagebetalinger af ubrugte klippekort
- **Klippekort-prisstigninger** - Automatisk prisjustering ved fornyelse af periodiske klippekort

## 📊 Nice-to-Have Funktioner (Fase 4)

### Visuelle & UX Features

- **Dashboard med widgets** - Brugertilpasset oversigt med nøgletal og grafer
- **Kalenderintegration** - Synkroniser opgaver og deadlines med Google Calendar / Outlook
- **Hybrid kalender** - Fælles kalendervisning med projekter, opgaver og private aftaler
- **Dark mode** - Mørk visning for øjenvenlighed
- **Mobilapp** - Native iOS/Android app til time-tracking on-the-go
- **PWA support** - Progressive Web App til offline time-tracking

### Compliance & Administration

- **GDPR-værktøjer** - Dataudtræk, anonymisering og sletning efter GDPR-krav
- **Backup & export** - Automatisk backup og fuld dataeksport
- **Audit log** - Detaljeret log over alle systemændringer til compliance
- **Custom felter** - Tilføj brugerdefinerede felter til kunder, projekter og opgaver
- **Tags/labels system** - Fleksibel kategorisering med tags

### Analyse & Indsigt

- **Tidsanalyse per kategori** - Gruppér timer efter brugerdefinerede kategorier
- **Rentabilitetsanalyse** - Sammenlign indtjening vs. timeforbrug per kunde/projekt
- **Trend-rapporter** - Grafer over udvikling i omsætning, timeforbrug og kundebase
- **Prognoser** - Forudsigelse af fremtidig omsætning baseret på historik

---

## 💰 Prismodel

**MÅNEDLIG ABONNEMENT:**
- 99 kr/md for første bruger
- +49 kr/md per ekstra bruger (fremtidig funktion)
- 30 dages pengene-tilbage garanti

**ÅRLIGT ABONNEMENT (2 måneder gratis):**
- 82,50 kr/md (990 kr/år) for første bruger
- +39 kr/md per ekstra bruger (fremtidig funktion)
- Ingen binding, ingen kreditkort til prøveperiode

**Alle planer inkluderer:**
- Ubegrænset antal kunder
- Timeregistrering med stopur
- Projektstyring
- Klippekortstyring
- Opgavestyring
- KundeHUB (kundeportal) - kommer i Fase 2

---

## 📋 Status på Features

### ✅ Implementeret (Fase 1 - KOMPLET!)

- Kundehåndtering: CRUD operationer, arkivering, detaljesider
- Projektstyring: CRUD operationer, status tracking, budgets
- Timeregistrering: Manuel oprettelse, stopur, oversigt, klippekort integration
- Klippekort: CRUD operationer, automatisk træk, **manuel træk**, historik, udløbshåndtering
- Opgavestyring: CRUD operationer, deadline-varsling, timer integration
- Tarifhåndtering: Global, kunde og projektsatser med hierarki
- Rate history tracking: Fuld historik over alle satsændringer
- Recurring templates: Automatisk generering af tilbagevendende tidsposter
- Basic rapportering: Ugentlige/månedlige rapporter, CSV eksport
- Dark mode: Fuld support overalt
- **Dashboard**: Customizable drag-and-drop dashboard med 14 widgets

### ✅ Implementeret (Fase 1.5 - AI Features!)

- **Email-to-Task**: Unik email-adresse per bruger, AI-parsing af emails
- **AI Task Management**: Smart kategorisering, tidsestimering, prioriteringsforslag
- **AI Autonomi-niveauer**: Foreslå, Auto (lavrisiko), Manuel
- **BYOK Support**: Brug egen API-nøgle eller self-hosted LLMs
- **Google Calendar**: OAuth integration med sync
- **Første session**: På Hjem kan en ny bruger afprøve timeren med en midlertidig eksempelkunde og et projekt eller registrere eget arbejde med det samme. Timeren følger med til Tid. Stop kasserer eksempeltiden, også fra browserudvidelsen. Eksempeltid tæller ikke som første egen tidspost. Kunden og projektet kan fjernes på Hjem og udelades fra fakturering og dataeksport. På Tid starter knappen i den tomme liste en rigtig timer.
- **TimeWren Cloud**: Ejeren starter på Gratis. Planerne vises når ejeren selv har registreret tid i arbejdsområdet eller efter 72 timer fra kontoens oprettelse, alt efter hvad der sker først. Planerne kan altid åbnes under Abonnement.
- **TimeTrack Cloud**: Varsel ca. 7 dage og 1 dag før den første betaling efter en prøve med plan, beløb, interval, dato og opsigelse. Bygget, men slukket (`FIRST_PAYMENT_NOTICE_FROM`).

### ✅ Implementeret (Fase 2 - KOMPLET!)

- **Billy/Dinero integration**: Fuld sync med webhooks for betalingsstatus
- **e-conomic integration**: ERP sync
- **CVR-opslag integration**: Automatisk udfyldning af virksomhedsdata
- **Fakturering system**: Draft → Sent → Paid workflow, PDF, email
- **KundeHUB (kundeportal)**: White-label med custom branding
- **Avanceret rapportering**: Revenue, time, project health reports

### ✅ Implementeret (Fase 3 - Browser Extension!)

- **Chrome Extension**: Manifest V3, Chrome Web Store ready
- **Firefox Extension**: Manifest V2, AMO ready
- **Real-time timer sync**: Intent-baseret synkronisering
- **Project auto-detection**: URL pattern matching
- **Gmail integration**: Email-to-task direkte fra Gmail
- **Oversigt**: 14 widgets, konfigurerbart. Åbnes fra popup'en. Udvidelsen rører ikke browserens nye fane: i Chrome kommer en lille udvidelse, TimeTrack Ny fane (endnu ikke udgivet), som viser oversigten på nye faner, i Firefox er "Brug TimeTrack som ny fane" et valg (slået fra fra start)
- **Offline support**: Offline queue med sync
- **Smart notifications**: Pattern detection, DND, digest mode

### ✅ Implementeret (Ekstra Features)

- **Team/Organization support**: Multi-user med roller
- **Platform-admin**: Forretningstal udelader testkonti som standard. Brug **Vis testkonti** for at tage dem med. Se [Admin og drift](ENTERPRISE-FEATURES.md#28-admin-og-drift) for manuel markering og mailfiltrering.
- **Notifications**: Email, Discord, Slack, Push, SMS
- **11 Cron jobs**: Automated tasks, reminders, sync
- **Webhooks**: Outgoing webhooks med retry logic
- **PWA support**: Installérbar, offline-capable
- **Startside efter login**: Vælg landingsside (Overblik/Tid/Opgaver/Kalender/Kunder/Projekter/Klippekort/Fakturaer) under Indstillinger; se ENTERPRISE-FEATURES.md S12

### 📅 Ikke Implementeret (Fremtidige Faser)

- MobilePay betalingsintegration
- Native mobilapp (iOS/Android)
- Gantt-chart visualisering
- Multi-currency support
- Outlook Calendar sync
- Voice assistant integration
- Blockchain time verification

---

**Senest opdateret:** 2026-01-30
