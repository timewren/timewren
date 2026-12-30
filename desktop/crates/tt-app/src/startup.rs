//! Opstart: vælg datalag og detektion.
//!
//! - `TT_DEMO` sat (fx `TT_DEMO=1`, `TT_DEMO=timer`, `TT_DEMO=palet`):
//!   `MockBackend` med demodata, ingen onboarding, intet skrives på disken.
//!   `TT_DEMO_LANG=de` (sv, nb, en) viser demoen på et andet sprog.
//! - Ellers: de rigtige data (`real`).

use std::sync::Arc;

use crate::app::UserNotice;
use crate::backend::Backend as _;
use crate::backend::repo::RepoBackend;
use crate::backend::services::{Detection, data_dir};
use crate::backend::{self, MockBackend};
use crate::engine::Engine;
use crate::migrate;
use crate::root::Startup;

pub fn build() -> Startup {
    if std::env::var_os("TT_DEMO").is_some() {
        demo()
    } else {
        real()
    }
}

pub fn demo() -> Startup {
    let backend = Arc::new(MockBackend::demo());
    // TT_DEMO=afviste: tre registreringer, web har afvist (dead-letter).
    if std::env::var("TT_DEMO").is_ok_and(|d| d.contains("afviste")) {
        backend.set_rejected(backend::MockRejected::demo(backend.today()));
    }
    // TT_DEMO=opg-kolonner…: tavlen med egne kolonner fra web.
    if std::env::var("TT_DEMO").is_ok_and(|d| d.contains("kolonner")) {
        backend.demo_custom_lanes();
    }
    if let Ok(lang) = std::env::var("TT_DEMO_LANG") {
        crate::i18n::set(backend::Language::from_locale(Some(&lang)));
    }
    // TT_DEMO=timer: en timer, der har kørt 1:23:07 (til skærmbilleder).
    if std::env::var("TT_DEMO").is_ok_and(|d| d.contains("timer")) {
        backend.demo_timer(
            backend::TimerTarget {
                customer_id: Some("kunde_bageriet".into()),
                project_id: Some("proj_webshop".into()),
                task_id: None,
                description: "Produktsider og kurv".into(),
            },
            3600 + 23 * 60 + 7,
        );
    }
    // kalender: møder og målvælger virker også i demoen (intet gemmes).
    crate::kalenderkilder::install_global(Arc::new(crate::kalenderkilder::Kalender::new(
        None,
        Box::new(|_| vec![]),
    )));
    // TT_DEMO=lokal: demoen i lokal tilstand (fakturaopsætning, backup).
    if std::env::var("TT_DEMO").is_ok_and(|d| d.contains("lokal")) {
        backend.set_local(true);
    }
    Startup {
        backend,
        changes: vec![],
        notices: None,
        onboarded_marker: None,
        idle: None,
        migration_notice: None,
        on_quit: None,
    }
}

/// Første start af den nye app (0.2.23): hent indstillinger og lokale data fra 0.2.x
/// (`migrate`). Med `TT_DATA_DIR` (tests og skærmbilleder) kun, hvis
/// `TT_OLD_DATA_DIR` også er sat, så rigtige data aldrig havner i en testmappe.
///
/// `true`: der blev flyttet noget (eller forsøgt) ved netop denne start.
fn migrate_from_0_2(dir: &std::path::Path) -> Option<(migrate::MigrationReport, bool)> {
    // TimeWren har aldrig haft en 0.2.x-app: dens datamappe må ikke fyldes med TimeTracks data.
    // App Store-udgaven kan ikke se 0.2.x' mappe uden for sandkassen.
    if !crate::mas::LEGACY_APP {
        return None;
    }
    if std::env::var_os("TT_DATA_DIR").is_some() && std::env::var_os("TT_OLD_DATA_DIR").is_none() {
        return None;
    }
    let old = migrate::old_data_dir()?;
    let device = device(dir)?;
    let tried = migrate::will_try(&old, dir, &device);
    if tried && let Some(lang) = migrate::language(&old, dir) {
        crate::i18n::set(lang);
    }
    let report = migrate::run_once(&old, dir, device.clone());
    if let Some(e) = &report.error {
        eprintln!("TT migrering fra 0.2: {e}");
    } else {
        // Læringen (bindinger, regler, mønstre, aktivitet) for alle, også dem,
        // der allerede er migreret. Før motoren åbner sine filer, og først
        // når importen ovenfor er lykkedes (den bruger dens id'er lokalt).
        let laering = migrate::laering::run_once(&old, dir, device);
        if let Some(e) = &laering.error {
            eprintln!("TT migrering af læring fra 0.2: {e}");
        }
    }
    Some((report, tried))
}

/// Beskeden om overgangen fra 0.2 på brugerens sprog. Sproget kan lige være
/// flyttet med fra 0.2, så det sættes først. Beskeden vises i onboardingen.
/// Er den gennemført, vises den kun ved den start, hvor der blev flyttet
/// noget: en overgang, der før gik i stå, kan lykkes i en senere udgave.
fn migration_notice(
    migration: Option<(migrate::MigrationReport, bool)>,
    onboarding: bool,
    cloud: bool,
    language: Option<backend::Language>,
) -> Option<UserNotice> {
    if let Some(lang) = language {
        crate::i18n::set(lang);
    }
    let (report, tried) = migration?;
    let text = (onboarding || tried).then(|| report.notice_for(cloud)).flatten()?;
    Some(UserNotice { text: text.into(), error: report.error.is_some() })
}

fn device(dir: &std::path::Path) -> Option<tt_data::DeviceInfo> {
    Some(tt_data::DeviceInfo {
        device_id: tt_data::DeviceInfo::load_or_create_id(&dir.join("device-id")).ok()?,
        device_name: crate::backend::repo::device_name(),
        os: std::env::consts::OS.to_owned(),
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
    })
}

/// De rigtige data i `data_dir()`:detektion (tracker, matcher, AI) og
/// datalaget (lokal SQLite eller cloud). Miljø til tests og skærmbilleder:
/// `TT_DATA_DIR` (datamappe), `TT_NO_TRACKER` (ingen OS-sporing),
/// `TT_SKIP_ONBOARDING` (gå direkte til appen), `TT_MEMORY_SECRETS`
/// (login-token i hukommelsen i stedet for nøgleringen).
pub fn real() -> Startup {
    let dir = data_dir();
    let migration = migrate_from_0_2(&dir);
    let engine = if std::env::var_os("TT_NO_TRACKER").is_some() {
        Engine::new(dir.join("detektion"), None)
    } else {
        Engine::native(dir.join("detektion"))
    };
    for w in engine.warnings() {
        eprintln!("TT detektion: {w}");
    }
    let engine = Arc::new(engine);
    let on_quit: Arc<dyn Fn() + Send + Sync> = {
        let engine = engine.clone();
        Arc::new(move || engine.stop_tracking())
    };
    let detection_changes = engine.changes();
    // kalender: kalenderforslag oven på detektionen, og møder ud fra
    // trackerens forgrundsvindue.
    let kalender = Arc::new(crate::kalenderkilder::Kalender::native(dir.join("kalender")));
    {
        let engine = engine.clone();
        kalender.set_foreground(Box::new(move || {
            crate::moeder::Foreground::from_segment(engine.current_segment().as_ref())
        }));
    }
    crate::kalenderkilder::install_global(kalender.clone());
    // macOS: notifikationernes delegat sættes før appen er startet, så et
    // klik, der starter appen, ikke tabes (svarene venter i en kanal).
    #[cfg(target_os = "macos")]
    crate::notify_mac::install();
    let detection = Arc::new(crate::kalenderkilder::CalendarDetection::new(engine, kalender));
    let repo = match RepoBackend::open(dir.clone(), detection) {
        Ok(r) => r,
        Err(e) => {
            // Uden datalag kan appen ikke vise noget rigtigt. Vis hellere
            // fejlen end tomme skærme eller demodata.
            eprintln!("TT kan ikke åbne data i {}: {e}", dir.display());
            std::process::exit(1);
        }
    };
    // Samtykket til fejlrapportering: det gemte valg. Kan indstillingerne ikke
    // læses, forbliver det "ukendt", og så sendes intet.
    if let Ok(s) = repo.settings() {
        crate::fejlrapport::set_consent(s.privacy.error_reports);
    }
    // Sproget: det gemte, ellers systemets (første start, se Settings::first_start).
    let onboarding = std::env::var_os("TT_SKIP_ONBOARDING").is_none() && !dir.join("onboarded").exists();
    let cloud = matches!(repo.mode(), backend::Mode::Cloud { .. });
    let migration_notice = migration_notice(migration, onboarding, cloud, repo.settings().ok().map(|s| s.language));
    // gendan: "Start sporing ved opstart".
    if let Err(e) = crate::autostart::apply_start_on_launch(&repo) {
        eprintln!("TT sporingen kunne ikke slås til ved opstart: {e}");
    }
    let mut changes = vec![repo.changes()];
    changes.extend(detection_changes);
    let notices = Some(repo.notices());
    let idle = repo.idle_returns();
    let onboarded_marker = if std::env::var_os("TT_SKIP_ONBOARDING").is_some() {
        None
    } else {
        Some(dir.join("onboarded"))
    };
    Startup {
        backend: Arc::new(repo),
        changes,
        notices,
        onboarded_marker,
        idle,
        migration_notice,
        on_quit: Some(on_quit),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beskeden_om_0_2_bruger_det_flyttede_sprog() {
        // Set på en rigtig Mac: 0.2 kørte på engelsk, onboardingen var på
        // engelsk, men beskeden om de flyttede data stod på dansk, fordi den
        // blev lavet, før sproget fra 0.2 var sat.
        crate::i18n::set(backend::Language::Da);
        let report = migrate::MigrationReport {
            found: true,
            customers: 2,
            ..Default::default()
        };
        let en = migration_notice(Some((report.clone(), true)), true, false, Some(backend::Language::En)).unwrap();
        crate::i18n::set(backend::Language::Da);
        assert!(en.text.contains("We moved 2 customers"), "{en:?}");
        assert!(!en.error, "flytningen lykkedes");
        assert_eq!(migration_notice(None, true, false, Some(backend::Language::Da)), None);
    }

    /// Gik overgangen i stå før, er onboardingen gennemført, når den lykkes.
    #[test]
    fn beskeden_vises_ogsaa_efter_onboardingen_men_kun_en_gang() {
        let report = migrate::MigrationReport { found: true, customers: 2, ..Default::default() };
        let notice = |tried, onboarding| {
            migration_notice(Some((report.clone(), tried)), onboarding, false, Some(backend::Language::Da)).is_some()
        };
        assert!(notice(true, false), "flyttet ved denne start");
        assert!(!notice(false, false), "flyttet tidligere");
        assert!(notice(false, true), "onboardingen er ikke gennemført");
    }

    /// De flyttede data ligger lokalt. En bruger, der er logget ind, ser dem
    /// ikke og skal vide, hvor de er.
    #[test]
    fn beskeden_siger_hvor_dataene_er_naar_man_er_logget_ind() {
        let notice = |entries, cloud| {
            let report = migrate::MigrationReport { found: true, settings: true, entries, ..Default::default() };
            migration_notice(Some((report, true)), false, cloud, Some(backend::Language::Da)).unwrap().text
        };
        assert!(notice(3, true).ends_with("under Indstillinger → Konto."), "{}", notice(3, true));
        assert!(!notice(3, false).contains("Konto"));
        // Før en liste, der kan være lang nok til at skulle rulles.
        let mut report = migrate::MigrationReport { found: true, entries: 3, ..Default::default() };
        report.not_moved.other = vec!["Faktura".into()];
        let text = migration_notice(Some((report, true)), false, true, Some(backend::Language::Da)).unwrap().text;
        assert!(text.find("Konto").unwrap() < text.find("• Faktura").unwrap(), "{text}");
        assert!(!notice(0, true).contains("Konto"), "intet flyttet");
    }

    /// Rød kant er kun til en flytning, der fejlede. Poster, der blev liggende, er ikke en fejl.
    #[test]
    fn beskeden_er_kun_en_fejl_naar_flytningen_fejlede() {
        let error = |error: Option<&str>, entries| {
            let mut report = migrate::MigrationReport { found: true, customers: 2, ..Default::default() };
            report.error = error.map(Into::into);
            report.not_moved.entries = entries;
            migration_notice(Some((report, true)), false, false, Some(backend::Language::Da)).unwrap().error
        };
        assert!(!error(None, 0) && !error(None, 3));
        assert!(error(Some("disk"), 0));
    }
}
