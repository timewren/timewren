use std::path::Path;

use chrono::TimeZone;
use rust_decimal::Decimal;
use tt_data::{InvoiceStatus, Repository};

use super::*;

const SCHEMA: &str = include_str!("schema-0.2.sql");
const FIXTURE: &str = include_str!("fixture-0.2.sql");

fn device() -> tt_data::DeviceInfo {
    tt_data::DeviceInfo {
        device_id: "test".into(),
        device_name: "test".into(),
        os: "macos".into(),
        app_version: "0.2.23".into(),
    }
}

/// En gammel `dk.timetrack.desktop`-mappe som 0.2.22 efterlader den.
fn old_dir(extra_sql: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let c = Connection::open(dir.path().join("timetrack.db")).unwrap();
    c.pragma_update(None, "journal_mode", "WAL").unwrap();
    c.execute_batch(SCHEMA).unwrap();
    c.execute_batch(FIXTURE).unwrap();
    c.execute_batch(extra_sql).unwrap();
    // Lad WAL-filen ligge, som når den gamle app ikke er lukket pænt.
    std::mem::forget(c);
    std::fs::write(
        dir.path().join("license.json"),
        r#"{"license_key":"TT-TEST-0000","tier":"lifetime"}"#,
    )
    .unwrap();
    dir
}

/// Filnavne og indhold, så vi kan bevise, at den gamle mappe er urørt.
fn snapshot(dir: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .flatten()
        .map(|e| {
            (
                e.file_name().to_string_lossy().into_owned(),
                std::fs::read(e.path()).unwrap(),
            )
        })
        .collect();
    out.sort();
    out
}

fn open_new(dir: &Path) -> LocalRepo {
    LocalRepo::open(dir.join("local.db"), device()).unwrap()
}

#[test]
fn lokal_0_2_mappe_flyttes_ind() {
    let old = old_dir("");
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());

    assert!(r.found && r.error.is_none(), "{r:?}");
    assert!(!r.was_logged_in);
    assert!(r.had_license);
    assert_eq!(
        (r.customers, r.projects, r.punch_cards, r.entries, r.invoices, r.rules),
        (2, 3, 2, 4, 2, 4),
        "kort uden kunde, kørende timer, regex- og slukkede regler springes over"
    );
    assert!(r.skipped.iter().any(|s| s.contains("En timer kørte")), "{:?}", r.skipped);
    assert!(r.skipped.iter().any(|s| s.contains("Kort uden kunde")));
    assert!(r.skipped.iter().any(|s| s.contains("regex")));

    let repo = open_new(new.path());
    let clients = block_on(repo.list_clients(true)).unwrap();
    let bager = clients.iter().find(|c| c.name == "Bageriet").unwrap();
    assert_eq!(bager.cvr_number.as_deref(), Some("12345678"));
    assert_eq!(bager.default_hourly_rate, Some(Decimal::from(750)));
    assert!(clients.iter().find(|c| c.name == "Gammel kunde").unwrap().archived());

    let entries = block_on(repo.list_entries(EntryFilter::default())).unwrap();
    assert_eq!(entries.len(), 4);
    let kurv = entries.iter().find(|e| e.description.as_deref() == Some("Kurv")).unwrap();
    assert_eq!(kurv.hours, Decimal::new(15, 1));
    assert_eq!(kurv.client_id.as_deref(), Some(bager.id.as_str()), "kunde udledt af projektet");
    assert!(kurv.prepaid_package_id.is_some(), "posten trækkes fra klippekortet");
    let bog = entries.iter().find(|e| e.description.as_deref() == Some("Bogføring")).unwrap();
    assert_eq!(bog.is_billable, Some(false));
    assert_eq!(bog.hours, Decimal::new(5, 1));

    let cards = block_on(repo.list_klippekort(None, true)).unwrap();
    assert_eq!(cards.len(), 2, "kortet på projektet får projektets kunde");
    let ti = cards.iter().find(|k| k.name == "10 timer").unwrap();
    assert_eq!(ti.used_hours, Decimal::new(15, 1));
    assert_eq!(
        cards.iter().find(|k| k.name == "Kort på projektet").unwrap().client_id,
        bager.id
    );

    let invoices = block_on(repo.list_invoices()).unwrap();
    assert_eq!(invoices.len(), 2);
    let marts = invoices.iter().find(|i| i.invoice_number == "F-7").expect("nummeret fra 0.2 bevares");
    assert_eq!(marts.status, InvoiceStatus::Sent);
    assert_eq!(
        marts.issue_date.unwrap().with_timezone(&Local).format("%Y-%m-%d").to_string(),
        "2026-03-31",
        "udstedelsesdatoen fra 0.2"
    );
    let billy = invoices.iter().find(|i| i.invoice_number == "F-8").expect("exported bevares");
    assert_eq!(billy.status, InvoiceStatus::Sent, "sendt til Billy = sendt, ikke kladde");
    assert!(
        block_on(repo.uninvoiced_summary()).unwrap().iter().all(|u| u.client_id != billy.client_id),
        "posterne på en eksporteret faktura kan ikke faktureres igen"
    );

    let rules = block_on(repo.matching_rules()).unwrap();
    assert!(rules.iter().any(|r| r.kind == RuleKind::App && r.pattern == "Figma"));
    assert!(rules.iter().any(|r| r.kind == RuleKind::TitleTemplate && r.pattern == "*bageriet*"));
    assert!(rules.iter().any(|r| r.pattern == "facebook.com" && r.not_work));

    let s: Settings =
        serde_json::from_str(&std::fs::read_to_string(new.path().join("settings.json")).unwrap())
            .unwrap();
    assert_eq!(s.tracking.idle_minutes, 9);
    assert!(!s.tracking.enabled);
    assert!(s.tracking.excluded_apps.iter().any(|a| a == "Signal"));
    assert_eq!(
        s.tracking.excluded_apps.iter().filter(|a| a.eq_ignore_ascii_case("1password")).count(),
        1,
        "ingen dubletter af standardlisten"
    );
    assert_eq!(s.appearance, Appearance::Dark);
    assert_eq!(s.language, Language::En);
    assert_eq!(s.ai.mode, AiMode::LocalServer);
    assert_eq!(s.ai.local_server.as_deref(), Some("http://localhost:11500"));
    // kalender: 0.2's iCal-adresse flytter med
    assert_eq!(
        s.calendar.ics_url.as_deref(),
        Some("webcal://p01-caldav.icloud.com/published/2/test.ics")
    );

    let notice = r.notice().unwrap();
    assert!(notice.contains("2 kunder"), "{notice}");
    assert!(notice.contains("licens"), "{notice}");
}

#[test]
fn fakturaopsaetningen_og_titlerne_fra_0_2_foelger_med() {
    let old = old_dir(
        "INSERT INTO settings (key, value) VALUES
           ('user_name', 'Mads Test'), ('user_cvr', '39 41 38 92'),
           ('user_address', 'Testvej 1, 8000 Aarhus C'), ('bank_reg', '1234'),
           ('bank_konto', '12345678'), ('mobilepay_nr', 'ikke et nummer'),
           ('payment_terms_days', '8'), ('invoice_number_prefix', 'F-'),
           ('invoice_next_number', '9');",
    );
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none() && r.invoice_profile, "{r:?}");
    assert!(r.skipped.iter().any(|s| s.contains("MobilePay")), "{:?}", r.skipped);
    let repo = open_new(new.path());
    let p = repo.invoice_profile().unwrap();
    assert_eq!(p.company_name, "Mads Test");
    assert_eq!(p.cvr, "39 41 38 92");
    assert_eq!((p.bank_reg.as_str(), p.bank_account.as_str()), ("1234", "12345678"));
    assert_eq!(p.mobilepay, "", "ugyldigt felt springes over");
    assert_eq!(p.payment_terms_days, 8);
    // Tælleren står, hvor 0.2 slap: de importerede udstedelser tæller den ikke op.
    assert_eq!((p.number_prefix.as_str(), p.next_number), ("F-", 9));
    let invoices = block_on(repo.list_invoices()).unwrap();
    let marts = invoices.iter().find(|i| i.invoice_number == "F-7").unwrap();
    assert_eq!(marts.title.as_deref(), Some("Marts"), "titlen fra 0.2");
}

#[test]
fn uden_fakturaopsaetning_og_fakturaer_ingen_profil() {
    let mut skipped = vec![];
    let kv: HashMap<String, String> = [("user_name".to_string(), "Mads".to_string())].into();
    assert!(invoice_profile_from_0_2(&kv, false, &mut skipped).is_none());
    // Med fakturaer fortsætter nummereringen som i 0.2 ({præfiks}{nummer}).
    let p = invoice_profile_from_0_2(&kv, true, &mut skipped).unwrap();
    assert_eq!((p.number_prefix.as_str(), p.next_number), ("", 1));
}

#[test]
fn den_gamle_mappe_roeres_ikke() {
    let old = old_dir("");
    let before = snapshot(old.path());
    assert!(before.iter().any(|(n, _)| n == "timetrack.db-wal"));
    let new = tempfile::tempdir().unwrap();
    run_once(old.path(), new.path(), device());
    assert_eq!(snapshot(old.path()), before);
}

#[test]
fn importen_koerer_kun_en_gang() {
    let old = old_dir("");
    let new = tempfile::tempdir().unwrap();
    let first = run_once(old.path(), new.path(), device());
    assert!(first.error.is_none(), "{first:?}");
    let second = run_once(old.path(), new.path(), device());
    assert_eq!(first, second, "markøren giver samme rapport tilbage");
    assert_eq!(block_on(open_new(new.path()).list_clients(true)).unwrap().len(), 2);

    // Selv uden markør bliver data ikke dobbelt.
    std::fs::remove_file(new.path().join(MARKER)).unwrap();
    let third = run_once(old.path(), new.path(), device());
    assert_eq!(third.customers, 0);
    assert!(third.skipped.iter().any(|s| s.contains("allerede")));
    assert_eq!(block_on(open_new(new.path()).list_clients(true)).unwrap().len(), 2);
}

#[test]
fn logget_ind_betyder_nyt_login_og_ingen_dubletter() {
    let old = old_dir("INSERT INTO settings (key, value) VALUES ('sync_email', 'test@example.invalid');");
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert!(r.was_logged_in && r.settings);
    assert_eq!(r.customers + r.entries, 0, "data ligger allerede på kontoen");
    assert!(block_on(open_new(new.path()).list_clients(true)).unwrap().is_empty());
    let notice = r.notice().unwrap();
    assert!(notice.contains("logge ind igen"), "{notice}");
    // Poster uden remote_id nåede aldrig kontoen: de gemmes som CSV.
    assert_eq!(r.unsynced_entries, 4);
    let csv = std::fs::read_to_string(new.path().join(UNSYNCED_CSV)).unwrap();
    assert!(
        csv.contains(r#"2026-03-02;09:00;11:00;2,00;"Bageriet";"Webshop";"Produktsider""#),
        "{csv}"
    );
    assert!(!csv.contains("Kører stadig"));
    assert!(notice.contains("4 registreringer"), "{notice}");
    assert_eq!((r.local_only_invoices, r.local_only_rules), (2, 5));
    assert!(notice.contains("Fakturaer (2) og regler (5)"), "{notice}");
}

#[test]
fn synkroniserede_poster_kommer_ikke_i_csv() {
    let old = old_dir(
        "INSERT INTO settings (key, value) VALUES ('sync_email', 'test@example.invalid');
         UPDATE time_entries SET remote_id = 'r-' || id, synced_at = '2026-03-06 10:00:00';",
    );
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert_eq!(r.unsynced_entries, 0);
    assert!(!new.path().join(UNSYNCED_CSV).exists());
}

#[test]
fn logget_ud_tidligere_er_ikke_logget_ind() {
    // remote_id fra en tidligere konto, men ingen aktiv synk (sync_email ryddet).
    let old = old_dir("UPDATE clients SET remote_id = 'r-' || id;");
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(!r.was_logged_in);
    assert_eq!(r.customers, 2, "de lokale data flyttes");
}

#[test]
fn fejl_efterlader_intet_og_proeves_igen() {
    let old = tempfile::tempdir().unwrap();
    std::fs::write(old.path().join("timetrack.db"), b"ikke en database").unwrap();
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_some());
    assert!(!new.path().join(MARKER).exists(), "prøves igen ved næste start");
    assert!(!new.path().join("local.db").exists());
    assert!(!new.path().join("local.db.migrering").exists());
}

#[test]
fn eksisterende_indstillinger_overskrives_ikke() {
    let old = old_dir("");
    let new = tempfile::tempdir().unwrap();
    std::fs::write(new.path().join("settings.json"), "{\"mine\":true}").unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(!r.settings);
    assert_eq!(
        std::fs::read_to_string(new.path().join("settings.json")).unwrap(),
        "{\"mine\":true}"
    );
}

#[test]
fn ingen_gammel_app() {
    let old = tempfile::tempdir().unwrap();
    let new = tempfile::tempdir().unwrap();
    let r = run_once(&old.path().join("findes-ikke"), new.path(), device());
    assert!(!r.found);
    assert_eq!(r.notice(), None);
    assert!(new.path().join(MARKER).exists(), "tjekkes ikke igen ved næste start");
}

#[test]
fn tidsformer_fra_0_2() {
    let utc = old_instant("2026-03-03T08:00:00.000+00:00").unwrap();
    assert_eq!(utc.to_rfc3339(), "2026-03-03T08:00:00+00:00");
    let local = old_instant("2026-03-02T09:00:00").unwrap();
    assert_eq!(local.with_timezone(&Local).format("%H:%M").to_string(), "09:00");
    assert!(old_instant("i går").is_none());
    // Forårets sommertidshul (02:30 findes ikke 29/3-2026 i Danmark, når
    // maskinen kører dansk tid): posten tabes ikke.
    assert!(old_instant("2026-03-29T02:30:00").is_some());
}

/// Natten til 25/10-2026 har den gamle app kun gemt klokkeslættet. chrono
/// giver den dobbelte time i forkert rækkefølge og regner 03.00 med til den
/// (fejler kun i dansk tid).
#[test]
fn tidsformer_fra_0_2_i_vintertidsnatten() {
    for text in ["2026-10-24T23:30:00Z", "2026-10-25T00:00:00Z", "2026-10-25T00:30:00Z", "2026-10-25T02:00:00Z"] {
        let at: DateTime<Utc> = text.parse().unwrap();
        assert_eq!(old_instant(&vaegtid(at)), Some(at), "{text}");
    }
}

/// Et øjeblik, som 0.2.22 gemte det: lokal tid uden offset.
fn vaegtid(at: DateTime<Utc>) -> String {
    at.with_timezone(&Local).format("%Y-%m-%dT%H:%M:%S").to_string()
}

fn poster(dir: &Path) -> Vec<tt_data::TimeEntry> {
    let mut list = block_on(open_new(dir).list_entries(EntryFilter::default())).unwrap();
    list.sort_by_key(|e| (e.start_time, e.id.clone()));
    list
}

/// Poster i den dobbelte time beholder deres plads: varigheden viser, hvilken
/// af de to timer klokkeslættet hører til.
#[test]
fn poster_fra_0_2_i_den_dobbelte_time_passer_med_varigheden() {
    let z = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
    let nat = [
        // 02.45 sommertid til 02.15 vintertid: slutningen ser ud til at ligge før starten.
        (z("2026-10-25T00:45:00Z"), z("2026-10-25T01:15:00Z")),
        // 02.30 vintertid til 03.30.
        (z("2026-10-25T01:30:00Z"), z("2026-10-25T02:30:00Z")),
        // 03.00 til 04.00, efter den dobbelte time.
        (z("2026-10-25T02:00:00Z"), z("2026-10-25T03:00:00Z")),
    ];
    let sql: String = nat
        .iter()
        .enumerate()
        .map(|(i, (a, b))| {
            format!(
                "INSERT INTO time_entries (id, project_id, description, start_time, end_time, duration, is_billable, is_running, source)
                 VALUES ('nat-{i}', 'p-shop', 'Nat', '{}', '{}', {}, 1, 0, 'timer');",
                vaegtid(*a),
                vaegtid(*b),
                (*b - *a).num_seconds()
            )
        })
        .collect();
    let old = old_dir(&sql);
    let new = tempfile::tempdir().unwrap();
    assert!(run_once(old.path(), new.path(), device()).error.is_none());

    let got: Vec<_> = poster(new.path())
        .into_iter()
        .filter(|e| e.description.as_deref() == Some("Nat"))
        .map(|e| (e.start_time.unwrap(), e.end_time.unwrap()))
        .collect();
    let mut want = nat.to_vec();
    want.sort();
    assert_eq!(got, want);
}

/// Mangler varigheden, eller passer den ikke helt, vælges stadig en slutning
/// efter starten. Et entydigt klokkeslæt flyttes aldrig af varigheden.
#[test]
fn gammelt_tidsrum_uden_eller_med_skaev_varighed() {
    let z = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
    for (from, to, secs) in [
        ("2026-10-25T00:45:00Z", "2026-10-25T01:15:00Z", None),
        ("2026-10-24T23:30:00Z", "2026-10-25T00:30:00Z", None),
        ("2026-10-25T01:30:00Z", "2026-10-25T02:30:00Z", Some(3000)),
        ("2026-06-10T08:00:00Z", "2026-06-10T09:00:00Z", Some(7200)),
    ] {
        let (from, to) = (z(from), z(to));
        assert_eq!(old_range(&vaegtid(from), Some(&vaegtid(to)), secs), Some((from, Some(to))), "{from}");
    }
    let start = z("2026-06-10T08:00:00Z");
    assert_eq!(old_range(&vaegtid(start), None, Some(1800)), Some((start, None)));
}

/// #23: den gamle tabel blander UTC (timeren) og lokal tid (formularen). Efter
/// overgangen dækker to poster for samme møde præcis samme tidsrum i begge
/// former, og næste start opretter eller flytter intet. Begge poster bliver.
#[test]
fn blandede_tidsformer_bliver_samme_tid_og_flyttes_ikke_igen() {
    use crate::backend::repo::{Options, RepoBackend};
    use crate::backend::{Backend, services::NoDetection};

    let dag = NaiveDate::from_ymd_opt(2026, 6, 10).unwrap();
    let kl = |d: NaiveDate, h: u32, m: u32| {
        Local.from_local_datetime(&d.and_hms_opt(h, m, 0).unwrap()).unwrap().with_timezone(&Utc)
    };
    let naeste = dag.succ_opt().unwrap();
    // Et møde i begge former og en post over midnat, der er gemt i UTC.
    let (a, b) = (kl(dag, 10, 0), kl(dag, 11, 0));
    let (c, d) = (kl(dag, 23, 30), kl(naeste, 0, 30));
    let old = old_dir(&format!(
        "INSERT INTO time_entries (id, project_id, description, start_time, end_time, duration, is_billable, is_running, source) VALUES
           ('m-utc', 'p-shop', 'Blandet', '{}', '{}', 3600, 1, 0, 'timer'),
           ('m-lokal', 'p-shop', 'Blandet', '{}', '{}', 3600, 1, 0, 'manual'),
           ('m-nat', 'p-shop', 'Blandet', '{}', '{}', 3600, 1, 0, 'timer');",
        a.to_rfc3339(), b.to_rfc3339(), vaegtid(a), vaegtid(b), c.to_rfc3339(), d.to_rfc3339(),
    ));
    let new = tempfile::tempdir().unwrap();
    assert!(run_once(old.path(), new.path(), device()).error.is_none());

    let foerst = poster(new.path());
    let blandet: Vec<_> = foerst
        .iter()
        .filter(|e| e.description.as_deref() == Some("Blandet"))
        .map(|e| (e.date, e.start_time.unwrap(), e.end_time.unwrap()))
        .collect();
    assert_eq!(blandet, [(dag, a, b), (dag, a, b), (dag, c, d)]);

    // Den nye app åbnes to gange på de samme data.
    for _ in 0..2 {
        run_once(old.path(), new.path(), device());
        let app = RepoBackend::open_with(Options::for_tests(new.path().to_path_buf(), std::sync::Arc::new(NoDetection)))
            .unwrap();
        let mut spans = app.tracked_spans(dag).unwrap();
        spans.sort();
        let midnat = kl(naeste, 0, 0).timestamp();
        let moede = (a.timestamp(), b.timestamp());
        assert_eq!(spans, [moede, moede, (c.timestamp(), midnat)]);
        assert_eq!(app.tracked_spans(naeste).unwrap(), [(midnat, d.timestamp())]);
    }
    let igen = poster(new.path());
    let noegle = |l: &[tt_data::TimeEntry]| -> Vec<_> {
        l.iter().map(|e| (e.id.clone(), e.date, e.start_time, e.end_time, e.hours)).collect()
    };
    assert_eq!(noegle(&igen), noegle(&foerst));
}

#[test]
fn regler_oversaettes() {
    assert_eq!(rule_from_condition("app_name", "equals", "Figma"), Some((RuleKind::App, "Figma".into())));
    assert_eq!(
        rule_from_condition("url", "starts_with", "https://github.com/x"),
        Some((RuleKind::UrlPattern, "https://github.com/x*".into()))
    );
    assert_eq!(rule_from_condition("url", "regex", "x+"), None);
    assert_eq!(rule_from_condition("ukendt", "equals", "x"), None);
}

#[test]
fn den_gamle_apps_genveje_foelger_med_paa_mac() {
    use crate::genveje::Os;
    use crate::hotkeys::{HotkeyCmd, from_settings};
    let mut s = Settings::defaults();
    keep_old_shortcuts(&mut s, Os::Mac);
    let keys = |a: &str| s.shortcuts.iter().find(|x| x.action == a).unwrap().keys.clone();
    assert_eq!(keys("timer.toggle"), "cmd-shift-t");
    assert_eq!(keys("tracking.toggle"), "cmd-shift-space");
    let (b, notes) = from_settings(&s.shortcuts, Os::Mac);
    assert!(notes.is_empty(), "{notes:?}");
    assert_eq!(b.iter().find(|b| b.cmd == HotkeyCmd::ToggleTimer).unwrap().display, "⌘⇧T");
    // Windows: standarderne er allerede de gamle, intet ændres.
    let mut w = Settings::defaults();
    let before = w.shortcuts.clone();
    keep_old_shortcuts(&mut w, Os::Windows);
    assert_eq!(w.shortcuts, before);
}

#[test]
fn beskeden_om_overgangen_foelger_sproget() {
    let r = MigrationReport {
        found: true,
        customers: 2,
        had_license: true,
        ..Default::default()
    };
    crate::i18n::set(Language::En);
    let en = r.notice().unwrap();
    crate::i18n::set(Language::Da);
    assert!(en.contains("We moved 2 customers"), "{en}");
    assert!(en.contains("license key"), "{en}");
    let da = r.notice().unwrap();
    assert!(da.contains("Vi har flyttet 2 kunder"), "{da}");
    // Updaterens fejl følger også sproget.
    crate::i18n::set(Language::En);
    let e = crate::updater::UpdateError::Network("404".into()).to_string();
    crate::i18n::set(Language::Da);
    assert_eq!(e, "Could not download the update: 404");
}

#[test]
fn en_koerende_timer_naevnes_i_beskeden_med_starttidspunktet() {
    // Lokal: tiden flyttes ikke, så brugeren skal se, hvad der skal registreres igen.
    let old = old_dir("");
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    let notice = r.notice().unwrap();
    assert!(notice.contains("En timer kørte") && notice.contains("5. marts 2026 10:00"), "{notice}");
    // Logget ind: den kørende timer er heller ikke i CSV'en eller på kontoen.
    let old = old_dir("INSERT INTO settings (key, value) VALUES ('sync_email', 'test@example.invalid');");
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    let notice = r.notice().unwrap();
    assert!(notice.contains("En timer kørte") && notice.contains("5. marts 2026 10:00"), "{notice}");
    // Uden kørende timer: ingen besked om den.
    let old = old_dir("DELETE FROM time_entries WHERE is_running = 1;");
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(!r.notice().unwrap_or_default().contains("En timer kørte"));
}

#[test]
fn livstidslicensen_fra_0_2_foelger_med() {
    let old = old_dir("");
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.had_license && r.license_moved, "{r:?}");
    let file = crate::backend::repo::files::load_license(new.path()).unwrap();
    assert_eq!(file.lifetime.as_ref().map(|l| l.key.as_str()), Some("TT-TEST-0000"));
    assert!(file.as_local().lifetime, "ikke låst efter opgraderingen");
    let notice = r.notice().unwrap();
    assert!(!notice.contains("licensnøglen") && notice.contains("livstidslicens"), "{notice}");
    // Også når den gamle app var logget ind.
    let old = old_dir("INSERT INTO settings (key, value) VALUES ('sync_email', 'test@example.invalid');");
    let new = tempfile::tempdir().unwrap();
    assert!(run_once(old.path(), new.path(), device()).license_moved);
}

#[test]
fn et_abonnement_fra_0_2_flyttes_ikke_som_livstid() {
    let old = old_dir("");
    std::fs::write(
        old.path().join("license.json"),
        r#"{"license_key":"TT-SOLO-0000","tier":"solo","valid_until":"2027-01-01T00:00:00Z","devices_allowed":2,"issued_at":"x","verified_at":"y"}"#,
    )
    .unwrap();
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.had_license && !r.license_moved);
    assert!(crate::backend::repo::files::load_license(new.path()).unwrap().lifetime.is_none());
    assert!(r.notice().unwrap().contains("licensnøglen"));
}

// ---- fund #18: en fejlet migrering må ikke efterlade en halv local.db

/// Gør den gamle database ubrugelig midt i importen (efter kunder og projekter,
/// før fakturaerne), og gendan den bagefter.
const BRYD: &str = "ALTER TABLE invoice_drafts RENAME TO invoice_drafts_x;";
const REPARER: &str = "ALTER TABLE invoice_drafts_x RENAME TO invoice_drafts;";

fn kunder(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = block_on(open_new(dir).list_clients(true))
        .unwrap()
        .into_iter()
        .map(|c| c.name)
        .collect();
    v.sort();
    v
}

fn ny_kunde(dir: &Path, name: &str) {
    block_on(open_new(dir).create_client(NewClient {
        name: name.into(),
        ..Default::default()
    }))
    .unwrap();
}

/// Som opstarten: `RepoBackend::open` opretter en tom `local.db`.
fn start_uden_import(dir: &Path) {
    drop(open_new(dir));
}

fn reparer_gammel(old: &Path) {
    Connection::open(old.join("timetrack.db"))
        .unwrap()
        .execute_batch(REPARER)
        .unwrap();
}

#[test]
fn fejl_midt_i_importen_efterlader_ingen_halv_db() {
    let old = old_dir(BRYD);
    let new = tempfile::tempdir().unwrap();
    start_uden_import(new.path());
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_some(), "{r:?}");
    assert!(kunder(new.path()).is_empty(), "ingen halvt importerede kunder");
    assert!(!new.path().join("local.db.migrering").exists());
    assert!(!new.path().join(MARKER).exists());
}

#[test]
fn naeste_start_proever_igen_og_lykkes() {
    let old = old_dir(BRYD);
    let new = tempfile::tempdir().unwrap();
    start_uden_import(new.path());
    assert!(run_once(old.path(), new.path(), device()).error.is_some());

    reparer_gammel(old.path());
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert_eq!((r.customers, r.invoices), (2, 2));
    assert_eq!(kunder(new.path()), ["Bageriet", "Gammel kunde"]);
    assert!(new.path().join(MARKER).exists());
}

#[test]
fn brugerens_data_efter_en_fejlet_migrering_bevares() {
    let old = old_dir(BRYD);
    let new = tempfile::tempdir().unwrap();
    start_uden_import(new.path());
    assert!(run_once(old.path(), new.path(), device()).error.is_some());

    // Brugeren når at oprette en kunde i den tomme database.
    ny_kunde(new.path(), "Min egen kunde");

    reparer_gammel(old.path());
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert_eq!(r.customers, 2, "importen springes ikke over");
    assert_eq!(
        kunder(new.path()),
        ["Bageriet", "Gammel kunde", "Min egen kunde"],
        "gamle og nye data er der begge"
    );
}

#[test]
fn en_fejl_roerer_ikke_brugerens_database() {
    let old = old_dir(BRYD);
    let new = tempfile::tempdir().unwrap();
    start_uden_import(new.path());
    assert!(run_once(old.path(), new.path(), device()).error.is_some());
    ny_kunde(new.path(), "Min egen kunde");
    // Anden fejl: brugerens database er uændret, og der ligger intet rod.
    assert!(run_once(old.path(), new.path(), device()).error.is_some());
    assert_eq!(kunder(new.path()), ["Min egen kunde"]);
    assert!(!new.path().join("local.db.migrering").exists());
}

/// Importen lykkedes, men markøren blev ikke skrevet (fuld disk, antivirus,
/// appen dræbt lige efter flytningen), så `PENDING` ligger stadig. Næste
/// start må ikke importere en gang til (review 0.2.24, fund 1).
#[test]
fn en_lykket_import_uden_markoer_giver_ingen_dubletter() {
    let old = old_dir("");
    let new = tempfile::tempdir().unwrap();
    assert!(run_once(old.path(), new.path(), device()).error.is_none());
    std::fs::remove_file(new.path().join(MARKER)).unwrap();
    std::fs::write(new.path().join(PENDING), "").unwrap();

    let again = run_once(old.path(), new.path(), device());
    assert!(again.error.is_none(), "{again:?}");
    assert_eq!(again.customers, 0);
    assert!(again.skipped.iter().any(|s| s.contains("allerede")), "{again:?}");
    assert_eq!(kunder(new.path()), ["Bageriet", "Gammel kunde"]);
    assert!(!new.path().join(PENDING).exists());
}

// ---- én dårlig række må ikke stoppe resten

/// Rapporten som JSON, så prøverne også kan bygges mod koden før rettelsen.
fn not_moved(r: &MigrationReport) -> serde_json::Value {
    serde_json::to_value(r).unwrap()["notMoved"].clone()
}

fn post(id: &str, project: &str, client: &str, text: &str, start: &str, end: &str, secs: &str) -> String {
    format!(
        "INSERT INTO time_entries (id, project_id, client_id, description, start_time, end_time, duration, is_billable, is_running, source)
         VALUES ('{id}', {project}, {client}, {text}, '{start}', {end}, {secs}, 1, 0, 'timer');"
    )
}

/// Teksten var valgfri i 0.2, og en timer kunne stoppes efter få sekunder.
#[test]
fn poster_uden_tekst_og_korte_poster_flyttes() {
    let kl = |m: &str| format!("2026-06-10T{m}");
    let old = old_dir(
        &[
            post("t1", "'p-shop'", "'c-bager'", "NULL", &kl("08:00:00"), "'2026-06-10T09:00:00'", "3600"),
            post("t2", "NULL", "'c-bager'", "'  '", &kl("09:00:00"), "'2026-06-10T10:00:00'", "3600"),
            post("t3", "NULL", "NULL", "''", &kl("10:00:00"), "'2026-06-10T11:00:00'", "3600"),
            post("t4", "'p-shop'", "NULL", "'Kort'", &kl("11:00:00"), "'2026-06-10T11:00:20'", "20"),
        ]
        .concat(),
    );
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert_eq!(r.entries, 4 + 4);

    let got: Vec<_> = poster(new.path())
        .into_iter()
        .filter(|e| e.date == NaiveDate::from_ymd_opt(2026, 6, 10).unwrap())
        .map(|e| {
            let secs = (e.end_time.unwrap() - e.start_time.unwrap()).num_seconds();
            (vaegtid(e.start_time.unwrap()), secs, e.hours, e.description.unwrap())
        })
        .collect();
    let time = |m: &str, text: &str| (kl(m), 3600, Decimal::ONE, text.to_string());
    assert_eq!(
        got,
        [
            time("08:00:00", "Webshop"),
            time("09:00:00", "Bageriet"),
            time("10:00:00", "Tidsregistrering"),
            (kl("11:00:00"), 20, Decimal::new(1, 2), "Kort".into()),
        ]
    );
    assert_eq!(not_moved(&r)["entries"], 0);
}

/// Fire poster, den nye app ikke kan gemme, mellem de gode.
fn daarlige_poster() -> String {
    [
        // Slutning før start, med og uden varighed.
        post("d1", "'p-shop'", "'c-bager'", "'Omvendt'", "2026-06-11T10:00:00", "'2026-06-11T09:00:00'", "3600"),
        post("d2", "'p-shop'", "'c-bager'", "'Omvendt igen'", "2026-06-12T10:00:00", "'2026-06-12T09:00:00'", "0"),
        // Et tidspunkt og en varighed, der ikke kan læses.
        post("d3", "NULL", "NULL", "'Uden start'", "i går", "NULL", "600"),
        post("d4", "NULL", "NULL", "'Uden tal'", "2026-06-12T12:00:00", "NULL", "'abc'"),
        post("g1", "'p-shop'", "'c-bager'", "'God'", "2026-06-13T10:00:00", "'2026-06-13T11:00:00'", "3600"),
    ]
    .concat()
}

fn tjek_blandet(r: &MigrationReport, old: &Path, new: &Path, dobbelt: bool) {
    let left = not_moved(r);
    assert_eq!(left["entries"], 4, "{r:?}");
    assert_eq!(left["dates"], serde_json::json!(["2026-06-11", "2026-06-12", "i går"]));
    let csv = std::fs::read_to_string(left["file"].as_str().unwrap()).unwrap();
    assert!(csv.contains(r#"2026-06-11;10:00;09:00;1,00;"Bageriet";"Webshop";"Omvendt""#), "{csv}");
    assert_eq!(csv.matches("\r\n").count(), 1 + 4, "{csv}");
    let notice = r.notice().unwrap();
    assert_eq!(notice.contains("står det nu dobbelt"), dobbelt, "{notice}");
    assert!(notice.contains("4 registreringer kunne ikke flyttes (11. juni 2026, 12. juni 2026, i går)"), "{notice}");
    // De ligger stadig i 0.2.
    let c = Connection::open(old.join("timetrack.db")).unwrap();
    assert_eq!(count(&c, "SELECT COUNT(*) FROM time_entries WHERE id LIKE 'd%'"), 4);
    let texts: Vec<_> = poster(new).into_iter().filter_map(|e| e.description).collect();
    assert_eq!(texts, ["Sidste opgave", "Produktsider", "Kurv", "Bogføring", "God"]);
}

#[test]
fn daarlige_poster_stopper_ikke_de_gode() {
    let old = old_dir(&daarlige_poster());
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert_eq!((r.customers, r.projects, r.entries, r.invoices), (2, 3, 5, 2));
    tjek_blandet(&r, old.path(), new.path(), false);
    assert!(new.path().join(MARKER).exists() && !new.path().join(PENDING).exists(), "prøves ikke igen");

    // Næste start flytter intet igen.
    assert_eq!(run_once(old.path(), new.path(), device()), r);
    // Appen blev lukket, før markøren og beskeden nåede ud.
    std::fs::remove_file(new.path().join(MARKER)).unwrap();
    let again = run_once(old.path(), new.path(), device());
    assert_eq!(again.entries, 0, "{again:?}");
    tjek_blandet(&again, old.path(), new.path(), false);
}

/// Et forsøg, der stopper midtvejs, efterlader intet, og det næste giver ingen
/// dubletter, selv om brugeren har oprettet noget imens.
#[test]
fn afbrudt_flytning_med_daarlige_poster_kan_koeres_igen() {
    let old = old_dir(&(daarlige_poster() + BRYD));
    let new = tempfile::tempdir().unwrap();
    start_uden_import(new.path());
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.as_deref().unwrap().contains("invoice_drafts"), "{r:?}");
    assert!(poster(new.path()).is_empty() && kunder(new.path()).is_empty());
    let notice = r.notice().unwrap();
    assert!(!notice.contains("registreringer"), "{notice}");
    // Dræbt midt i skrivningen: en halv kopi og et ufærdigt forsøg ligger tilbage.
    std::fs::write(new.path().join("local.db.migrering"), b"halv").unwrap();
    ny_kunde(new.path(), "Min egen kunde");

    reparer_gammel(old.path());
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    tjek_blandet(&r, old.path(), new.path(), true);
    assert_eq!(kunder(new.path()), ["Bageriet", "Gammel kunde", "Min egen kunde"]);
    assert!(!new.path().join("local.db.migrering").exists());
}

/// En fejl, der altid kommer igen, prøves ikke ved hver start for evigt.
#[test]
fn forgaeves_forsoeg_stopper_til_noget_er_aendret() {
    let old = old_dir(BRYD);
    let new = tempfile::tempdir().unwrap();
    // Som 0.2.35 efterlod en fejlet overgang.
    std::fs::write(new.path().join(PENDING), "").unwrap();
    let forsoeg = || {
        let s = std::fs::read_to_string(new.path().join(PENDING)).unwrap();
        serde_json::from_str::<serde_json::Value>(&s).map_or(serde_json::Value::Null, |v| v["count"].clone())
    };
    for n in [1, 2, 3, 4, 5, 5, 5] {
        let r = run_once(old.path(), new.path(), device());
        assert!(r.error.as_deref().unwrap().contains("invoice_drafts"), "{r:?}");
        assert_eq!(forsoeg(), n);
        assert_eq!(r.notice().unwrap().contains("Vi prøver igen, når du har opdateret appen"), n == 5);
    }
    // En ny udgave af appen prøver igen.
    let ny = tt_data::DeviceInfo { app_version: "0.2.99".into(), ..device() };
    assert!(run_once(old.path(), new.path(), ny).error.is_some());
    assert_eq!(forsoeg(), 1);
    // Det samme gør en ændret gammel database.
    reparer_gammel(old.path());
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert_eq!(kunder(new.path()), ["Bageriet", "Gammel kunde"]);
}

/// Kunder, projekter, klippekort, regler og fakturaer må heller ikke stoppe
/// resten.
#[test]
fn andre_daarlige_raekker_stopper_heller_ikke() {
    let old = old_dir(
        "INSERT INTO clients (id, name, company, created_at) VALUES
           ('c-firma', ' ', 'Firmaet ApS', '2026-02-01 08:00:00'), ('c-tom', '', NULL, '2026-02-02 08:00:00');
         INSERT INTO clients (id, name, hourly_rate, created_at) VALUES ('c-tal', 'Forkert tal', 'abc', '2026-02-03 08:00:00');
         INSERT INTO projects (id, client_id, name, created_at) VALUES ('p-tom', 'c-firma', '', '2026-02-02 08:00:00');
         INSERT INTO klippekort (id, client_id, name, total_hours, status, created_at) VALUES
           ('k-k', 'c-bager', 'A', 5, 'active', '2026-02-04 09:00:00'),
           ('k-nul', 'c-bager', 'Tomt kort', 0, 'active', '2026-02-05 09:00:00');
         INSERT INTO project_matchers (project_id, client_id, kind, value) VALUES ('p-shop', NULL, 'domain', ' ');
         INSERT INTO time_entries (id, project_id, client_id, klippekort_id, description, start_time, end_time, duration, is_billable, is_running, source) VALUES
           ('x-1', NULL, 'c-bager', 'k-nul', 'På tomt kort', '2026-06-14T10:00:00', '2026-06-14T11:00:00', 3600, 1, 0, 'manual'),
           ('x-2', NULL, 'c-bager', NULL, 'Omvendt', '2026-06-15T10:00:00', '2026-06-15T09:00:00', 3600, 1, 0, 'manual');
         INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, amount, time_entry_id, sort_order) VALUES
           ('i-1', 'Omvendt', 1, 900, 900, 'x-2', 1);",
    );
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert_eq!(kunder(new.path()), ["Bageriet", "Firmaet ApS", "Gammel kunde", "Kunde uden navn"]);
    let db = open_new(new.path());
    let mut names: Vec<_> = block_on(db.list_projects(true)).unwrap().into_iter().map(|p| p.name).collect();
    names.sort();
    assert_eq!(names, ["Afsluttet", "Intern", "Projekt uden navn", "Webshop"]);
    assert_eq!((r.punch_cards, r.rules, r.invoices), (3, 4, 2));
    let texts: Vec<_> = poster(new.path()).into_iter().filter_map(|e| e.description).collect();
    assert!(texts.contains(&"På tomt kort".to_string()) && !texts.contains(&"Omvendt".to_string()), "{texts:?}");
    let notice = r.notice().unwrap();
    for part in [
        "• 1 beskadiget række i de gamle data\n",
        "• Klippekort \"Tomt kort\" (",
        "• 1 registrering på faktura \"F-7\". Selve fakturaen er flyttet",
        // Linjen til 900 er lagt til, uden at 0.2 har talt den med.
        "mærket \"Tjek beløbet\"",
        "1 registrering kunne ikke flyttes (15. juni 2026)",
    ] {
        assert!(notice.contains(part), "{part}: {notice}");
    }
}

/// Beskeden laves dels under importen, dels bagefter. Alle dele er på det
/// sprog, brugeren havde i 0.2 (testdataene har engelsk).
#[test]
fn hele_beskeden_er_paa_brugerens_sprog() {
    let old = old_dir(
        "INSERT INTO clients (id, name, created_at) VALUES ('c-tom', '', '2026-02-02 08:00:00');
         INSERT INTO klippekort (id, client_id, name, total_hours, status, created_at) VALUES
           ('k-nul', 'c-bager', 'Nul', 0, 'active', '2026-02-05 09:00:00');
         INSERT INTO invoice_drafts (id, client_id, status, invoice_number, created_at) VALUES
           ('i-fri', 'c-bager', 'sent', 'F-9', '2026-04-30 12:00:00');",
    );
    let new = tempfile::tempdir().unwrap();
    assert_eq!(language(old.path(), new.path()), Some(Language::En));
    crate::i18n::set(Language::En);
    let r = run_once(old.path(), new.path(), device());
    let notice = r.notice().unwrap();
    crate::i18n::set(Language::Da);
    assert!(kunder(new.path()).contains(&"Customer without a name".to_string()));
    assert!(notice.contains("• Punch card \"Nul\" ("), "{notice}");
    assert!(notice.contains("Your default hourly rate of 850"), "{notice}");
    for dansk in ["Klippekort", "Faktura", "flyttet", "registrering"] {
        assert!(!notice.contains(dansk), "{dansk}: {notice}");
    }
    // Næste gang står sproget i de nye indstillinger.
    let mut s = crate::backend::repo::files::load_settings(new.path()).unwrap();
    s.language = Language::De;
    crate::backend::repo::files::store_settings(new.path(), &s).unwrap();
    assert_eq!(language(old.path(), new.path()), Some(Language::De));
}

/// Forklaringen står én gang, og hver ting får sin egen linje.
#[test]
fn det_der_ikke_kom_med_staar_som_en_liste() {
    crate::i18n::set(Language::Da);
    let r = MigrationReport {
        found: true,
        customers: 2,
        merged: true,
        not_moved: NotMoved {
            entries: 1,
            dates: vec!["2026-03-04".into()],
            other: (1..=8).map(|n| tf("migrering.left.invoice", &[("name", &format!("F-{n}"))])).collect(),
            ..Default::default()
        },
        ..Default::default()
    };
    let notice = r.notice().unwrap();
    let afsnit: Vec<_> = notice.split("\n\n").collect();
    assert_eq!(afsnit.len(), 3, "{notice}");
    assert!(afsnit[0].starts_with("Vi har flyttet 2 kunder") && afsnit[0].contains("står det nu dobbelt"), "{notice}");
    assert!(afsnit[1].starts_with("1 registrering kunne ikke flyttes (4. marts 2026)."), "{notice}");
    let linjer: Vec<_> = afsnit[2].lines().collect();
    assert!(linjer[0].starts_with("Det her blev ikke flyttet.") && linjer[0].ends_with(':'), "{notice}");
    assert_eq!(linjer[1..].len(), 8);
    assert_eq!((linjer[1], linjer[8]), ("• Faktura \"F-1\"", "• Faktura \"F-8\""));
    assert_eq!(notice.matches("allerede er faktureret").count(), 1, "{notice}");
}

#[test]
fn dagene_staar_paa_brugerens_sprog() {
    let r = MigrationReport {
        found: true,
        running_since: Some("2026-05-05T08:00:00Z".parse().unwrap()),
        not_moved: NotMoved { entries: 2, dates: vec!["2025-05-04".into(), "i går".into()], ..Default::default() },
        ..Default::default()
    };
    for (lang, maj) in [(Language::Da, "maj"), (Language::En, "May"), (Language::Es, "mayo")] {
        let (dage, timer) = (format!("(4. {maj} 2025, i går)"), format!("5. {maj} 2026 "));
        crate::i18n::set(lang);
        let notice = r.notice().unwrap();
        crate::i18n::set(Language::Da);
        assert!(notice.contains(&dage) && notice.contains(&timer), "{notice}");
        assert!(!notice.contains("2026-05"), "{notice}");
    }
}

// ------------------------------------------------- beløb flyttes uændret

/// Fakturaen `number`, som den ligger i den nye database: beløb, momssats,
/// momsbeløb, status, udstedt, betalt, titel og linjernes beløb.
#[derive(Debug, PartialEq)]
struct NyFaktura {
    beloeb: String,
    momssats: Option<String>,
    moms: Option<String>,
    status: String,
    udstedt: String,
    betalt: Option<String>,
    titel: Option<String>,
    linjer: Vec<(String, String)>,
}

fn faktura(dir: &Path, number: &str) -> NyFaktura {
    let c = Connection::open(dir.join("local.db")).unwrap();
    // Som tal, så "900" og "900.00" er det samme.
    let tal = |s: String| s.parse::<Decimal>().unwrap().normalize().to_string();
    let (id, mut f) = c
        .query_row(
            "SELECT id, amount, vat_rate, vat_amount, status, issue_date, paid_date, title FROM invoices WHERE invoice_number = ?1",
            [number],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    NyFaktura {
                        beloeb: tal(r.get(1)?),
                        momssats: r.get::<_, Option<String>>(2)?.map(tal),
                        moms: r.get::<_, Option<String>>(3)?.map(tal),
                        status: r.get(4)?,
                        udstedt: r.get::<_, String>(5)?[..10].into(),
                        betalt: r.get(6)?,
                        titel: r.get(7)?,
                        linjer: vec![],
                    },
                ))
            },
        )
        .unwrap_or_else(|e| panic!("faktura {number}: {e}"));
    let mut st = c.prepare("SELECT description, amount FROM invoice_lines WHERE invoice_id = ?1 ORDER BY sort_order").unwrap();
    f.linjer = st.query_map([&id], |r| Ok((r.get(0)?, tal(r.get(1)?)))).unwrap().map(Result::unwrap).collect();
    f
}

fn flyttet(sql: &str) -> (tempfile::TempDir, MigrationReport) {
    let old = old_dir(sql);
    let before = snapshot(old.path());
    let new = tempfile::tempdir().unwrap();
    let r = run_once(old.path(), new.path(), device());
    assert!(r.error.is_none(), "{r:?}");
    assert_eq!(snapshot(old.path()), before, "den gamle mappe er uændret");
    (new, r)
}

fn ikke_faktureret(dir: &Path) -> Vec<String> {
    let c = Connection::open(dir.join("local.db")).unwrap();
    let mut st = c
        .prepare("SELECT description FROM time_entries WHERE is_billed = 0 AND is_prepaid = 0 AND is_billable = 1 ORDER BY start_time")
        .unwrap();
    st.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
}

/// F-7 er skrevet, da timeprisen var 900, og F-8 for en kunde uden timepris.
#[test]
fn fakturaens_beloeb_foelger_ikke_nutidens_timepris() {
    for sql in [
        "",
        "UPDATE projects SET hourly_rate = 2000; UPDATE clients SET hourly_rate = 3000;",
        "UPDATE projects SET hourly_rate = NULL; UPDATE clients SET hourly_rate = NULL; DELETE FROM settings WHERE key = 'default_hourly_rate';",
    ] {
        let (new, r) = flyttet(sql);
        let f7 = faktura(new.path(), "F-7");
        assert_eq!((f7.beloeb.as_str(), f7.moms.as_deref(), f7.status.as_str()), ("1800", Some("450"), "sent"), "{sql}");
        assert_eq!(f7.linjer, [("Produktsider".into(), "1800".into())], "{sql}");
        assert_eq!((f7.udstedt.as_str(), f7.titel.as_deref()), ("2026-03-31", Some("Marts")), "{sql}");
        let f8 = faktura(new.path(), "F-8");
        assert_eq!((f8.beloeb.as_str(), f8.moms.as_deref(), f8.status.as_str()), ("900", Some("225"), "sent"), "{sql}");
        assert!(!r.notice().unwrap().contains("F-"), "intet at tjekke: {:?}", r.notice());
    }
}

#[test]
fn en_faktura_paa_nul_og_en_med_anden_moms_flyttes_som_de_er() {
    let (new, r) = flyttet(
        "INSERT INTO invoice_drafts (id, client_id, status, subtotal, vat_rate, total, invoice_number, created_at) VALUES
           ('i-nul', 'c-bager', 'sent', 0, 25, 0, 'F-9', '2026-04-30 12:00:00'),
           ('i-eu', 'c-bager', 'paid', 1000, 0, 1000, 'F-10', '2026-04-30 12:00:00'),
           ('i-halv', 'c-bager', 'sent', 200, 12.5, 225, 'F-11', '2026-04-30 12:00:00');
         INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, amount, time_entry_id, sort_order) VALUES
           ('i-nul', 'Garanti', 3, 0, 0, NULL, 0),
           ('i-eu', 'Fast pris', NULL, NULL, 1000, NULL, 0),
           ('i-halv', 'Bog', 2, 100, 200, NULL, 0);",
    );
    assert_eq!(r.invoices, 5, "også fakturaer uden registreringer");
    let nul = faktura(new.path(), "F-9");
    assert_eq!((nul.beloeb.as_str(), nul.moms.as_deref()), ("0", Some("0")));
    let eu = faktura(new.path(), "F-10");
    assert_eq!((eu.beloeb.as_str(), eu.momssats.as_deref(), eu.moms.as_deref()), ("1000", Some("0"), Some("0")));
    assert_eq!((eu.status.as_str(), eu.betalt), ("paid", None), "0.2 gemte ingen betalingsdato, så vi finder ikke på en");
    assert_eq!(faktura(new.path(), "F-11").momssats.as_deref(), Some("12.5"));
    // Som skærmen og PDF'en viser den.
    let repo = open_new(new.path());
    let inv = block_on(repo.list_invoices()).unwrap().into_iter().find(|i| i.invoice_number == "F-11").unwrap();
    let lines = block_on(repo.invoice_lines(&inv.id)).unwrap();
    let shown = crate::backend::repo::map::invoice(&inv, &lines, Local::now().date_naive(), Some(250));
    assert_eq!((shown.subtotal(), shown.vat(), shown.total(), shown.vat_permille), (20_000, Some(2_500), 22_500, Some(125)));
}

/// 0.2 samlede poster med samme tekst på én linje og gemte kun den første.
#[test]
fn samlede_poster_kan_ikke_faktureres_igen() {
    let entries = "INSERT INTO time_entries (id, project_id, client_id, description, start_time, end_time, duration, is_billable, is_running, source) VALUES
           ('s-1', 'p-shop', 'c-bager', 'Møde', '2026-05-04T09:00:00', '2026-05-04T10:00:00', 3600, 1, 0, 'manual'),
           ('s-2', 'p-shop', 'c-bager', 'Møde', '2026-05-05T09:00:00', '2026-05-05T09:20:00', 1200, 1, 0, 'manual'),
           ('s-3', 'p-shop', 'c-bager', 'Møde', '2026-05-06T09:00:00', '2026-05-06T10:00:00', 3600, 1, 0, 'manual'),
           ('s-4', 'p-shop', 'c-bager', 'Møde', '2026-06-06T09:00:00', '2026-06-06T10:00:00', 3600, 1, 0, 'manual');
         UPDATE time_entries SET updated_at = '2026-05-07 08:00:00';
         {efter}
         INSERT INTO invoice_drafts (id, client_id, status, subtotal, total, invoice_number, created_at) VALUES
           ('i-maj', 'c-bager', 'sent', {sum}, {total}, 'F-9', '2026-05-31T12:00:00+00:00');
         INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, amount, time_entry_id, sort_order) VALUES
           ('i-maj', 'Møde', {timer}, 900, {sum}, 's-1', 0);";
    let sql = |timer: &str, sum: &str, total: &str, efter: &str| {
        entries.replace("{timer}", timer).replace("{sum}", sum).replace("{total}", total).replace("{efter}", efter)
    };

    let (new, r) = flyttet(&sql("2.3333333333333335", "2100.0", "2625.0", ""));
    assert_eq!(faktura(new.path(), "F-9").beloeb, "2100");
    assert_eq!(ikke_faktureret(new.path()), ["Møde"], "kun den fra juni");
    assert!(!r.notice().unwrap().contains("F-9"));

    // Kun to af de tre er faktureret, eller en er ændret efter fakturaen. Så
    // kan vi ikke vide hvilke, og de nævnes i stedet.
    let ret = "UPDATE time_entries SET updated_at = '2026-06-02T08:00:00+00:00' WHERE id = 's-2';";
    for (timer, sum, total, efter) in [("2", "1800.0", "2250.0", ""), ("2.3333333333333335", "2100.0", "2625.0", ret)] {
        let (new, r) = flyttet(&sql(timer, sum, total, efter));
        assert_eq!(faktura(new.path(), "F-9").beloeb, sum.trim_end_matches(".0"));
        assert_eq!(ikke_faktureret(new.path()), ["Møde", "Møde", "Møde"], "intet skjules");
        let notice = r.notice().unwrap();
        assert!(notice.contains("Registreringen fra 4. maj 2026 er markeret som faktureret. Måske også: 5. maj 2026, 6. maj 2026"), "{notice}");
        assert!(notice.contains("• F-9: \"Møde\", "), "{notice}");
    }
}

/// Tre møder på én linje, fakturaen er sendt 31. maj. `sidst` kører til sidst.
fn tre_moeder(status: &str, sidst: &str) -> String {
    format!(
        "INSERT INTO time_entries (id, project_id, client_id, description, start_time, end_time, duration, is_billable, is_running, source, updated_at) VALUES
           ('s-1', 'p-shop', 'c-bager', 'Møde', '2026-05-04T09:00:00', '2026-05-04T10:00:00', 3600, 1, 0, 'manual', '2026-05-07 08:00:00'),
           ('s-2', 'p-shop', 'c-bager', 'Møde', '2026-05-05T09:00:00', '2026-05-05T10:00:00', 3600, 1, 0, 'manual', '2026-05-07 08:00:00'),
           ('s-3', 'p-shop', 'c-bager', 'Møde', '2026-05-06T09:00:00', '2026-05-06T10:00:00', 3600, 1, 0, 'manual', '2026-05-07 08:00:00');
         INSERT INTO invoice_drafts (id, client_id, status, subtotal, total, invoice_number, created_at) VALUES
           ('i-maj', 'c-bager', '{status}', 2900, 3625, 'F-9', '2026-05-31T12:00:00+00:00');
         INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, amount, time_entry_id, sort_order) VALUES
           ('i-maj', 'Møde', 3, 900, 2700, 's-1', 0), ('i-maj', 'Kørsel', 1, 200, 200, NULL, 1);
         {sidst}"
    )
}

/// Kan linjens timer ikke forklares, får brugeren det altid at vide, også når
/// der ingen anden registrering er at pege på.
#[test]
fn linjer_der_ikke_kan_forklares_naevnes_altid() {
    let aendret = "updated_at = '2026-06-02 08:00:00'";
    // Linjens tekst er rettet: de tre registreringer passer stadig sammen.
    let (new, r) = flyttet(&tre_moeder("sent", "UPDATE invoice_lines SET description = 'Møder i maj' WHERE time_entry_id = 's-1';"));
    assert!(ikke_faktureret(new.path()).is_empty());
    assert!(!r.notice().unwrap().contains("F-9"));
    // (rettelse, dage der nævnes, dage der ikke nævnes)
    let sager = [
        // Linjens tekst er rettet, og den dækker kun to af de tre.
        ("UPDATE invoice_lines SET description = 'Møder i maj', quantity = 2 WHERE time_entry_id = 's-1';".to_string(), vec!["4. maj", "5. maj", "6. maj"], vec![]),
        // En af registreringerne har fået ny tekst.
        (format!("UPDATE time_entries SET description = 'Workshop', {aendret} WHERE id = 's-2';"), vec!["4. maj", "6. maj"], vec![]),
        // En af dem er flyttet til ingen eller en anden kunde.
        (format!("UPDATE time_entries SET client_id = 'c-gammel', project_id = NULL, {aendret} WHERE id IN ('s-2', 's-3');"), vec!["4. maj"], vec!["5. maj", "6. maj"]),
        // Den gemte er væk.
        ("UPDATE time_entries SET end_time = '2026-05-04T08:00:00', duration = -3600 WHERE id = 's-1';".to_string(), vec!["5. maj", "6. maj"], vec![]),
    ];
    for (sql, med, uden) in sager {
        let (_new, r) = flyttet(&tre_moeder("sent", &sql));
        let notice = r.notice().unwrap();
        let linje = notice.lines().find(|l| l.starts_with("• F-9: \"")).unwrap_or_else(|| panic!("{sql}: {notice}"));
        for dag in med {
            assert!(linje.contains(dag), "{sql}: {linje}");
        }
        for dag in uden {
            assert!(!linje.contains(dag), "{sql}: {linje}");
        }
    }
}

/// Retter brugeren en anden linje på en flyttet kladde, er de samlede
/// registreringer stadig faktureret. Fjernes deres linje, frigives de alle.
#[test]
fn en_flyttet_kladde_slipper_ikke_sine_registreringer() {
    let (new, _) = flyttet(&tre_moeder("draft", ""));
    assert!(ikke_faktureret(new.path()).is_empty());
    let repo = open_new(new.path());
    let inv = block_on(repo.list_invoices()).unwrap().into_iter().find(|i| i.status == InvoiceStatus::Draft).unwrap();
    let mut lines = block_on(repo.invoice_lines(&inv.id)).unwrap();
    lines[1].unit_price = Decimal::from(300);
    lines[1].amount = Decimal::from(300);
    block_on(repo.save_invoice_lines(&inv.id, lines.clone())).unwrap();
    assert!(ikke_faktureret(new.path()).is_empty());
    lines.remove(0);
    block_on(repo.save_invoice_lines(&inv.id, lines)).unwrap();
    assert_eq!(ikke_faktureret(new.path()), ["Møde", "Møde", "Møde"]);
}

/// To linjer med samme tekst og forskellig pris: fjernes den ene, kan den
/// anden stadig dække de samlede registreringer, så de frigives ikke.
#[test]
fn en_ens_linje_holder_paa_de_samlede_registreringer() {
    let (new, _) = flyttet(&tre_moeder(
        "draft",
        "UPDATE invoice_lines SET quantity = 2 WHERE time_entry_id = 's-1';
         UPDATE time_entries SET start_time = '2026-05-03T09:00:00', end_time = '2026-05-03T10:00:00' WHERE id = 's-3';
         UPDATE invoice_lines SET description = 'Møde', quantity = 1, unit_price = 200, time_entry_id = 's-3' WHERE description = 'Kørsel';",
    ));
    assert!(ikke_faktureret(new.path()).is_empty());
    let repo = open_new(new.path());
    let inv = block_on(repo.list_invoices()).unwrap().into_iter().find(|i| i.status == InvoiceStatus::Draft).unwrap();
    let mut lines = block_on(repo.invoice_lines(&inv.id)).unwrap();
    lines.remove(1);
    block_on(repo.save_invoice_lines(&inv.id, lines)).unwrap();
    assert_eq!(ikke_faktureret(new.path()), ["Møde"], "kun den, linjen pegede på");
}

/// Passer satsen og totalen ikke sammen, er 0 % stadig 0 %, og det gamle
/// totalbeløb nævnes. Fakturaen må ikke sendes til web.
#[test]
fn en_usikker_moms_bliver_ikke_til_25_procent() {
    let (new, r) = flyttet(
        "INSERT INTO invoice_drafts (id, client_id, status, subtotal, vat_rate, total, invoice_number, created_at) VALUES
           ('i-a', 'c-bager', 'sent', 1000, 0, 1250, 'F-9', '2026-04-30 12:00:00'),
           ('i-b', 'c-bager', 'sent', 1000, 0, 'tusind', 'F-10', '2026-04-30 12:00:00');
         INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, amount, sort_order) VALUES
           ('i-a', 'Bog', 1, 1000, 1000, 0), ('i-b', 'Bog', 1, 1000, 1000, 0);",
    );
    for n in ["F-9", "F-10"] {
        let f = faktura(new.path(), n);
        assert_eq!((f.momssats.as_deref(), f.titel.as_deref()), (Some("0"), Some("Tjek beløbet")), "{n}");
    }
    let notice = r.notice().unwrap();
    assert!(notice.contains("• F-9 (i alt 1250,00 i de gamle data)\n• F-10"), "{notice}");
    let bundle = tt_data::import::export_local(&open_new(new.path()), "dev", chrono::Utc::now()).unwrap();
    let check: Vec<&str> =
        bundle.invoices.iter().filter(|k| k.item.check).map(|k| k.item.invoice.invoice_number.as_str()).collect();
    assert_eq!(check.len(), 2, "{check:?}");
}

#[test]
fn oererne_passer_med_det_kunden_fik() {
    // 3 × 33,335 = 100,005. 0.2 viste 100,01 og i alt 125,01.
    let (new, _) = flyttet(
        "INSERT INTO invoice_drafts (id, client_id, status, subtotal, total, invoice_number, created_at) VALUES
           ('i-o', 'c-bager', 'sent', 100.005, 125.00625, 'F-9', '2026-04-30 12:00:00');
         INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, amount, sort_order) VALUES
           ('i-o', 'A', 1, 33.335, 33.335, 0), ('i-o', 'B', 1, 33.335, 33.335, 1), ('i-o', 'C', 1, 33.335, 33.335, 2);",
    );
    let f = faktura(new.path(), "F-9");
    assert_eq!((f.beloeb.as_str(), f.moms.as_deref()), ("100.01", Some("25")));
    let sum: Decimal = f.linjer.iter().map(|(_, a)| a.parse::<Decimal>().unwrap()).sum();
    assert_eq!(sum, Decimal::new(10001, 2), "linjerne giver fakturaens beløb: {f:?}");
}

#[test]
fn et_beloeb_der_ikke_kan_laeses_flyttes_med_maerke() {
    let (new, r) = flyttet(
        "INSERT INTO invoice_drafts (id, client_id, title, status, subtotal, total, invoice_number, created_at) VALUES
           ('i-a', 'c-bager', 'April', 'sent', 'ni hundrede', 1125, 'F-9', '2026-04-30 12:00:00'),
           ('i-b', 'c-bager', NULL, 'sent', 900, 1125, 'F-10', '2026-04-30 12:00:00'),
           ('i-c', 'c-bager', NULL, 'exported', 500, 625, NULL, '2026-04-30 12:00:00');
         INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, amount, sort_order) VALUES
           ('i-a', 'Arbejde', 1, 900, 900, 0), ('i-b', 'Arbejde', 1, 400, 400, 0), ('i-b', 'Mere', 1, 500, '5OO', 1),
           ('i-c', 'Arbejde', 1, 500, 500, 0);",
    );
    let a = faktura(new.path(), "F-9");
    assert_eq!((a.beloeb.as_str(), a.titel.as_deref()), ("900", Some("Tjek beløbet: April")));
    let b = faktura(new.path(), "F-10");
    assert_eq!((b.beloeb.as_str(), b.titel.as_deref()), ("900", Some("Tjek beløbet")), "det gemte beløb vinder");
    assert_eq!(b.linjer.len(), 3, "forskellen har sin egen linje: {b:?}");
    assert_eq!(b.linjer[2].1, "500");
    assert_eq!(faktura(new.path(), "Uden nummer").beloeb, "500");
    let notice = r.notice().unwrap();
    assert!(notice.contains("mærket \"Tjek beløbet\"") && notice.contains(":\n• F-9 (i alt 1125,00 i de gamle data)\n• F-10 (i alt 1125,00 i de gamle data)"), "{notice}");
}

/// Brugte timer på kortet kan være mere end de poster, der ligger i appen.
#[test]
fn klippekortets_forbrug_laeses_fra_den_gamle_app() {
    let (new, _) = flyttet(
        "UPDATE klippekort SET used_hours = 7.25 WHERE id = 'k-10';
         UPDATE time_entries SET klippekort_deducted_hours = 1.5 WHERE id = 'e-2';
         INSERT INTO klippekort (id, client_id, name, total_hours, used_hours, hourly_rate, status, created_at) VALUES
           ('k-over', 'c-bager', 'Overtrukket', 2, 3, 700, 'used', '2026-02-04 09:00:00');
         INSERT INTO time_entries (id, client_id, klippekort_id, description, start_time, end_time, duration, is_billable, is_running, source, klippekort_deducted_hours) VALUES
           ('o-1', 'c-bager', 'k-over', 'Over kortet', '2026-02-10T09:00:00', '2026-02-10T12:00:00', 10800, 1, 0, 'manual', 3);",
    );
    let repo = open_new(new.path());
    let cards = block_on(repo.list_klippekort(None, true)).unwrap();
    let card = |name: &str| cards.iter().find(|c| c.name == name).unwrap().clone();
    let d = |s: &str| s.parse::<Decimal>().unwrap();
    assert_eq!((card("10 timer").used_hours, card("10 timer").remaining_hours), (d("7.25"), d("2.75")));
    let over = card("Overtrukket");
    assert_eq!((over.used_hours, over.remaining_hours, over.overdraft_hours), (d("2"), d("0"), Some(d("1"))));
    let entries: Vec<_> = poster(new.path()).into_iter().filter(|e| e.description.as_deref() == Some("Over kortet")).collect();
    assert_eq!(entries.len(), 1, "posten deles ikke i to");
    assert_eq!((entries[0].hours, entries[0].is_prepaid), (d("3"), Some(true)));
}

/// Standardtimeprisen gjaldt i 0.2, når hverken projekt eller kunde havde en.
#[test]
fn standardtimeprisen_fra_indstillingerne_foelger_med() {
    let (new, r) = flyttet(
        "UPDATE clients SET hourly_rate = 0 WHERE id = 'c-bager';
         UPDATE invoice_lines SET unit_price = 700, amount = 700 WHERE invoice_id = 'i-2';
         UPDATE invoice_drafts SET subtotal = 700, total = 875 WHERE id = 'i-2';
         INSERT INTO time_entries (id, client_id, description, start_time, end_time, duration, is_billable, is_running, source) VALUES
           ('u-3', 'c-gammel', 'Uden pris', '2026-02-09T09:00:00', '2026-02-09T10:00:00', 3600, 1, 0, 'manual'),
           ('u-1', NULL, 'Uden kunde', '2026-02-10T09:00:00', '2026-02-10T10:00:00', 3600, 1, 0, 'manual'),
           ('u-2', 'c-bager', 'Gratis kunde', '2026-02-11T09:00:00', '2026-02-11T10:00:00', 3600, 1, 0, 'manual');",
    );
    let rate = |text: &str| {
        poster(new.path()).into_iter().find(|e| e.description.as_deref() == Some(text)).unwrap().billable_rate
    };
    assert_eq!(rate("Sidste opgave"), Some(Decimal::from(700)), "faktureret: prisen på fakturaen");
    assert_eq!(rate("Uden pris"), Some(Decimal::from(850)));
    assert_eq!(rate("Uden kunde"), Some(Decimal::from(850)));
    assert_eq!(rate("Gratis kunde"), Some(Decimal::ZERO), "0 er en rigtig pris");
    assert_eq!(rate("Kurv"), Some(Decimal::from(900)), "projektets egen pris");
    let clients = block_on(open_new(new.path()).list_clients(true)).unwrap();
    let rate = |name: &str| clients.iter().find(|c| c.name == name).unwrap().default_hourly_rate;
    assert_eq!((rate("Gammel kunde"), rate("Bageriet")), (None, Some(Decimal::ZERO)), "kundernes egne felter røres ikke");
    assert!(r.notice().unwrap().contains("standardtimepris på 850,00"), "{:?}", r.notice());
}
