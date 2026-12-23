# Udgivelse af browser-udvidelsen

Udgivelsen til Chrome Web Store er automatiseret i
`.github/workflows/extension-publish.yml`. Workflowet bygger, tester og pakker
udvidelsen, uploader Chrome-zippen og sender den til review. Resultatet meldes
i ops-kanalen på Discord.

Store-ID: `omfnfamlmdfaobhcphdfhcnihcllekof`

Det gælder TimeTrack. TimeWren-bygget udgives ikke af workflowet endnu, se
[TimeWren](#timewren).

## Sådan udgiver du en ny version

1. Bump versionen de tre steder — de skal være ens, ellers stopper workflowet:
   - `browser-extension/manifest.json`
   - `browser-extension/manifest.firefox.json`
   - `browser-extension/package.json` (kør `npm install --package-lock-only`
     i `browser-extension/`, så `package-lock.json` følger med)
2. Skriv en ny sektion øverst i `browser-extension/CHANGELOG.md`.
3. Commit og merge til `main` via PR som normalt.
4. Tag merge-committen på `main` og push tagget:

   ```bash
   git checkout main && git pull
   git tag extension-v2.7.0
   git push origin extension-v2.7.0
   ```

Tagget skal hedde `extension-v` + præcis den version, der står i
`manifest.json`. Passer de ikke sammen, fejler workflowet, før der uploades
noget.

Et tag-push udgiver altid til alle brugere (`default`). Google reviewer
derefter versionen — typisk fra et par timer til et par dage. Discord viser
"sendt til review", når upload og indsendelse er gået igennem.

### Manuel kørsel

Under _Actions → Extension Publish → Run workflow_ kan du køre workflowet uden
at tagge. Committen skal stadig være merget til `main` — workflowet nægter at
uploade kode, der ikke har været gennem review (det gælder også tags):

- `publish = false` uploader kun zippen som udkast i Developer Dashboard, så
  du selv kan trykke "Indsend til review" bagefter.
- `target = trustedTesters` udgiver kun til de testere, der er sat op i
  dashboardet.

Versionen i `manifest.json` skal stadig være højere end den, der ligger i
butikken, ellers afviser Chrome Web Store uploaden.

Zip-filerne (Chrome og Firefox) gemmes i 90 dage som artefakt på kørslen.

## Engangsopsætning af Google-adgangen

Workflowet bruger Chrome Web Store API'et med en OAuth refresh token. Den skal
høre til den Google-konto, der ejer udvidelsen i Developer Dashboard.

1. **Eget Google Cloud-projekt.** Opret projektet "TimeTrack Release" i
   [Google Cloud Console](https://console.cloud.google.com/). Det holdes
   adskilt fra app'ens øvrige Google-integrationer, så en rotation her ikke
   rammer login eller kalender-sync.
2. **Slå API'et til.** _APIs & Services → Library → "Chrome Web Store API" →
   Enable._
3. **OAuth consent screen.** Vælg brugertype **Internal** (kræver at kontoen er
   i Google Workspace). Interne apps skal ikke verificeres, og deres refresh
   tokens udløber ikke efter 7 dage, som de gør for eksterne apps i
   testtilstand.
4. **OAuth-klient.** _Credentials → Create credentials → OAuth client ID →
   Application type: Desktop app._ Notér client ID og client secret.
5. **Hent en refresh token lokalt.** Åbn denne URL i browseren, logget ind med
   den konto der ejer udvidelsen (indsæt dit client ID):

   ```
   https://accounts.google.com/o/oauth2/auth?response_type=code&scope=https://www.googleapis.com/auth/chromewebstore&access_type=offline&prompt=consent&redirect_uri=http://localhost:8818&client_id=<CLIENT_ID>
   ```

   Efter godkendelse sender Google dig videre til `http://localhost:8818/?code=…`.
   Siden kan ikke indlæses — det er forventet. Kopiér værdien af `code` fra
   adresselinjen og byt den til en refresh token:

   ```bash
   curl -s https://oauth2.googleapis.com/token \
     -d client_id=<CLIENT_ID> \
     -d client_secret=<CLIENT_SECRET> \
     -d code=<CODE> \
     -d grant_type=authorization_code \
     -d redirect_uri=http://localhost:8818
   ```

   Svaret indeholder `refresh_token`. Koden kan kun bruges én gang og udløber
   efter få minutter.
6. **Gem som GitHub-secrets** i `mahope/timetrack` (_Settings → Secrets and
   variables → Actions_), og læg en kopi i Bitwarden:

   | Secret              | Værdi                              |
   | ------------------- | ---------------------------------- |
   | `CWS_CLIENT_ID`     | OAuth client ID                    |
   | `CWS_CLIENT_SECRET` | OAuth client secret                |
   | `CWS_REFRESH_TOKEN` | refresh token fra trin 5           |
   | `CWS_EXTENSION_ID`  | `omfnfamlmdfaobhcphdfhcnihcllekof` |

   Med `gh`: `gh secret set CWS_REFRESH_TOKEN --repo mahope/timetrack` (værdien
   indtastes interaktivt og havner ikke i shell-historikken).

`DISCORD_OPS_WEBHOOK_URL` findes allerede og deles med uptime-overvågningen.

## Rotation

- **Refresh token** (fx hvis den er lækket, eller workflowet fejler med
  `AUTH_FAILED`/`invalid_grant`): tilbagekald den gamle adgang under
  <https://myaccount.google.com/permissions>, gentag trin 5 og opdatér
  `CWS_REFRESH_TOKEN`. En token bliver også ugyldig, hvis kontoens adgangskode
  skiftes, eller hvis den ikke er brugt i seks måneder.
- **Client secret:** opret en ny secret på OAuth-klienten i Cloud Console,
  opdatér `CWS_CLIENT_SECRET`, kør en manuel kørsel med `publish = false` for at
  bekræfte, og slet derefter den gamle secret. En ny client secret kræver ikke
  en ny refresh token.
- Opdatér altid kopien i Bitwarden samtidig.

## Firefox (valgfrit)

Workflowet har et Firefox-job, der signerer `dist-firefox` med
`web-ext sign --channel listed` og sender versionen til review på
addons.mozilla.org. Jobbet springes over, indtil disse secrets findes:

- `AMO_JWT_ISSUER` og `AMO_JWT_SECRET` — fra
  <https://addons.mozilla.org/developers/addon/api/key/>

Begge er sat på repoet fra 22/12-2026. Kopien ligger i Bitwarden under
"TimeTrack: AMO API-nøgle (Firefox Add-ons)". Nøglen hører til Mahope-kontoen
på AMO og gælder hele kontoen, også cvrradar.

Add-on'et findes på AMO som `timetrack-dk`
(<https://addons.mozilla.org/firefox/addon/timetrack-dk/>). Version 2.9.1 blev
indsendt manuelt med `web-ext sign --amo-metadata` og `--upload-source-code`,
fordi et nyt, listet add-on kræver kategori, licens og beskrivelse. AMO kender
ikke dansk som sprog, så navn, resumé og beskrivelse står på engelsk
(`en-US`), og privatlivspolitikken er sat under "Manage Authors & License".
Senere versioner går gennem workflowet.

Bemærk: AMO beder normalt om kildekoden, når udvidelsen er bygget med en
bundler. Workflowet sender endnu ikke en kildekode-zip med
(`--upload-source-code`), så beder AMO om den til en ny version, uploades den
i AMO's Developer Hub (`git archive --format=zip -o kilde.zip <tag> browser-extension`).

## TimeTrack Ny fane (Chrome)

Fra 2.9.0 rører udvidelsen ikke Chromes nye fane. Den skal i stedet vises af en
lille, selvstændig udvidelse, **TimeTrack Ny fane** (`companion-newtab/`), som
bliver sin egen post i Chrome Web Store. Chrome Web Store tillader kun, at nye
faner ændres med `chrome_url_overrides`, og så skal det være udvidelsens eneste
formål, så det må ikke ligge i TimeTrack-udvidelsen. Udgivelsen af
TimeTrack-udvidelsen (workflowet ovenfor) rører ikke Ny fane-udvidelsen. Den er
ikke udgivet, og 2.9.1 er ikke koblet til den; se nedenfor.

Version: `companion-newtab/manifest.json` (1.0.0). Zip:
`npm run package:companion` giver `release/timetrack-newtab-v<version>.zip` uden
`key`. Butikstekster og begrundelse for tilladelser:
`store-assets/STORE_LISTING_NEWTAB.md`.

### Første udgivelse (rækkefølgen er vigtig)

TimeTrack 2.9.1 udkommer **uden** kobling til Ny fane-udvidelsen. Den findes
endnu ikke i butikken og har derfor intet id, og udviklings-id'et
(`scripts/dev-ids.mjs`) må aldrig udgives. 2.9.1 har ingen
`web_accessible_resources`, og Chrome-indstillingerne siger intet om nye faner
(`NEWTAB_COMPANION_AVAILABLE` er `false` i `src/lib/newtab-companion.ts`).
CHANGELOG, dokumentationen og hjemmesiden siger, at Ny fane-udvidelsen
**kommer**, ikke at den findes.

Koblingen kommer i to skridt, i denne rækkefølge:

1. **2.9.1 udgives som den er** (afsnittet ovenfor). Før noget bygges eller
   uploades, kører workflowet `npm run check:release-ids`, som fejler, hvis
   udviklings-id'et står i `manifest.json`.
2. **Opret Ny fane-posten som udkast** (a). `npm run package:companion`, og
   upload zippen som en **ny post** i Developer Dashboard. Gem den som udkast, og
   send den ikke til review. Butikken giver posten sit eget id. Tag id'et og den
   offentlige nøgle (_Package → View public key_).
3. **2.9.2: sæt id og nøgle ind** (b), og udgiv den (c).
   - Nøglen erstatter udviklingsnøglen i `companion-newtab/manifest.json`
     (`key`).
   - Id'et kommer ind i `manifest.json` som
     `"web_accessible_resources": [{"resources": ["newtab.html"], "extension_ids": ["<butiksid>"]}]`
     (posten findes ikke i 2.9.1).
   - `npm run test:build` fejler, hvis de to ikke passer sammen
     (`scripts/extension-id.mjs` regner id'et ud fra nøglen) eller hvis
     udviklings-id'et er med. `npm run check:release-ids` og
     `scripts/verify-newtab.mjs` kører som før; verify bruger `key` fra
     manifestet, så den følger den nye nøgle.
   - Den offentlige nøgle står på linje 7 i manifestet, og `.gitleaksignore` har
     en post for den linje. Står nøglen på en anden linje efter ændringen, skal
     posten rettes til den linje.
   - Noten i Chrome-indstillingerne er stadig skjult: butikssiden er ikke
     offentlig endnu.
   - Udgiv 2.9.2 som alle andre versioner (workflowet ovenfor), og **vent, til
     den er godkendt og live i butikken**.
4. **Send Ny fane-udvidelsen til review** (d). Pak og upload den igen (nu med den
   rigtige nøgle i manifestet, som pakkescriptet fjerner), fyld "Privacy
   practices" ud efter `STORE_LISTING_NEWTAB.md`, og skriv testoplysningerne i
   dashboardets felt til testinstruktioner (_Test instructions_). Anmelderen
   skal bruge TimeTrack 2.9.2 eller nyere fra butikken, ikke 2.9.1.
5. **Når Ny fane-udvidelsen er udgivet** (2.9.3 eller senere): sæt
   `NEWTAB_COMPANION_AVAILABLE` til `true`, peg `NEWTAB_COMPANION_URL` på
   butiksiden (`https://chromewebstore.google.com/detail/<id>`), sæt et link til
   den på afsnittet "Ny fane" i
   `src/app/(marketing)/browser-extension/page.tsx`, og ret "kommer" til
   "findes" i dokumentationen og hjemmesiden. `scripts/verify-newtab.mjs` læser
   konstanten og kontrollerer så, at noten og linket vises.

Hvis koblingen kommer i en anden version end 2.9.2, skal versionsnummeret rettes
i Ny fane-udvidelsens tekster: `companion-newtab/_locales/*/messages.json` og
`newtab.html` (beskeden "mangler eller er for gammel"), og
`store-assets/STORE_LISTING_NEWTAB.md`. `npm run test:build` kontrollerer, at
beskeden nævner 2.9.2.

Senere: lav en workflow-kørsel til Ny fane-udvidelsen (tag
`extension-newtab-vX.Y.Z`) på samme måde som `extension-publish.yml`, hvis den
skal opdateres jævnligt. Den ændrer sig næsten aldrig.

## TimeWren

Samme kode bygges også som TimeWren (README, afsnittet "Brands"):
`npm run package:timewren` giver
`release/timewren-extension-chrome-v<version>.zip` (Chrome og Edge) og
`release/timewren-extension-firefox-v<version>.zip`. Versionen er den samme som
TimeTracks. `extension-publish.yml` udgiver kun TimeTrack; TimeWren har ingen
butiksside endnu, så der uploades intet automatisk.

Før første TimeWren-udgivelse:

1. **Domæner.** Ret pladsholderne i `src/brand/brands.ts` (`TIMEWREN_HOSTS`,
   `infoUrl`) til de rigtige TimeWren Cloud-domæner, de samme som i
   `BRANDS_CONFIG`. Butiksteksterne i `store-assets/timewren/STORE_LISTING.md`
   bruger samme pladsholdere.
2. **Firefox-id.** Vælg det endelige `geckoId` i `src/brand/brands.ts`
   (pladsholder: `timewren-extension@timewren.com`). AMO binder add-on'et til
   id'et ved første upload, og det kan ikke ændres bagefter.
3. **Juridisk og support.** En engelsk privatlivspolitik for udvidelsen på
   TimeWren-domænet (butikkerne kræver et link; `PRIVACY_POLICY.md` er
   TimeTracks danske) og en supportadresse, der modtager mail.
4. **Butikskonti, på Mahope (CVR 39413892).**
   - Chrome Web Store: nyt item i Developer Dashboard. Ejes det af samme
     Google-konto som TimeTrack, kan OAuth-klienten og refresh tokenen
     genbruges; ellers gentag "Engangsopsætning" for den konto. Sæt
     `chromeWebStoreId` i `src/brand/brands.ts`, så bedøm-linket vises.
   - Edge Add-ons: konto i Microsoft Partner Center. Chrome-zippen uploades
     som den er.
   - Firefox AMO: nyt add-on med gecko-id'et fra trin 2. Sæt `listedOnAmo:
     true` i `src/brand/brands.ts`. AMO-nøglerne (`AMO_JWT_ISSUER`,
     `AMO_JWT_SECRET`) gælder hele kontoen og kan deles med TimeTrack.
5. **Secrets til et automatisk job** (når det bygges): `CWS_TIMEWREN_EXTENSION_ID`
   med det nye item-id, og `EXTENSION_TIMEWREN_SENTRY_DSN`, hvis TimeWrens
   fejlrapporter skal i et eget Sentry-projekt. Uden en DSN sender bygget
   ingen fejlrapporter. Jobbet skal bygge med `npm run package:timewren`,
   køre `npm run verify:brand -- timewren` og uploade
   `timewren-extension-chrome-v<version>.zip`. Indtil da uploades zipperne
   manuelt.
6. **Grafik.** Skærmbilleder (1280 × 800) og promo-billeder i TimeWrens
   udseende; `scripts/store-assets.mjs` laver kun TimeTracks. Ikonerne findes
   i `public/icons-timewren/`.
