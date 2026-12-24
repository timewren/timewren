//! Fejlrapportering til fejlspor: transporten og panik-krogen (issue #24).
//!
//! Alt, der afgør, OM og HVAD der sendes, ligger i `tt_core::fejlrapport`
//! (samtykke, DSN, beskedens indhold), så det kan testes uden netværk. Her er
//! kun det tynde lag: samtykket som global tilstand (slås til og fra, mens
//! appen kører), byggetidens DSN og selve POST'en.
//!
//! Opt-in: indstillingen `privacy.error_reports` er slået fra som standard, og
//! intet sendes, før brugeren har slået den til (`Consent::Unknown` sender
//! heller ikke). Uden en DSN i byggekonfigurationen (`TT_FEJLSPOR_DSN`, sat af
//! udgivelses-workflowet) sendes intet, og indstillingen vises ikke.

use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use tt_core::fejlrapport::{Consent, Dsn, Outgoing, PanicReport, prepare_panic};

const UNKNOWN: u8 = 0;
const OFF: u8 = 1;
const ON: u8 = 2;

static CONSENT: AtomicU8 = AtomicU8::new(UNKNOWN);

/// Hvor længe en rapport højst får lov at holde en døende proces tilbage.
const SEND_TIMEOUT: Duration = Duration::from_secs(3);

/// Byggetidens DSN. `None` = fejlrapportering findes ikke i denne udgave.
pub fn dsn() -> Option<Dsn> {
    option_env!("TT_FEJLSPOR_DSN").and_then(Dsn::parse)
}

/// Er fejlrapportering med i denne udgave (så indstillingen giver mening)?
pub fn available() -> bool {
    dsn().is_some()
}

/// Brugerens valg: fra indstillingerne ved opstart og ved hvert gem.
pub fn set_consent(on: bool) {
    store(&CONSENT, on);
}

pub fn consent() -> Consent {
    read(&CONSENT)
}

fn store(cell: &AtomicU8, on: bool) {
    cell.store(if on { ON } else { OFF }, Ordering::SeqCst);
}

fn read(cell: &AtomicU8) -> Consent {
    match cell.load(Ordering::SeqCst) {
        ON => Consent::On,
        OFF => Consent::Off,
        _ => Consent::Unknown,
    }
}

/// Tilføjer en krog, der rapporterer paniker (efter samtykke). Den forrige krog
/// (standardens udskrift til stderr) kører bagefter som før.
pub fn install() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(loc) = info.location() {
            report_panic(loc.file(), loc.line());
        }
        previous(info);
    }));
}

/// Et tilfældigt 32-tegns hændelses-id (hex). Ikke kryptografisk; kun til at
/// skille hændelser fra hinanden.
fn event_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let part = |salt: u64| {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(salt);
        h.finish()
    };
    format!("{:016x}{:016x}", part(1), part(2))
}

fn report_panic(file: &str, line: u32) {
    // Udviklingsbuilds sender aldrig: støjen skal ikke i produktionsprojektet.
    if cfg!(debug_assertions) {
        return;
    }
    let dsn = dsn();
    let release = concat!("tt-app@", env!("CARGO_PKG_VERSION"));
    let report = PanicReport {
        file,
        line,
        release,
        environment: "release",
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let client = concat!("timetrack.fejlrapport/", env!("CARGO_PKG_VERSION"));
    if let Some(out) = prepare_panic(consent(), dsn.as_ref(), &report, &event_id(), now, client) {
        send(out);
    }
}

/// Sender i en tråd og venter højst [`SEND_TIMEOUT`]: en panik må ikke hænge
/// appen, hvis serveren ikke svarer.
fn send(out: Outgoing) {
    let (tx, rx) = std::sync::mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("fejlrapport".into())
        .spawn(move || {
            let agent: ureq::Agent = ureq::Agent::config_builder()
                .timeout_global(Some(SEND_TIMEOUT))
                .http_status_as_error(false)
                .user_agent("TimeTrack-Desktop")
                .build()
                .into();
            let _ = agent
                .post(&out.url)
                .header("X-Sentry-Auth", &out.auth)
                .header("Content-Type", "application/x-sentry-envelope")
                .send(out.body.as_str());
            let _ = tx.send(());
        });
    if spawned.is_ok() {
        let _ = rx.recv_timeout(SEND_TIMEOUT + Duration::from_secs(1));
    }
}

#[cfg(test)]
mod tests {
    use super::{UNKNOWN, event_id, read, store};
    use std::sync::atomic::AtomicU8;
    use tt_core::fejlrapport::Consent;

    /// Egen celle: den globale sættes også af andre tests (gem af
    /// indstillinger), som kører samtidig.
    #[test]
    fn samtykket_kan_slaas_til_og_fra_igen() {
        let cell = AtomicU8::new(UNKNOWN);
        assert!(!read(&cell).may_send());
        store(&cell, true);
        assert!(read(&cell).may_send());
        store(&cell, false);
        assert_eq!(read(&cell), Consent::Off);
        assert!(!read(&cell).may_send());
    }

    #[test]
    fn hvert_haendelses_id_er_32_hex_tegn_og_forskelligt() {
        let (a, b) = (event_id(), event_id());
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}
