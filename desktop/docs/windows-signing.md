# Windows Authenticode-signering

Status: signeringen er koblet ind i udgivelsen og testet med en låtsas-signer.
Der er endnu ikke købt eller verificeret en signeringskonto, så udgivelserne er
usignerede, til de seks Azure-værdier nedenfor findes. Luk ikke issue #21, før
en hentet installer består kontrollen nederst.

Udbyderen er Azure Artifact Signing (tidligere Trusted Signing). Denne ændring
køber eller aktiverer intet abonnement. Mads opretter kontoen som **Mahope, CVR
39413892**, gennemfører Microsofts organisationsverifikation og opretter en
**Public Trust**-certifikatprofil. En privat profil giver ikke tillid til
udgiveren på kundernes pc'er.

## Opsætning (én gang)

Giv CI's tjenesteprincipal rollen **Artifact Signing Certificate Profile Signer**
(ældre portaler: **Trusted Signing Certificate Profile Signer**) på
certifikatprofilen. Gem værdierne i Bitwarden og læg dem i GitHub-spejlets
Actions-indstillinger, hvor `release-desktop.yml` kører. Læg intet i Forgejo
eller i koden.

| Navn | Slags | Værdi |
| --- | --- | --- |
| `AZURE_CLIENT_ID` | Secret | Tjenesteprincipalens applikations-id |
| `AZURE_CLIENT_SECRET` | Secret | Tjenesteprincipalens hemmelighed |
| `AZURE_TENANT_ID` | Secret | Organisationens tenant-id |
| `AZURE_ENDPOINT` | Variable | Signeringskontoens regionale endpoint |
| `AZURE_ACCOUNT_NAME` | Variable | Signeringskontoens navn |
| `AZURE_PROFILE_NAME` | Variable | Navnet på den verificerede Public Trust-profil |

## Sådan opfører udgivelsen sig

Reglerne ligger i `scripts/windows-signing.ps1` og bruges af
`scripts/bundle-windows.ps1` og `release-desktop.yml` (jobbet `windows`).

- **Alt eller intet.** Findes alle seks værdier, signeres programfilen
  (`timetrack.exe` / `timewren.exe`) og derefter selve installeren. Mangler
  blot én, bygges en usigneret installer, der logger en advarsel, og
  signeringsværktøjet (`trusted-signing-cli`) installeres ikke. Release-noterne
  siger det (`windows-signing.txt` → `release-manifest.mjs`).
- **Ingen stille nedgradering.** Er signering konfigureret, fejler bygget, hvis
  signeringen fejler, eller hvis filen bagefter ikke har en **Valid**
  Authenticode-signatur med **tidsstempel**. Der falder aldrig tilbage til en
  usigneret fil. Workflowet tjekker også den installer, der uploades.
- **Rækkefølge.** Installeren Authenticode-signeres, før dens minisign-signatur
  til opdateringen laves. Signér aldrig en installer efter minisign-signaturen:
  det ændrer filen og gør opdateringens signatur ugyldig.
- Opdateringsnøgler, manifestformat og macOS-signering er uændrede.

## Test

`pwsh -NoProfile -File scripts/test-windows-signing.ps1` afprøver manglende og
delvis konfiguration, en signer, der fejler, og hver status, der ikke er `Valid`,
samt et manglende tidsstempel, med en låtsas-signer. Den kører i Windows-jobbet
i `.forgejo/workflows/v1.yml` og som første trin i udgivelsens Windows-job. Den
kan ikke bevise adgangen til Azure, ægte certifikattillid, tidsstempling eller
SmartScreens opførsel.

## Kontrol, før #21 lukkes

På en Windows-maskine, med installeren hentet fra den rigtige udgivelse:

```powershell
$file = '.\TimeTrack_VERSION_x64-setup.exe'
$sig = Get-AuthenticodeSignature -LiteralPath $file
$sig | Select-Object Path, Status, SignerCertificate, TimeStamperCertificate
if ($sig.Status -ne 'Valid') { throw "Ugyldig signatur: $file" }
if (-not $sig.TimeStamperCertificate) { throw "Tidsstempel mangler: $file" }
```

Tjek, at udgiverens certifikat siger Mahope, og at tidsstemplet findes. Kontrollér
installerens `.sig` med den eksisterende opdateringsnøgle, og prøv en opdatering
fra en installeret app på en testkanal. Prøv også en ren Windows-installation.
`Valid` beviser Authenticode-tillid, ikke at SmartScreen aldrig advarer: omdømmet
opbygges separat.

## Kilder

- [Microsofts signeringsintegrationer](https://learn.microsoft.com/en-us/azure/trusted-signing/how-to-signing-integrations)
