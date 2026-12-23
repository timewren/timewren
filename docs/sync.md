# Sync mellem web, desktop, mobil og browserudvidelsen

Én side om, hvordan timeren og tidsposterne holdes ens på alle enheder, hvilke
regler serveren håndhæver, og hvad klienterne skal gøre. Detaljerne står i
[timer-sessions](architecture/timer-sessions.md) (sessionsmodellen),
[device-api](architecture/device-api.md) (token-API'et),
[offline-koe](offline-koe.md) (offline-køen) og runbooken
[timer-fejlsoegning](runbooks/timer-fejlsoegning.md).

## Grundreglen: serveren er sandheden

Hver bruger har **én** timerrække (`timer_states`, unik på `user_id`). Den er
svaret på "kører der en timer nu?" for alle enheder. Rækken har:

- `version`, som stiger ved hver skrivning. Den bruges som etag: en klient
  sender `expectedVersion`, og skrivningen lander kun, hvis ingen har skrevet
  imellem.
- `current_session_id`, et server-udstedt id pr. timerkørsel (`timer_sessions`).
  En skrivning med `sessionId` lander kun på netop den session, ellers
  svarer serveren `session_mismatch`, og klienten adopterer serverens tilstand.
- `last_synced_at`/`last_synced_from` og `client_seen_at`: hvem der sidst skrev
  eller læste. Serverens auto-pause og stabilitetsvagten læser dem.

Tidsposter (`time_entries`) er idempotente på to måder: `client_entry_id`
(klient-genereret nøgle, unik) og `timer_session_id` (én session bliver højst
én post, unikt indeks). Hver skrivning til timeren logges i `timer_events`
med kilde og klientversion (`client_hint`).

| Del                                    | Hvor                                                           |
| -------------------------------------- | -------------------------------------------------------------- |
| Timerens tilstand og vagter            | `src/lib/trpc/routers/timerSync.ts` (web, mobil, REST v1)      |
| Extension og desktop (token)           | `src/lib/trpc/routers/extension.ts`, `ext/timer.ts`            |
| Stop-protokollen (claim → gem → confirm) | `src/lib/timer/stop-protocol.ts`, `sessions.ts`              |
| Desktop-synk af poster                 | `src/app/api/desktop/sync/{push,pull,full}`, `desktop_sync_tombstones` |
| Live-signaler                          | `/api/realtime` (web, SSE), `/api/ext/stream` (desktop, SSE), `/api/shapes/*` (Electric, beta) |
| Klientversioner                        | `src/lib/client-version/`                                      |
| Ur-forskel                             | `src/lib/timer/clock-skew.ts`                                  |
| Måling af synk-latens                  | `src/lib/timer/sync-latency.ts`, `/admin/stabilitet`           |

## Sekvens: start på mobilen, stop på web

```mermaid
sequenceDiagram
    autonumber
    participant M as Mobil
    participant S as Server (timer_states + timer_sessions)
    participant R as Realtime (SSE)
    participant W as Web-fane
    M->>S: timerSync.sync(isFreshStart, startTime, clientOpId?)
    S->>S: upsert med vagter i samme sætning, ny session, version+1
    S-->>M: success, sessionId, version, serverTime
    S->>R: publishTimerEvent("sync")
    R-->>W: "timer ændret" (kun et signal, ingen data)
    W->>S: timerSync.getState
    S->>S: gem første læsning fra en anden enhedstype (synk-latens)
    S-->>W: isRunning, startTime, sessionId, version, serverTime, clientUpdate
    Note over W: Uden realtime: samme læsning hvert 30. s
    W->>S: claimForStop(sessionId, expectedVersion)
    S-->>W: claim + sessionens projekt/kunde (øjebliksbillede)
    W->>S: time.create(timerSessionId, clientEntryId)
    S->>S: post + session = saved i én transaktion
    W->>S: confirmStop(sessionId)
    S->>R: publishTimerEvent("stopped")
    R-->>M: "timer ændret"
    M->>S: getStateWithVersion
    S-->>M: isRunning=false
```

Realtime-beskeder bærer aldrig data. De siger kun "kig nu", og klienten læser
den autoritative tilstand. Falder realtime ud, kører alle klienter videre på
polling (web 30 s, extension 30 s via alarm, mobil 30 s i forgrunden).

## Konfliktregler

Alle regler står som prædikater i den atomiske upsert (`setWhere`), aldrig som
"læs og skriv bagefter".

| Situation                                           | Regel                                                                                  |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| To enheder starter på samme tid                     | Højst én aktiv session (unikt indeks). En start med `clientOpId` lander kun på en række uden aktiv session; den anden får `already_running`/`startRejected` og adopterer. |
| Samme start sendt to gange (tabt svar, offline-kø)  | Samme `clientOpId` = samme start: `deduplicated`.                                      |
| To enheder stopper samme timer                      | Claim kræver `expectedVersion`. Den første vinder; den anden får `version_mismatch`/`session_mismatch`. Én session bliver højst én post. |
| Offline-stop kommer efter en ny online-start        | Stoppet bærer den gamle sessions id og rammer ikke den nye (#1333).                    |
| Kundeskift mens timeren kører                       | Lander kun på klientens egen session (`sessionId`, eller `expectedStartTime`/samme start for mobil). Aldrig midt i et stop fra en anden kilde. |
| En gemt session sendes igen af en forældet klient   | Genopstandelses-vagten (`resurrection.ts`) og `currentSessionNotSavedSql`.             |
| Gammel klient                                        | Under `MIN_CLIENT_VERSIONS`: skrivninger afvises med `CLIENT_TOO_OLD` (412/426, extension ≤ 2.5.1: 503). Tilstandssvar viser `clientUpdate` på forhånd. |
| Slettet post, som desktop stadig har                | `desktop_sync_tombstones`: pull fortæller enheden, at posten skal arkiveres.           |

## Ur-forskel

Klienterne sender timerens start fra deres eget ur. Fra december 2026:

- Alle tilstandssvar har `serverTime` (ISO). En klient regner sin forskel ud
  med `clockOffsetMs(serverTime, sendt, modtaget)` og lægger den til sit ur,
  før den sender tidsstempler og viser forløbet tid.
- En start, der ligger mere end 2 min ude i fremtiden, kan ikke være rigtig.
  En ny start får serverens nu. Skrivninger til den kørende session beholder
  rækkens start. Vagterne ser stadig klientens rå værdi, så en forældet klient
  afvises som før og adopterer serverens tilstand. `sync` svarer med
  `startCorrectedMs`, og hændelsen får `detail.clockSkewMs`.
- Et ur, der går for langsomt, kan serveren ikke skelne fra "startede
  tidligere". Det kræver, at klienten bruger `serverTime`.

## De fem signaler fra stabilitetsvagten (okt-dec 2026)

| Signal                                                    | Årsag fundet i koden                                                                                                                                                       | Rettet                                                                                                                                                          | Test                                                                                     |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `client_switch` (og genopstandne timere)                  | App build 4/5 sender versionsheader og Bearer-token og blev derfor ikke genkendt som "ældre app". Dens heartbeat uden `sessionId` lagde en gemt sessions start og kunde oven på en ny session fra web. | Et mobil-heartbeat uden `sessionId` skal have samme start som rækken.                                                                                           | Model: "RETTET K5 mobil (build 5, server)"                                               |
| `time_jump`, `hours_mismatch` (ur-forskel)                  | En telefon 10 min foran gemte en start 10 min ude i fremtiden. Andre enheder viste for lidt tid, og et stop andetsteds gav et skævt tidsrum.                              | Fremtidige starter rettes (se ovenfor); `serverTime` i alle svar.                                                                                               | Model: "RETTET ur-forskel (…)" for app (ny og build 5), extension (2.6.0 og 2.5.x) og web; `clock-skew.test.ts` |
| `runaway_timer`                                           | En glemt timer, mens en web-fane, extensionen eller desktop står åben: deres heartbeats og læsninger er livstegn, så serverens auto-pause ventede for evigt, og timeren passerede 10 t. | Loft i auto-pausen: krydser sessionen 9 t 30 min i den igangværende periode, mens en klient stadig læser, pauses den med tiden talt med til seneste livstegn (højst ~10 min før). Genoptager brugeren efter loftspausen, pauses perioden ikke igen; en manuel pause eller en pause efter tavshed lige under loftet fritager ikke (hændelsens `detail.cause` skelner `ceiling` fra `inactive`). Kun med auto-pause slået til. | Model: `runaway-ceiling.dbtest.ts` (læsning og oprydning hvert 5. min, vagten hvert kvarter, til over 10 t; manuel pause ved 9 t 25 min; pause efter tavshed ved 9 t 23 min) |
| `hours_mismatch` (desktop)                                | Desktop-push beholdt et sendt timetal, der ikke kunne rummes i start/slut (starten var seneste genoptagelse).                                                              | Starten flyttes til slut − timer, som `time.create` gør (`entry-span.ts`).                                                                                       | `desktop-sync.test.ts`                                                                   |
| `outdated_client` / `stale_client`                        | En gammel klient opdagede først, at den var for gammel, når en start eller et stop blev afvist. REST v1 smed vagtfelterne væk, så en API-kalder kunne overskrive en kørende session. | `clientUpdate` (`update_required`/`update_recommended`) i tilstandssvarene; `POST /api/v1/timer` sender `sessionId`, `clientOpId`, `expectedVersion` og `expectedStartTime` videre, og de to sidste gælder på alle skrivninger, også pauser (`version_conflict`; en opdatering af en kørende timer med forkert start får `not_running` med `sessionMismatch`). | `client-version/__tests__/status.test.ts`, `api/timer-guards.test.ts`, model: `rest-guards.dbtest.ts` |
| `Degraded HTTP Operation` på `GET /api/shapes/ext/timer`  | Long-poll: når extensionen selv lukkede forbindelsen, blev det logget som fejl og besvaret 502. Ingen tidsgrænse mod Electric. | 499 uden fejllog ved klient-abort, 504 + `Retry-After` efter 60 s. Tokenet slås op ved hver runde (ingen cache), så tilbagekaldelse virker straks. Gælder også `/api/shapes/[resource]`.                                      | `shapes/ext/timer/__tests__/route.test.ts`, `electric/__tests__/upstream.test.ts`        |

Ikke rettet her, med vilje:

- **Inaktivitet før loftet.** At pause på `is_idle` alene er for usikkert:
  web-fanen melder inaktiv, når brugeren arbejder i et andet program.
  Extensionens og desktoppens egne inaktivitets-spørgsmål er den rigtige vej
  til at fange en glemt timer tidligere end loftet på 9 t 30 min.
- **Extension 2.5.x' kundeskift** sender hverken session eller start, så
  serveren kan ikke skelne et forældet skift fra et bevidst. Løses ved at hæve
  minimummet til `extension=2.6.0` (runbook afsnit j).

## Klientversioner

Alle klienter sender `x-timetrack-client: <type>/<version>`. Serveren afviser
skrivninger under `MIN_CLIENT_VERSIONS`. Sæt desuden gerne
`RECOMMENDED_CLIENT_VERSIONS` (samme format), så tilstandssvarene giver
`clientUpdate.status = "update_recommended"`, før minimummet hæves:

```json
"clientUpdate": { "status": "update_required", "kind": "mobile", "minimum": "1.0.0+6",
                  "message": "Din TimeTrack-app er for gammel — opdatér for at fortsætte" }
```

`status` er `ok`, `unknown` (ingen header), `update_recommended` eller
`update_required`. Feltet findes på `timerSync.getState`,
`timerSync.getStateWithVersion`, `extension.getTimerState` og
`extension.getTimerStateWithVersion`.

## Måling: hvor hurtigt ser en anden enhed timeren?

Når en klient læser timeren og får en session, som en anden enhedstype
startede for under 5 min siden, tælles første læsning pr. session og kilde.
Latensen er `nu − timer_sessions.created_at`, begge serverens tider. Det sker
i to skridt, hver i sin egen transaktion, så de to tabeller hverken har en
direkte nøgle eller et fælles transaktions-id (PostgreSQL's `xmin`) imellem
sig, og ingen af dem gemmer den præcise læsetid:

1. `timer_sync_seen` deduplikerer pr. session og læsende kilde, men gemmer
   kun en HMAC-nøgle (med `BETTER_AUTH_SECRET`) og et udløb: sessionens
   målevindue (start + 5 min) rundet op til hele 5 min. Hverken session-id,
   kilde, præcis læsetid eller latens står i rækken, og nøglen kan ikke
   genberegnes uden hemmeligheden. Udløbet afslører dog et 5-minutters
   vindue for sessionens start (udløb 08.10 = start efter 08.00 og senest
   08.05). Er der kun én session i det vindue, kan rækken knyttes til
   den, mens rækken lever. `timer-cleanup` (hvert 5. min) sletter rækken ved
   udløbet, altså senest 10 min efter timerstart. Sessionsrækken skrives ikke.
2. `timer_sync_latency` lægger 1 til en tæller pr. døgn, retning og
   latens-spand (højst 0,5, 1, 2, 3, 5, 10, 15, 30, 60, 120 eller 300 s).
   Ingen session, bruger, kunde eller klokkeslæt. Ryddes efter 30 dage.

Det er ikke en garanti for anonymitet. Ved få observationer kan en måling
stadig udledes for en session: er der kun én mobilstart det døgn og kun én
tæller fra mobil (fx mobil → web, antal 1, højst 15 s), kender man både
sessionens læsende kilde og latensspand uden at kende HMAC-hemmeligheden. Den
præcise latens står der ikke.

Mange observationer lukker heller ikke hullet helt. De to skrivninger får hver
sit transaktions-id, men id'erne tildeles fortløbende. Mens rækken i
`timer_sync_seen` findes, kan en, der læser databasen, parre den med den
tællerrække, der har det nærmeste højere `xmin`, og dermed sandsynligvis få
læsende kilde og latensspand for den seneste optælling i den tællerrække. Med
udløbsvinduet fra punkt 1 kan det føres tilbage til en session, hvis kun én
passer.

`/admin/stabilitet` viser median og 90-percentil for de seneste 7 dage, samlet
og pr. retning (fx mobil → web), som "højst" spandens grænse.

Grænser: to web-faner på hver sin computer er samme kilde og måles ikke mod
hinanden. Desktoppens SSE-strøm tæller først, når appen læser tilstanden
(`extension.getTimerStateWithVersion`). Tallet er "første læsning", ikke
"første gang brugeren kiggede".

## Hvad klienterne skal ændre

Serveren er bagudkompatibel: alle nye felter er valgfrie, og gamle klienter
virker videre. For at få fuld effekt:

| Klient                               | Skal                                                                                                                                                                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mobil** (`timetrack-app`)          | Sende `x-timetrack-client: mobile/<version>+<build>` med numerisk build. Bruge `serverTime` til ur-forskel i visning og i `startTime`. Vise `clientUpdate` som banner ("Opdatér appen") og blokere start ved `update_required`. Når alle brugere er på en build med `sessionId`: hæv `MIN_CLIENT_VERSIONS` for mobil. |
| **Desktop** (`timetrack-desktop`)    | Sende `x-timetrack-client: desktop/<version>` på tRPC og desktop-sync. Sende `timerSessionId` ved push af en timerpost (fase 2, punkt 3 i timer-sessions.md). Læse `errors[].appCode` i stedet for at søge i fejlteksten. Bruge `serverTime` og vise `clientUpdate`. |
| **Browserudvidelsen**                | Bruge `serverTime` fra `getTimerStateWithVersion` til ur-forskel. Vise `clientUpdate` i popup'en. Når 2.6.0 er udbredt: hæv minimummet til `extension=2.6.0`.                                                                                  |
| **Web** (dette repo)                 | Bruger allerede `sessionId`, `clientOpId` og `expectedVersion`. Næste skridt: beregn ur-forskel fra `serverTime` i `useTimerSync`.                                                                                                       |
| **REST v1 / integrationer**          | Send `sessionId` eller `expectedVersion` på `POST /api/v1/timer`, når I opdaterer en kørende timer, og `clientOpId` på en start, der kan gentages.                                                                                       |
