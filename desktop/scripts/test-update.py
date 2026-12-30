#!/usr/bin/env python3
"""Prøver opdateringen på Windows og macOS med rigtige pakker og en rigtig start af appen.

    python scripts/test-update.py --brand timetrack --new TimeTrack_0.2.36_x64-setup.exe --version 0.2.36
    python scripts/test-update.py --brand timetrack --new darwin-aarch64-TimeTrack.app.tar.gz --version 0.2.36
    python scripts/test-update.py --selvtest     (sammenligningerne, kan køres overalt)

Den kører kun på GitHubs engangsmaskiner: den installerer, sletter appens data og spærrer appens netadgang.
Appens egen opdateringskode (`updater.rs`) kører ikke her. Installeren (Windows) eller udskiftningen af
filerne (macOS) gøres på samme måde udefra. Signaturen og `replace_bundle` har egne enhedsprøver.

1. Den udgivne version får data (TimeTrack: flyttet fra en god 0.2.22-database) og en timer, der kører.
   Appen er åben, mens den opdateres, som når brugeren trykker "Genstart". Alle tabeller og indstillinger
   skal være de samme bagefter. Så lægges den udgivne version tilbage: den skal kunne åbne dataene.
2. Kun TimeTrack: en 0.2.22-database med én post, der slutter før den starter. Den udgivne version
   får prøven først. Derefter skal den nye flytte alt andet og skrive posten i en fil.
3. Kun TimeTrack: den rigtige 0.2.22 opdateres direkte, og én post mangler en beskrivelse. Alt skal med.

Facit i 2 og 3 er det, den udgivne version selv flyttede fra den gode database i 1. Undtagelsen er
fakturaerne: de skal have beløbene fra 0.2.22-databasen, for til og med 0.2.35 blev de regnet om. Den
gamle apps mappe skal være uændret til sidst, byte for byte.
"""
import argparse
import hashlib
import json
import os
import plistlib
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROD = Path(__file__).resolve().parent.parent
SQL = ROD / "crates/tt-app/src/migrate"
KILDE = "https://github.com/mahope/timetrack-releases/releases/download"
NAVN = {"timetrack": "TimeTrack", "timewren": "TimeWren"}
# Udgivne pakker, vi opdaterer fra: SHA-256 for Windows og macOS (Apple silicon). Tilføj hver ny udgave.
UDGIVET = {
    ("timetrack", "0.2.22"): ("73020694515fa1b330469b003a7d10c48ccce620a291c7df719fa2f3cdb0e68e",
                              "0c3f5e8096d3e8e0b7ccfde7b969cb518c7b50bc94f797b355223b1590e2a905"),
    ("timetrack", "0.2.34"): ("b38f0a12c841043bf7d72f538e18b538f3fc858bb0ad6fd43f2d18987aa621d9",
                              "d582e7772a67467b58de518ca948ce957206133357100637e42b0b3b724ef593"),
    ("timetrack", "0.2.35"): ("7820e74dffaf5ee9db64a17fc5be3e1aca7395b121c2c7f30919bf43799af35d",
                              "51f65123463f09d299b8851e776ec64f0fa6efafeb8d53ad199657de01ae2a58"),
    ("timewren", "0.2.34"): ("2b27baceef5b3c85208135a627604a4363b6a2c9ab92bda2c80fe30e3b8a6fdf",
                             "9316bd695dcd52e8e5ee8291d640e6510a3b99df0101b3b9dcd6351f0d700c99"),
    ("timewren", "0.2.35"): ("2575160773666b701346237d550717b17df9717dd756a1487b01da45737ebf88",
                             "e32d2ac9b6773f593932b1f7b8c9d20570344c275b6c6d40480c17ab34a2bd43"),
}
GAMMEL_APP = "0.2.22"
# Felter, 0.2.36 tilføjer til den lokale database. De skal være tomme på alt, der fandtes i forvejen.
NYE_FELTER = {"invoices": {"vat_rate", "vat_amount"}}
# Fakturaerne i fixture-0.2.sql: nummer, kunde, beløb, moms, status.
FAKTURAER = [("F-7", "Bageriet", 1800, 450, "sent"), ("F-8", "Gammel kunde", 900, 225, "sent")]
FORKERT = ("INSERT INTO time_entries (id, project_id, client_id, description, start_time, end_time, duration, is_billable,"
           " is_running, source) VALUES ('d-1', 'p-shop', 'c-bager', {tekst}, '2026-06-15T10:00:00', '2026-06-15T{slut}:00:00',"
           " 3600, 1, 0, 'manual');")


class Fejl(Exception):
    pass


def kraev(ok, tekst):
    if not ok:
        raise Fejl(tekst)


def tal(v):
    return tuple(int(x) for x in v.split("-")[0].split("."))


# ------------------------------------------------------------ data

def gammel_database(mappe, ekstra=""):
    """Den gamle apps mappe med de samme testdata som prøverne i migrate/tests.rs."""
    mappe.mkdir(parents=True)
    c = sqlite3.connect(mappe / "timetrack.db")
    for fil in ("schema-0.2.sql", "fixture-0.2.sql"):
        c.executescript((SQL / fil).read_text(encoding="utf-8"))
    c.executescript(ekstra)
    c.commit()
    c.close()


def tabeller(db):
    """Alle rækker i alle tabeller, uanset rækkefølge."""
    c = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    try:
        navne = [n for (n,) in c.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
        ud = {}
        for n in sorted(navne):
            cur = c.execute(f'SELECT * FROM "{n}"')
            felter = [d[0] for d in cur.description]
            ud[n] = sorted((json.dumps(dict(zip(felter, r)), sort_keys=True, default=str) for r in cur))
        return ud
    finally:
        c.close()


def uden_nye_felter(data):
    """Tomme nye felter er i orden, men kun dem i NYE_FELTER, og kun når de er tomme."""
    ud = {}
    for n, raekker in data.items():
        nye = NYE_FELTER.get(n, set())
        ud[n] = sorted(json.dumps({k: v for k, v in json.loads(r).items() if v is not None or k not in nye}, sort_keys=True)
                       for r in raekker)
    return ud


def fakturaer(db):
    c = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    try:
        r = c.execute("SELECT i.invoice_number, c.name, i.amount, i.vat_amount, i.status FROM invoices i"
                      " JOIN clients c ON c.id = i.client_id ORDER BY i.invoice_number")
        return [(n, k, float(a), None if m is None else float(m), st) for n, k, a, m, st in r]
    finally:
        c.close()


def indhold(db):
    """Brugerens data uden id'er, så to flytninger kan sammenlignes."""
    if not db.is_file():
        return {}
    c = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    try:
        def r(sql):
            return sorted(json.dumps(x, default=str) for x in c.execute(sql))
        return {
            "kunder": r("SELECT name, company, cvr_number, default_hourly_rate, is_archived FROM clients"),
            "projekter": r("SELECT p.name, c.name, p.hourly_rate, p.budget_hours, p.status FROM projects p LEFT JOIN clients c ON c.id = p.client_id"),
            "poster": r("SELECT e.description, e.hours, e.date, e.start_time, e.end_time, e.is_billable, e.is_billed, p.name, c.name"
                        " FROM time_entries e LEFT JOIN projects p ON p.id = e.project_id LEFT JOIN clients c ON c.id = e.client_id"),
            "klippekort": r("SELECT k.name, c.name, k.total_hours, k.used_hours, k.hourly_rate FROM prepaid_packages k JOIN clients c ON c.id = k.client_id"),
            "regler": r("SELECT kind, pattern FROM matching_rules"),
        }
    finally:
        c.close()


def aendringer(foer, efter):
    """Læsbar liste over forskelle mellem to opslag af formen {navn: [rækker]}."""
    ud = []
    for n in sorted(set(foer) | set(efter)):
        a, b = list(foer.get(n, [])), list(efter.get(n, []))
        for x in list(a):
            if x in b:
                a.remove(x)
                b.remove(x)
        ud += [f"{n}: mangler {x}" for x in a] + [f"{n}: ny {x}" for x in b]
    return ud


def tabte(foer, efter, sti=""):
    """Indstillinger, der er væk eller ændret. Nye felter er i orden."""
    if isinstance(foer, dict) and isinstance(efter, dict):
        return [f for k, v in foer.items() for f in ([f"{sti}{k} er væk"] if k not in efter else tabte(v, efter[k], f"{sti}{k}."))]
    return [] if foer == efter else [f"{sti.rstrip('.')}: {foer!r} blev til {efter!r}"]


def laes_json(sti):
    return json.loads(sti.read_text(encoding="utf-8"))


def aftryk(mappe):
    return {str(f.relative_to(mappe)): hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(mappe.rglob("*")) if f.is_file()}


def start_timer(db):
    """En timer, der har kørt i to timer, på et projekt, der findes."""
    c = sqlite3.connect(db)
    pid, kid = c.execute("SELECT id, client_id FROM projects WHERE name = 'Webshop'").fetchone()
    start = (datetime.now(timezone.utc) - timedelta(hours=2)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    timer = {"isRunning": True, "startTime": start, "projectId": pid, "clientId": kid,
             "description": "Kører under opdateringen", "version": 1, "sessionId": "11111111-1111-4111-8111-111111111111"}
    c.execute("INSERT INTO timer_state (id, state) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state", [json.dumps(timer)])
    c.commit()
    c.close()


def timer_i(db):
    c = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    try:
        t = json.loads(c.execute("SELECT state FROM timer_state WHERE id = 1").fetchone()[0])
        return {k: t.get(k) for k in ("isRunning", "startTime", "projectId", "clientId", "description", "sessionId")}
    finally:
        c.close()


# ------------------------------------------------------------ maskinerne

def vent(betingelse, sekunder, tekst):
    slut = time.monotonic() + sekunder
    while not betingelse():
        kraev(time.monotonic() < slut, tekst)
        time.sleep(0.1)


class Maskine:
    """Det, der er ens på Windows og macOS."""

    def __init__(self, arbejde, roaming):
        # Prøven sletter appens data og lukker appen, så den må aldrig køre på en brugers computer.
        kraev(os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted", "prøven må kun køre på GitHubs engangsmaskiner")
        self.arbejde = arbejde
        self.roaming = roaming
        self.gammel = roaming / "dk.timetrack.desktop"
        kraev(self.tom(), "maskinen har allerede data")

    def data(self, brand):
        return self.roaming / NAVN[brand]

    def hent(self, brand, version):
        navn = self.pakke(brand, version)
        fil = self.arbejde / f"{version}-{navn}"
        if not fil.exists():
            tag = ("v" if brand == "timetrack" else "timewren-v") + version
            urllib.request.urlretrieve(f"{KILDE}/{tag}/{navn}", fil)
        kraev(hashlib.sha256(fil.read_bytes()).hexdigest() == UDGIVET[brand, version][self.SHA], f"forkert SHA-256 for {NAVN[brand]} {version}")
        return fil

    def miljoe(self, luk):
        ud = {**os.environ, "TT_NO_TRACKER": "1", "TT_MEMORY_SECRETS": "1", "TT_NO_UPDATE_CHECK": "1"}
        ud.pop("TT_EXIT_AFTER_FIRST_FRAME", None)
        return {**ud, "TT_EXIT_AFTER_FIRST_FRAME": "1"} if luk else ud

    def aabn(self, brand):
        """Åbner appen og lader den stå åben. Låsen `instance.lock` viser, at den kører som hos en bruger."""
        laas = self.data(brand) / "instance.lock"
        laas.unlink(missing_ok=True)
        with open(self.arbejde / "aaben.log", "wb") as f:
            p = subprocess.Popen(self.kommando(brand), stdout=f, stderr=f, env={**self.miljoe(luk=False), "TT_SINGLE_INSTANCE": "1"})
        try:
            vent(laas.exists, 120, "appen blev ikke åbnet")
            self.vent_paa_vindue(brand)
            time.sleep(5)
            kraev(p.poll() is None, "appen lukkede, før den blev opdateret")
        except BaseException:
            p.kill()
            raise
        return p

    def vent_paa_vindue(self, brand):
        pass

    def start(self, brand):
        """Starter appen, venter på det første billede, og lader den lukke selv."""
        app = self.app(brand)
        kraev(app.is_file(), f"{app} mangler")
        log = self.arbejde / "app.log"
        with open(log, "wb") as f:
            p = subprocess.Popen(self.kommando(brand), stdout=f, stderr=f, env=self.miljoe(luk=True))
            try:
                kode = p.wait(timeout=120)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
                kode = "tidsgrænse"
        tekst = log.read_text(encoding="utf-8", errors="replace")
        kraev(kode == 0 and "TT first_frame" in tekst, f"{app.name} startede ikke rigtigt ({kode}):\n{tekst[-3000:]}")

    def ryd(self):
        for mappe in (self.gammel, *map(self.data, NAVN)):
            shutil.rmtree(mappe, ignore_errors=True)
        kraev(self.tom(), "gamle testdata kunne ikke fjernes")

    def tom(self):
        return not self.gammel.exists() and not any(self.data(b).exists() for b in NAVN)


class Windows(Maskine):
    SHA = 0

    def __init__(self, arbejde):
        super().__init__(arbejde, Path(os.environ["APPDATA"]))
        self.lokal = Path(os.environ["LOCALAPPDATA"])

    def pakke(self, brand, version):
        return f"{NAVN[brand]}_{version}_x64-setup.exe"

    def app(self, brand):
        return self.lokal / NAVN[brand] / f"{brand}.exe"

    def gammel_app(self):
        return self.lokal / "TimeTrack" / "timetrack-desktop.exe"

    def kommando(self, brand):
        """Appen må ikke kunne kontakte serveren: det er opdigtede data."""
        app = self.app(brand)
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        f"New-NetFirewallRule -DisplayName 'TT update test' -Direction Outbound -Program '{app}' -Action Block | Out-Null"],
                       check=True, timeout=120)
        return [str(app)]

    def installer(self, brand, fil, version, opdatering=False):
        p = subprocess.run([str(fil), *(["/P", "/UPDATE"] if opdatering else ["/S"])], timeout=300)
        kraev(p.returncode == 0, f"{Path(fil).name} sluttede med {p.returncode}")
        self.registreret(brand, version)

    def registreret(self, brand, version):
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"Software\Microsoft\Windows\CurrentVersion\Uninstall\{NAVN[brand]}") as n:
            fundet = winreg.QueryValueEx(n, "DisplayVersion")[0]
        kraev(fundet == version, f"Windows har registreret {fundet}, ikke {version}")

    def koerer(self, brand):
        r = subprocess.run(["tasklist", "/FI", f"IMAGENAME eq {brand}.exe", "/NH"], capture_output=True, text=True, timeout=60)
        return f"{brand}.exe" in r.stdout.lower()

    def vent_paa_vindue(self, brand):
        """Et synligt vindue med appens navn, fra en proces med appens program."""
        import ctypes
        from ctypes import wintypes
        u, k = ctypes.windll.user32, ctypes.windll.kernel32
        k.OpenProcess.restype = wintypes.HANDLE

        def program(vindue):
            pid = wintypes.DWORD()
            u.GetWindowThreadProcessId(vindue, ctypes.byref(pid))
            h = wintypes.HANDLE(k.OpenProcess(0x1000, False, pid))
            sti, n = ctypes.create_unicode_buffer(1024), wintypes.DWORD(1024)
            ok = h and k.QueryFullProcessImageNameW(h, 0, sti, ctypes.byref(n))
            k.CloseHandle(h)
            return Path(sti.value) if ok else None

        def synligt():
            fundet = []

            @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
            def se(vindue, _):
                titel = ctypes.create_unicode_buffer(256)
                u.GetWindowTextW(vindue, titel, 256)
                if u.IsWindowVisible(vindue) and titel.value.startswith(NAVN[brand]) and program(vindue) == self.app(brand):
                    fundet.append(titel.value)
                return True

            u.EnumWindows(se, 0)
            return bool(fundet)

        vent(synligt, 120, "appens vindue blev ikke vist")

    def opdater_aaben(self, brand, ny, version):
        """Som opdateringen inde i appen: installeren startes med /P /R /UPDATE, mens appen er åben."""
        p = self.aabn(brand)
        try:
            r = subprocess.run([str(ny), "/P", "/R", "/UPDATE"], timeout=300, env=self.miljoe(luk=False))
            kraev(r.returncode == 0, f"installeren sluttede med {r.returncode}")
            vent(lambda: p.poll() is not None, 30, "den gamle app kører stadig")
        finally:
            if p.poll() is None:
                p.kill()
        self.registreret(brand, version)
        # /R: installeren åbner selv den nye app.
        self.vent_paa_vindue(brand)
        subprocess.run(["taskkill", "/F", "/IM", f"{brand}.exe"], check=True, capture_output=True, timeout=60)
        vent(lambda: not self.koerer(brand), 30, "den nye app kunne ikke lukkes")

    def afinstaller(self, brand):
        mappe = self.lokal / NAVN[brand]
        subprocess.run([str(mappe / "uninstall.exe"), "/S"], check=True, timeout=300)
        # NSIS fortsætter i en kopi af sig selv.
        vent(lambda: not self.app(brand).exists() and not (mappe / "uninstall.exe").exists(), 60, f"{NAVN[brand]} blev ikke afinstalleret")


class Mac(Maskine):
    SHA = 1
    EXE = {"timetrack": "timetrack-desktop", "timewren": "timewren"}

    def __init__(self, arbejde):
        super().__init__(arbejde, Path.home() / "Library/Application Support")
        self.programmer = arbejde / "Programmer"
        self.programmer.mkdir()

    def pakke(self, brand, version):
        return f"darwin-aarch64-{NAVN[brand]}.app.tar.gz"

    def app(self, brand):
        return self.programmer / f"{NAVN[brand]}.app/Contents/MacOS/{self.EXE[brand]}"

    def gammel_app(self):
        return self.app("timetrack")

    def kommando(self, brand):
        """Appen må ikke kunne kontakte serveren: det er opdigtede data."""
        return ["sandbox-exec", "-p", "(version 1)(allow default)(deny network-outbound (remote ip))", str(self.app(brand))]

    def installer(self, brand, fil, version, opdatering=False):
        """Som updater.rs: pakken pakkes ud ved siden af, og hele appen byttes ud."""
        app = self.programmer / f"{NAVN[brand]}.app"
        ny = self.arbejde / "ny"
        shutil.rmtree(ny, ignore_errors=True)
        ny.mkdir()
        subprocess.run(["tar", "-xzf", str(fil), "-C", str(ny)], check=True, timeout=120)
        shutil.rmtree(self.arbejde / "gammel.app", ignore_errors=True)
        if app.exists():
            app.rename(self.arbejde / "gammel.app")
        (ny / app.name).rename(app)
        fundet = plistlib.loads((app / "Contents/Info.plist").read_bytes())["CFBundleShortVersionString"]
        kraev(fundet == version, f"appen er {fundet}, ikke {version}")

    def opdater_aaben(self, brand, ny, version):
        """Som opdateringen inde i appen: filerne byttes ud, og den nye startes, før den gamle lukker."""
        p = self.aabn(brand)
        try:
            self.installer(brand, ny, version, opdatering=True)
            self.start(brand)
            kraev(p.poll() is None, "den gamle app gik ned under opdateringen")
        finally:
            p.terminate()
            p.wait(timeout=60)

    def afinstaller(self, brand):
        shutil.rmtree(self.programmer / f"{NAVN[brand]}.app")


def maskine(arbejde):
    typer = {"win32": Windows, "darwin": Mac}
    kraev(sys.platform in typer, "prøven kører kun på Windows og macOS")
    return typer[sys.platform](arbejde)


def med_data(m, foer):
    """Den udgivne TimeTrack flytter en god 0.2.22-database. Giver facit til de andre prøver."""
    gammel_database(m.gammel)
    m.installer("timetrack", m.hent("timetrack", foer), foer)
    m.start("timetrack")
    d = m.data("timetrack")
    facit = indhold(d / "local.db")
    kraev(len(facit.get("poster", [])) == 4 and len(facit["kunder"]) == 2 and len(facit["projekter"]) == 3,
          f"{foer} flyttede ikke de gode data: { {k: len(v) for k, v in facit.items()} }")
    return facit, laes_json(d / "settings.json")


def proev_opdatering(m, brand, foer, ny, version):
    facit, indstillinger = med_data(m, foer)
    d = m.data(brand)
    if brand != "timetrack":
        # Samme kode og samme filformat, så TimeWren får TimeTracks data.
        d.mkdir(parents=True)
        for fil in ("local.db", "settings.json"):
            shutil.copy(m.data("timetrack") / fil, d / fil)
        m.installer(brand, m.hent(brand, foer), foer)
    (d / "onboarded").touch()
    start_timer(d / "local.db")
    m.start(brand)
    data, valg, timer = tabeller(d / "local.db"), laes_json(d / "settings.json"), timer_i(d / "local.db")
    kraev(not tabte(indstillinger, valg), f"{foer} ændrede selv indstillingerne")
    program = hashlib.sha256(m.app(brand).read_bytes()).hexdigest()

    data.pop("timer_state")

    def uaendret(hvad):
        m.start(brand)
        efter = uden_nye_felter(tabeller(d / "local.db"))
        efter.pop("timer_state")
        fejl = aendringer(uden_nye_felter(data), efter) + tabte(valg, laes_json(d / "settings.json"))
        kraev(not fejl, f"{hvad} ændrede data:\n  " + "\n  ".join(fejl[:20]))
        nu = timer_i(d / "local.db")
        kraev(nu == timer and timer["isRunning"], f"{hvad} ændrede timeren: {timer} blev til {nu}")

    m.opdater_aaben(brand, ny, version)
    kraev(hashlib.sha256(m.app(brand).read_bytes()).hexdigest() != program, "programfilen blev ikke skiftet ud")
    uaendret("opdateringen")
    print(f"OK  {NAVN[brand]} {foer} -> {version} med åben app: {sum(map(len, data.values()))} rækker, indstillinger og kørende timer er bevaret")
    m.installer(brand, m.hent(brand, foer), foer)
    uaendret("vejen tilbage")
    print(f"OK  {NAVN[brand]} {version} -> {foer}: den gamle version kan stadig åbne dataene")
    m.installer(brand, ny, version, opdatering=True)
    return facit, indstillinger


def fik_navn(forskel):
    """Posten uden beskrivelse: den får projektets navn og beholder sin ene time."""
    ny = "poster: ny "
    if not forskel.startswith(ny):
        return False
    tekst, timer, dato = json.loads(forskel[len(ny):])[:3]
    return tekst == "Webshop" and float(timer) == 1 and dato == "2026-06-15"


def tjek_flytning(m, facit, indstillinger, aftryk_foer, ekstra, blev):
    d = m.data("timetrack")
    fejl = aendringer(facit, indhold(d / "local.db"))
    ventet = [f for f in fejl if ekstra and fik_navn(f)]
    kraev(len(ventet) == ekstra and fejl == ventet, "ikke alt kom med:\n  " + "\n  ".join(fejl[:20]))
    fundet = fakturaer(d / "local.db")
    kraev(fundet == FAKTURAER, f"fakturaerne er ikke som i 0.2.22:\n  {fundet}\n  {FAKTURAER}")
    fejl = tabte(indstillinger, laes_json(d / "settings.json"))
    kraev(not fejl, "indstillingerne kom ikke med:\n  " + "\n  ".join(fejl))
    rapport = laes_json(d / "migrering-0.2.json")
    kraev(not rapport.get("error") and rapport["notMoved"]["entries"] == blev, f"rapporten passer ikke: {rapport.get('error')}, {rapport.get('notMoved')}")
    if blev:
        kraev("Omvendt" in (d / "ikke-flyttet-fra-0.2.csv").read_text(encoding="utf-8-sig"), "posten står ikke i filen")
    kraev(aftryk(m.gammel) == aftryk_foer, "den gamle apps mappe er ændret")


def proev_fastlaast(m, foer, ny, version, facit, indstillinger):
    m.ryd()
    gammel_database(m.gammel, FORKERT.format(tekst="'Omvendt'", slut="09"))
    gammelt = aftryk(m.gammel)
    m.afinstaller("timetrack")
    m.installer("timetrack", m.hent("timetrack", foer), foer)
    m.start("timetrack")
    fastlaast = len(indhold(m.data("timetrack") / "local.db").get("poster", [])) == 0
    if tal(foer) <= (0, 2, 35):
        # Ellers beviser prøven ikke, at den kan se fejlen.
        kraev(fastlaast, f"{foer} skulle gå i stå på den forkerte post")
    m.installer("timetrack", ny, version, opdatering=True)
    m.start("timetrack")
    tjek_flytning(m, facit, indstillinger, gammelt, 0, 1)
    print(f"OK  0.2.22-data, der sad fast i {foer}: alt andet end den forkerte post er flyttet af {version}, og de gamle filer er uændrede")


def proev_direkte(m, ny, version, facit, indstillinger):
    m.ryd()
    m.afinstaller("timetrack")
    m.installer("timetrack", m.hent("timetrack", GAMMEL_APP), GAMMEL_APP)
    kraev(m.gammel_app().is_file(), "0.2.22 er ikke installeret")
    shutil.rmtree(m.gammel, ignore_errors=True)
    gammel_database(m.gammel, FORKERT.format(tekst="''", slut="11"))
    gammelt = aftryk(m.gammel)
    m.installer("timetrack", ny, version, opdatering=True)
    kraev(m.gammel_app() == m.app("timetrack") or not m.gammel_app().exists(), "den gamle programfil er der stadig")
    m.start("timetrack")
    tjek_flytning(m, facit, indstillinger, gammelt, 1, 0)
    print(f"OK  {GAMMEL_APP} -> {version}: alt er flyttet, også posten uden beskrivelse, og de gamle filer er uændrede")


def koer(brand, ny, version):
    foer = max((v for b, v in UDGIVET if b == brand and tal(v) < tal(version)), key=tal)
    kraev(ny.is_file(), f"{ny} findes ikke")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as t:
        m = maskine(Path(t))
        facit, indstillinger = proev_opdatering(m, brand, foer, ny, version)
        adresse = os.environ.get("TT_FEJLSPOR_DSN", "")
        kraev(adresse and adresse.encode() in m.app(brand).read_bytes(), "fejlrapportering mangler i den nye version")
        if brand == "timetrack":
            proev_fastlaast(m, foer, ny, version, facit, indstillinger)
            proev_direkte(m, ny, version, facit, indstillinger)


# ------------------------------------------------------------ selvtest

def selvtest():
    with tempfile.TemporaryDirectory() as t:
        mappe = Path(t) / "gammel"
        gammel_database(mappe, FORKERT.format(tekst="'Omvendt'", slut="09"))
        db = mappe / "timetrack.db"
        a, foer = tabeller(db), aftryk(mappe)
        assert len(a["time_entries"]) == 6 and aendringer(a, tabeller(db)) == []
        c = sqlite3.connect(db)
        c.execute("UPDATE time_entries SET start_time = '2026-03-02T10:00:00' WHERE id = 'e-1'")
        c.execute("DELETE FROM projects WHERE id = 'p-slut'")
        c.commit()
        c.close()
        f = aendringer(a, tabeller(db))
        assert len(f) == 3 and sum("mangler" in x for x in f) == 2, f
        assert aftryk(mappe) != foer
    assert aendringer({"x": ["1", "1"]}, {"x": ["1"]}) == ["x: mangler 1"], "dubletter tælles"
    assert tabte({"a": {"b": 1}, "c": [1]}, {"a": {"b": 1, "ny": 2}, "c": [1], "d": 3}) == []
    assert tabte({"a": {"b": 1}, "c": 2}, {"a": {"b": 2}}) == ["a.b: 1 blev til 2", "c er væk"]
    assert fik_navn('poster: ny ["Webshop", "1", "2026-06-15", null]') and fik_navn('poster: ny ["Webshop", "1.00", "2026-06-15"]')
    assert not any(map(fik_navn, ['poster: ny ["", "1", "2026-06-15"]', 'poster: ny ["Webshop", "0.01", "2026-06-15"]', 'poster: mangler ["Webshop", "1", "2026-06-15"]']))
    foer = {"invoices": ['{"id": "1"}'], "clients": ['{"id": "1"}']}
    tom = {"invoices": ['{"id": "1", "vat_amount": null, "vat_rate": null}'], "clients": ['{"id": "1"}']}
    assert uden_nye_felter(foer) == uden_nye_felter(tom)
    for andet in ({**tom, "invoices": ['{"id": "1", "vat_rate": "25"}']}, {**tom, "invoices": ['{"id": "1", "andet": null}']},
                  {**tom, "clients": ['{"id": "1", "vat_rate": null}']}):
        assert uden_nye_felter(foer) != uden_nye_felter(andet), andet
    assert tal("0.2.9") < tal("0.2.35")
    print("selvtest ok")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--selvtest", action="store_true")
    p.add_argument("--brand", choices=NAVN)
    p.add_argument("--new", type=Path)
    p.add_argument("--version")
    a = p.parse_args()
    try:
        selvtest() if a.selvtest else koer(a.brand, a.new.resolve(), a.version)
    except Fejl as e:
        print(f"::error::{str(e).splitlines()[0]}")
        print(e)
        sys.exit(1)
