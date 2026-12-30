#!/usr/bin/env python3
"""Prøver opdateringen på Windows med rigtige installere og en rigtig start af appen.

    python scripts/test-windows-update.py --brand timetrack --new TimeTrack_0.2.36_x64-setup.exe --version 0.2.36
    python scripts/test-windows-update.py --selvtest     (sammenligningerne, kan køres overalt)

Kør den kun på en engangsmaskine: den installerer, sletter appens data og spærrer appens netadgang.

1. Den udgivne version får data (TimeTrack: flyttet fra en god 0.2.22-database) og en timer, der kører.
   Efter opdateringen skal alle tabeller og indstillinger være de samme.
2. Kun TimeTrack: en 0.2.22-database med én post, der slutter før den starter. Den udgivne version
   får prøven først. Derefter skal den nye flytte alt andet og skrive posten i en fil.
3. Kun TimeTrack: den rigtige 0.2.22 opdateres direkte, og én post mangler en beskrivelse. Alt skal med.

Facit i 2 og 3 er det, den udgivne version selv flyttede fra den gode database i 1. Den gamle apps
mappe skal være uændret til sidst, byte for byte.
"""
import argparse
import hashlib
import json
import os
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
# Udgivne installere, vi opdaterer fra. Tilføj hver ny udgave med dens SHA-256.
UDGIVET = {
    ("timetrack", "0.2.22"): "73020694515fa1b330469b003a7d10c48ccce620a291c7df719fa2f3cdb0e68e",
    ("timetrack", "0.2.34"): "b38f0a12c841043bf7d72f538e18b538f3fc858bb0ad6fd43f2d18987aa621d9",
    ("timetrack", "0.2.35"): "7820e74dffaf5ee9db64a17fc5be3e1aca7395b121c2c7f30919bf43799af35d",
    ("timewren", "0.2.34"): "2b27baceef5b3c85208135a627604a4363b6a2c9ab92bda2c80fe30e3b8a6fdf",
    ("timewren", "0.2.35"): "2575160773666b701346237d550717b17df9717dd756a1487b01da45737ebf88",
}
GAMMEL_APP = "0.2.22"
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
            "fakturaer": r("SELECT i.invoice_number, c.name, i.amount, i.status FROM invoices i JOIN clients c ON c.id = i.client_id"),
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


# ------------------------------------------------------------ Windows

class Maskine:
    def __init__(self, arbejde):
        self.arbejde = arbejde
        self.roaming = Path(os.environ["APPDATA"])
        self.lokal = Path(os.environ["LOCALAPPDATA"])
        self.gammel = self.roaming / "dk.timetrack.desktop"

    def data(self, brand):
        return self.roaming / NAVN[brand]

    def app(self, brand):
        return self.lokal / NAVN[brand] / f"{brand}.exe"

    def hent(self, brand, version):
        fil = self.arbejde / f"{brand}-{version}-setup.exe"
        if not fil.exists():
            tag = ("v" if brand == "timetrack" else "timewren-v") + version
            urllib.request.urlretrieve(f"{KILDE}/{tag}/{NAVN[brand]}_{version}_x64-setup.exe", fil)
        kraev(hashlib.sha256(fil.read_bytes()).hexdigest() == UDGIVET[brand, version], f"forkert SHA-256 for {NAVN[brand]} {version}")
        return fil

    def installer(self, brand, fil, version, *arg):
        import winreg
        p = subprocess.run([str(fil), *arg], timeout=300)
        kraev(p.returncode == 0, f"{Path(fil).name} sluttede med {p.returncode}")
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"Software\Microsoft\Windows\CurrentVersion\Uninstall\{NAVN[brand]}") as n:
            fundet = winreg.QueryValueEx(n, "DisplayVersion")[0]
        kraev(fundet == version, f"Windows har registreret {fundet}, ikke {version}")

    def spaer_net(self, app):
        """Appen må ikke kunne kontakte serveren: det er opdigtede data."""
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        f"New-NetFirewallRule -DisplayName 'TT update test' -Direction Outbound -Program '{app}' -Action Block | Out-Null"],
                       check=True, timeout=120)

    def start(self, brand):
        """Starter appen, venter på det første billede, og lader den lukke selv."""
        app = self.app(brand)
        kraev(app.is_file(), f"{app} mangler")
        self.spaer_net(app)
        log = self.arbejde / "app.log"
        miljoe = {**os.environ, "TT_EXIT_AFTER_FIRST_FRAME": "1", "TT_NO_TRACKER": "1", "TT_MEMORY_SECRETS": "1"}
        with open(log, "wb") as f:
            p = subprocess.Popen([str(app)], stdout=f, stderr=f, env=miljoe)
            try:
                kode = p.wait(timeout=120)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
                kode = "tidsgrænse"
        tekst = log.read_text(encoding="utf-8", errors="replace")
        kraev(kode == 0 and "TT first_frame" in tekst, f"{app.name} startede ikke rigtigt ({kode}):\n{tekst[-3000:]}")

    def ryd(self):
        for brand in NAVN:
            shutil.rmtree(self.data(brand), ignore_errors=True)
        shutil.rmtree(self.gammel, ignore_errors=True)
        kraev(not self.gammel.exists() and not any(self.data(b).exists() for b in NAVN), "gamle testdata kunne ikke fjernes")

    def afinstaller(self, brand):
        mappe = self.lokal / NAVN[brand]
        subprocess.run([str(mappe / "uninstall.exe"), "/S"], check=True, timeout=300)
        # NSIS fortsætter i en kopi af sig selv.
        for _ in range(60):
            if not self.app(brand).exists() and not (mappe / "uninstall.exe").exists():
                return
            time.sleep(1)
        raise Fejl(f"{NAVN[brand]} blev ikke afinstalleret")


def med_data(m, foer):
    """Den udgivne TimeTrack flytter en god 0.2.22-database. Giver facit til de andre prøver."""
    gammel_database(m.gammel)
    m.installer("timetrack", m.hent("timetrack", foer), foer, "/S")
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
        m.installer(brand, m.hent(brand, foer), foer, "/S")
    (d / "onboarded").touch()
    start_timer(d / "local.db")
    m.start(brand)
    data, valg, timer = tabeller(d / "local.db"), laes_json(d / "settings.json"), timer_i(d / "local.db")
    kraev(not tabte(indstillinger, valg), f"{foer} ændrede selv indstillingerne")
    program = hashlib.sha256(m.app(brand).read_bytes()).hexdigest()

    m.installer(brand, ny, version, "/P", "/UPDATE")
    kraev(hashlib.sha256(m.app(brand).read_bytes()).hexdigest() != program, "programfilen blev ikke skiftet ud")
    m.start(brand)
    data.pop("timer_state")
    efter = tabeller(d / "local.db")
    efter.pop("timer_state")
    fejl = aendringer(data, efter) + tabte(valg, laes_json(d / "settings.json"))
    kraev(not fejl, "opdateringen ændrede data:\n  " + "\n  ".join(fejl[:20]))
    kraev(timer_i(d / "local.db") == timer and timer["isRunning"], f"timeren er ændret: {timer} blev til {timer_i(d / 'local.db')}")
    print(f"OK  {NAVN[brand]} {foer} -> {version}: {sum(map(len, data.values()))} rækker, indstillinger og kørende timer er bevaret")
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
    m.installer("timetrack", m.hent("timetrack", foer), foer, "/S")
    m.start("timetrack")
    fastlaast = len(indhold(m.data("timetrack") / "local.db").get("poster", [])) == 0
    if tal(foer) <= (0, 2, 35):
        # Ellers beviser prøven ikke, at den kan se fejlen.
        kraev(fastlaast, f"{foer} skulle gå i stå på den forkerte post")
    m.installer("timetrack", ny, version, "/P", "/UPDATE")
    m.start("timetrack")
    tjek_flytning(m, facit, indstillinger, gammelt, 0, 1)
    print(f"OK  0.2.22-data, der sad fast i {foer}: alt andet end den forkerte post er flyttet af {version}, og de gamle filer er uændrede")


def proev_direkte(m, ny, version, facit, indstillinger):
    m.ryd()
    m.afinstaller("timetrack")
    m.installer("timetrack", m.hent("timetrack", GAMMEL_APP), GAMMEL_APP, "/S")
    gammel_exe = m.lokal / "TimeTrack" / "timetrack-desktop.exe"
    kraev(gammel_exe.is_file(), "0.2.22 er ikke installeret")
    shutil.rmtree(m.gammel, ignore_errors=True)
    gammel_database(m.gammel, FORKERT.format(tekst="''", slut="11"))
    gammelt = aftryk(m.gammel)
    m.installer("timetrack", ny, version, "/P", "/UPDATE")
    kraev(not gammel_exe.exists(), "den gamle programfil er der stadig")
    m.start("timetrack")
    tjek_flytning(m, facit, indstillinger, gammelt, 1, 0)
    print(f"OK  {GAMMEL_APP} -> {version}: alt er flyttet, også posten uden beskrivelse, og de gamle filer er uændrede")


def koer(brand, ny, version):
    kraev(sys.platform == "win32" and os.environ.get("GITHUB_ACTIONS") == "true", "kør kun prøven på en engangsmaskine hos GitHub")
    foer = max((v for b, v in UDGIVET if b == brand and tal(v) < tal(version)), key=tal)
    kraev(ny.is_file(), f"{ny} findes ikke")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as t:
        m = Maskine(Path(t))
        kraev(not m.gammel.exists() and not any(m.data(b).exists() for b in NAVN), "maskinen har allerede data")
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
