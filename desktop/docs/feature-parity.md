# Funktionsmatrix: desktop mod web

Skrevet 21/12-2026. Mads: "Vores apps både til ios, android, macos og windows skal også være 100% features!" og "bedre og nemmere, og mere powerfull, uden at gøre det avanceret".

Matrixen viser hver brugerrettet funktion i webappen og om desktop-appen har den. Den detaljerede regel-for-regel-sammenligning (moms, afrunding, klippekort-valg osv.) står i [`v1/PARITET-WEB.md`](v1/PARITET-WEB.md); her er overblikket.

**Hvilken app.** Desktop-appen er den nye GPUI-app i `crates/` (`tt-app`). Den gamle Tauri-app i `src-tauri/` og `src/` udgives ikke længere og er ikke med.

**Kilder.** Webappen (`mahope/timetrack`) kunne ikke hentes på maskinen, hvor matrixen er skrevet (ingen klon, ingen GitHub-adgang). Web-siden bygger derfor på [`v1/PARITET-WEB.md`](v1/PARITET-WEB.md) (læst i web @ `c80fa8619`, 22/11-2026), [`invoice-parity.md`](invoice-parity.md) og de device-endpoints, desktop selv kalder (`crates/tt-data/src/cloud`). Når web er tilgængelig, bør listen tjekkes mod `docs/FEATURES.md`, `docs/ENTERPRISE-FEATURES.md` og `src/lib/trpc/routers/` i web.

**Ikke afstemt.** Matrixen er ikke tjekket mod web efter 22/11-2026 og ikke mod `docs/ENTERPRISE-FEATURES.md`. Funktioner, web har fået siden, eller som kun står dér, mangler derfor i tabellerne og har intet estimat. Afstemningen står som punkt 10 under "Hvad mangler, samlet".

**Platforme og brands.** Én kodebase til macOS og Windows; forskellene er kun OS-integrationen (menulinje/systembakke, notifikationer, autostart, genveje), og de findes på begge. TimeTrack og TimeWren er samme app som byggekonfiguration (`--features brand-timewren`) og har derfor samme funktioner; TimeWren har engelsk, euro og egen server. Kolonnerne gælder begge brands. Mac App Store-udgaven (`--features mas`) har ingen sporing af programmer og vinduer (sandkassen); det er markeret, hvor det betyder noget.

**Status.** findes · delvis · mangler · hører ikke til på desktop. "Ny" = kommet til efter 0.2.33. Estimater er for én udvikler med appens nuværende mønstre og forudsætter, at web-endpointet findes, medmindre andet står.

**Device-API'et er grænsen.** Desktop taler med web gennem `extension.*`-procedurerne. Funktioner, som web kun har i sine egne routere, kræver et nyt endpoint i web, før desktop kan bygge dem (listen står i [`v1/PARITET-WEB.md`](v1/PARITET-WEB.md), afsnit 9).

## 1. Tidsregistrering og timer

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Start, pause, stop timer | findes | findes | Også fra menulinje/systembakke, kommandopalet og global genvej |
| Timer i menulinje/systembakke | findes | findes | Titlen viser `t:mm`, menuen start/pause/stop, dagens forslag, "Luk dagen" (`tray.rs`) |
| Timer synkroniseret med web og mobil | findes | findes | Samme timer-state som web (`extension.updateTimerState`, SSE) |
| Beskrivelse ved stop uden tekst | **ny** | **ny** | Som web: projektets navn, ellers kundens, ellers "Tidsregistrering" (før "Uden beskrivelse", der havnede på fakturaen). `tt-core/src/beskrivelse.rs` |
| Hurtig registrering (timer + kunde + tekst) | findes | findes | Hjem-skærmen |
| Global genvej til hurtig registrering | **ny** | **ny** | ⌃⌥N (macOS) / Ctrl+Shift+F11 (Windows): viser vinduet med markøren i timefeltet. Kan ændres eller slås fra i Indstillinger → Genveje |
| Globale genveje til timer og app | findes | findes | Start/pause, stop, vis app, pause sporing |
| Ret, flyt, forlæng og slet poster | findes | findes | Kalenderen: træk, Enter retter, sletning med bekræftelse |
| Poster uden tidspunkt ("1,5 t") | findes | findes | |
| Kopiér forrige uge | **ny** | **ny** | Kalenderens ugevisning: ikonknap, to tryk. Samme dag, tid, kunde, projekt og tekst; poster, der allerede står der, springes over |
| Inaktivitet: "du var væk 25 min, skal det med?" | findes | findes | Behold, træk fra, træk fra og stop, eller tildel til anden kunde (`idle.rs`) |
| Påmindelse, når ingen timer kører | findes | findes | Inden for arbejdstid, højst hver time; også lang timer og dagens gennemgang (`paamindelser.rs`) |
| Pomodoro | findes | findes | Desktop-only |
| Automatisk sporing og forslag (AI/regler) | findes | findes | Desktop-only. Ikke i App Store-udgaven, der i stedet foreslår fra kalenderaftaler |
| Forslag fra kalender (Mac-kalender, ICS-feed) | findes | findes | Mac-kalenderen kun på macOS; ICS på begge |
| Tags på poster | mangler | mangler | Web har tags. Kræver tags i `extension.entries` og en vælger. Ca. 2 dage |
| Masse-handlinger på poster | mangler | mangler | Vælg flere → flyt/fakturerbar/slet. Kan bygges på eksisterende endpoints. Ca. 2 dage |
| Afrunding af fakturatid pr. kunde | **ny** | **ny** | Regel på kunden (`15 op`, `30 ned`, `10 nærmeste`, `ingen`). Runder fakturalinjer i lokale kladder; med en konto kun når "Brug afrunding på fakturaer" (web's `roundInvoiceHours`) er slået til på kunden. Den registrerede tid røres ikke |
| Afrunding pr. projekt og bruger | mangler | mangler | Reglen er porteret (`tt-core/src/afrunding.rs`), men brugerens indstilling findes ikke i device-API'et. Ca. 1 dag efter web-endpoint |
| Timere under 60 sekunder | anderledes | anderledes | Desktop gemmer dem ikke (bevidst, mod støjposter); web gemmer 0,01 t. Til afgørelse |

## 2. Kunder, projekter, opgaver

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Kunder: opret, ret, arkivér, genaktivér | findes | findes | Arkivering kræver to tryk som web |
| Kundens adresse (gade, postnr., by, land) | **ny** | **ny** | Felter i formularen og én linje på kundekortet. Sendes til web (`clients.update`) |
| CVR- eller momsnummer | **ny** | **ny** | Fri tekst op til 20 tegn som web (før kun 8 cifre, så udenlandske numre ikke kunne skrives) |
| CVR-opslag (navn og adresse fra CVR) | mangler | mangler | Web har `ext/cvr.ts`. Ca. 1 dag, hvis endpointet kan kaldes med enhedstoken |
| Betalingsfrist, intern kunde, timepris, farve, domæner | findes | findes | |
| Hård sletning af kunde | hører ikke til | hører ikke til | Archive over delete (CLAUDE.md) |
| Kundens godkendelsesflow og månedlige statusrapport | mangler | mangler | Opsætning bør blive i web; desktop kunne vise status. Ca. 1 dag + endpoint |
| Projekter: opret, ret, status, budget, timepris, arkivér | findes | findes | |
| Advarsel ved 80 % og 100 % af projektets budget | **ny** | **ny** | Hjem og projektlisten, med forventet dato for opbrugt budget |
| Projekt: fast pris, månedligt budget, start/slut | mangler | mangler | Felterne bevares, men vises ikke. Ca. 1 dag |
| Opgaver: liste og tavle med web's egne kolonner | findes | findes | Flyt med træk eller `[` `]`; offline-kø |
| Opgaver: opret, ret, frist, prioritet, estimat, log tid | findes | findes | |
| Opgaver: rækkefølge i kolonne | anderledes | anderledes | Desktop sorterer selv; `extension.tasks.move` tager `orderedTaskIds`. Ca. 1 dag |
| Opgaver: slet, underopgaver, kommentarer, tildeling | mangler | mangler | Kræver web-endpoints (PARITET-WEB afsnit 9, punkt 8-11). Ca. 3 dage |
| Opgavekolonner: opret, omdøb, slet | mangler | mangler | Kræver `extension.taskStatuses.*`. Ca. 1 dag |

## 3. Klippekort

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Opret, ret, fyld op, arkivér | findes | findes | |
| Saldo og forbrug (huller), lav saldo som web | findes | findes | Også på Hjem og i rapporter |
| Automatisk træk ved ny post | findes | findes | Serveren i cloud, `tt-core` lokalt |
| Forbrugshistorik og CSV | findes | findes | |
| Vælg klippekort på den kørende timer | **ny** | **ny** | Automatisk, intet kort eller et bestemt kort |
| Overtræks-politik, klipstørrelse, 0 kr.-kort | mangler | mangler | Ca. 1 dag |

## 4. Fakturaer

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Kladde fra ufaktureret tid, rette linjer | findes | findes | |
| Overblik over ufaktureret tid | **ny** | **ny** | Kort på Hjem med værdi, ældste post og de største grupper pr. kunde og projekt |
| Send til kunden (med bekræftelse), markér sendt, påmindelse | findes | findes | Se `invoice-parity.md` |
| Markér betalt med dato | findes | findes | |
| Web's PDF og moms | findes | findes | Cloud: web's PDF og tal. Lokalt: egen PDF |
| Linjer med styk (antal × pris) | delvis | delvis | Vises som timer. Ca. 1 dag |
| Kreditnota | mangler | mangler | Kræver `extension.invoices.createCreditNote`. Ca. 1 dag |
| Eksport til Billy, Dinero, e-conomic | mangler | mangler | Eksporten findes i web; desktop mangler `extension.integrations.status`. Ca. 1 dag |
| Gentagne fakturaer og skabeloner | mangler | mangler | Kræver endpoints. Ca. 2 dage |
| Opsætning af integrationer | hører ikke til | hører ikke til | Nøgler og produkter sættes op i web |

## 5. Rapporter

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Uge, måned, valgfri periode | findes | findes | |
| Tid pr. kunde, projekt, dag | findes | findes | |
| Tid pr. uge og måned | **ny** | **ny** | Nyttigt i en måneds- eller kvartalsperiode. Oversatte navne ("Uge 44, 2026", "Oktober 2026") |
| Sammenlign med forrige periode eller samme periode sidste måned | **ny** | **ny** | De største ændringer vises pr. kunde og projekt, ikke pr. dag, uge eller måned |
| Tid pr. opgave, tag, medlem | mangler | mangler | Opgave kan regnes lokalt (ca. ½ dag); tag og medlem kræver data fra web |
| Filtre (kunde, projekt, fakturerbar, faktureret) | mangler | mangler | Datalaget kan filtrere på kunde og projekt; UI mangler. Ca. 1 dag |
| CSV-eksport | findes | findes | Grupperet og rå |
| Excel, PDF | mangler | mangler | Ca. 1 dag |
| Momsoverblik | delvis | delvis | Lokalt kvartal og 25 %; i cloud henvises til web. Web's momsperioder og SKATs frister (18. august for juni, næste bankdag efter helligdage) er porteret i `tt-core/src/faktura.rs` (`compute_vat_overview`) og paritetstestet, men appen kalder dem ikke endnu |

## 6. Kalender

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Dag, uge, måned | findes | findes | |
| Træk for at oprette, flytte og ændre længde | findes | findes | |
| Filter faktureret/ikke faktureret | findes | findes | |
| Mødeforslag fra kalender og videomøder | findes | findes | Desktop-only |

## 7. Fravær, overtid, team

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Fravær (ferie, sygdom, fridage) | mangler | mangler | Web har fridage (`day-off`). Kræver `extension`-endpoint til at læse og registrere. Ca. 2 dage |
| Ugemål og overtid/flex | mangler | mangler | Kræver brugerens ugemål og arbejdstid pr. ugedag fra web (PARITET-WEB afsnit 9, punkt 6). Ca. 2 dage |
| Team: medlemmer, roller | hører ikke til (endnu) | hører ikke til (endnu) | Administration bliver i web; Indstillinger → Konto linker dertil |
| Godkendelse af timesedler | mangler | mangler | For ledere i små bureauer. Kræver endpoints. Ca. 3 dage |
| Skift organisation | findes | findes | |

## 8. Indstillinger, konto, abonnement

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Log ind (browser + enhedskode), log ud | findes | findes | |
| Lokal tilstand uden konto | findes | findes | Livstidslicens eller prøveperiode |
| Plan og grænser (entitlements) | findes | findes | |
| Køb og abonnement | delvis | delvis | Køb sker i web (link); App Store-udgaven har køb i appen og "Gendan køb". **Ny:** importrapporten og de afviste registreringer linker til abonnementssiden, når planens grænse er nået |
| Global timepris, firmaprofil, bank, logo | delvis | delvis | Lokalt i appen; i cloud står de i web. Kræver endpoint for at rette dem herfra. Ca. 1 dag |
| Sprog | findes | findes | 6 sprog (web: da/en) |
| Genveje, kan ændres | findes | findes | Også den nye "Hurtig registrering" for eksisterende brugere |
| Start ved login (autostart) | findes | findes | LaunchAgent / `HKCU\…\Run`; App Store: `SMAppService` |
| Backup og gendan (lokal tilstand) | findes | findes | |

## 9. Notifikationer og offline

| Funktion | macOS | Windows | Note |
|---|---|---|---|
| Systemnotifikationer (inaktivitet, påmindelser, pomodoro, møder) | findes | findes | Notification Center / Windows-toasts, hovedafbryder i Indstillinger |
| Mail-, Slack- og push-notifikationer | hører ikke til | hører ikke til | Sendes af web |
| Offline-kø | findes | findes | Ændringer i cloud køes og sendes, når nettet er tilbage; fejlede ender i en "døde breve"-liste, der kan gendannes |
| Live-opdatering fra web (SSE) | findes | findes | |

## Hvad mangler, samlet

Efter daglig brug for en freelancer (estimater som ovenfor):

1. Filtre i rapporter (kunde, projekt, fakturerbar): ca. 1 dag
2. Masse-handlinger på poster: ca. 2 dage
3. Tags: ca. 2 dage
4. Fravær og ugemål/overtid: ca. 4 dage, kræver web-endpoints
5. Afrunding pr. projekt og bruger: ca. 1 dag, kræver web-endpoint
6. Fakturalinjer med styk, kreditnota, Billy/Dinero/e-conomic: ca. 3 dage, to af dem kræver web-endpoints
7. Opgaver: rækkefølge, slet, underopgaver, kommentarer, tildeling, kolonner: ca. 5 dage, kræver web-endpoints
8. Godkendelse af timesedler (team): ca. 3 dage, kræver web-endpoints
9. CVR-opslag: ca. 1 dag
10. Afstem matrixen mod web efter 22/11-2026 og `docs/ENTERPRISE-FEATURES.md` (kræver en klon af web): ca. ½ dag, plus estimater for det, der dukker op

## Skærmbilleder

Taget 21/12-2026 med den headless test `probe_skaermbilleder` på Linux (Docker, wgpu på Mesa's lavapipe) med demodata, ikke på macOS eller Windows. Skærmene tegnes af samme GPUI-kode på alle tre, men skrifttyper og vindueskrom kan afvige en smule.

- Kalender med kopiknappen (ikonet til venstre for "Ny registrering"): [lys](v1/skaermbilleder-paritet/kalender-lys.png), [mørk](v1/skaermbilleder-paritet/kalender-moerk.png)
- Rapporter med "Tid pr." Kunde, Projekt, Dag, Uge, Måned: [lys](v1/skaermbilleder-paritet/rapporter-lys.png), [mørk](v1/skaermbilleder-paritet/rapporter-moerk.png)
- Kundeformularen med adresse og CVR/momsnummer (`TT_DEMO=formular`): [lys](v1/skaermbilleder-paritet/kunder-formular-lys.png), [mørk](v1/skaermbilleder-paritet/kunder-formular-moerk.png)
