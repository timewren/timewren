//! Systemets login-vindue (`ASWebAuthenticationSession`) i App Store-udgaven.
//!
//! App Review (guideline 4) godtager kun login og oprettelse af konto på web,
//! når det sker i en `ASWebAuthenticationSession`. Den fulde udgave åbner
//! stadig browseren og får svaret som deep link.
//!
//! - **Her:** adresserne, sessionens livscyklus og udfaldet ([`Outcome`]). Ren
//!   Rust, der testes på alle platforme. Callback-adressen tolkes ikke her:
//!   den går gennem `screens::login::parse_auth_callback` og
//!   `Backend::complete_login` som et deep link.
//! - **Broen** (`web_session/session.swift`): bygges af `build.rs` kun på macOS
//!   med `mas`. Andre bygninger og alle tests har en stub, og testene fører
//!   udfaldet ind med [`receive`].

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};

use serde::Deserialize;

/// Hvordan sessionen sluttede (én JSON-linje fra broen).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum Outcome {
    /// Web sendte brugeren til appens skema. Ikke kontrolleret endnu.
    Callback { url: String },
    /// Brugeren lukkede vinduet.
    Cancelled,
    Failed {
        #[serde(default)]
        message: String,
    },
}

impl Outcome {
    /// En linje, vi ikke forstår, er en fejl, så ingen venter for evigt.
    pub fn parse(line: &str) -> Outcome {
        serde_json::from_str(line).unwrap_or(Outcome::Failed {
            message: String::new(),
        })
    }
}

// ---------------------------------------------------------------- adresser

/// Web's side til at oprette en konto, som bagefter fortsætter til den
/// godkendelse, `login_url` peger på (`Backend::begin_login`). Så giver
/// oprettelse samme svar til appen som et login.
pub fn register_url(login_url: &str) -> Option<String> {
    let host = login_url.find("://")? + 3;
    let path = host + login_url[host..].find('/')?;
    let (origin, back) = login_url.split_at(path);
    Some(format!(
        "{origin}/register?redirect={}",
        crate::backend::repo::percent_encode(back)
    ))
}

/// "Slet konto" i web's indstillinger på den server, appen er logget ind på.
pub fn delete_account_url(server_url: &str) -> String {
    format!(
        "{}/dashboard/settings#slet-konto",
        server_url.trim_end_matches('/')
    )
}

// ---------------------------------------------------------------- sessionen

type Running = HashMap<u64, async_channel::Sender<Outcome>>;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static RUNNING: LazyLock<Mutex<Running>> = LazyLock::new(Default::default);

fn running() -> MutexGuard<'static, Running> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Et åbent login-vindue. Lukkes, når værdien droppes.
pub struct Session {
    id: u64,
    outcome: async_channel::Receiver<Outcome>,
}

impl Session {
    pub fn start(url: &str) -> Session {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, outcome) = async_channel::bounded(1);
        running().insert(id, tx);
        native::start(id, url, tt_core::edition::EDITION.url_scheme);
        Session { id, outcome }
    }

    pub fn id(&self) -> u64 {
        self.id
    }

    /// Giver ét udfald. Lukkes uden udfald, hvis sessionen droppes først.
    pub fn outcome(&self) -> async_channel::Receiver<Outcome> {
        self.outcome.clone()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // Er udfaldet allerede kommet, er vinduet lukket.
        let open = running().remove(&self.id).is_some();
        if open {
            native::cancel(self.id);
        }
    }
}

/// Udfaldet af session `id` (enhver tråd). Kun det første tæller.
pub fn receive(id: u64, line: &str) {
    let tx = running().remove(&id);
    if let Some(tx) = tx {
        let _ = tx.try_send(Outcome::parse(line));
    }
}

// ---------------------------------------------------------------- broen

#[cfg(all(target_os = "macos", feature = "mas", not(test)))]
mod native {
    use std::ffi::{CStr, CString, c_char};

    type Callback = extern "C" fn(u64, *const c_char);

    unsafe extern "C" {
        fn tt_web_auth_start(
            id: u64,
            url: *const c_char,
            scheme: *const c_char,
            callback: Callback,
        );
        fn tt_web_auth_cancel(id: u64);
    }

    /// Kaldes af Swift; linjen gælder kun under kaldet.
    extern "C" fn on_outcome(id: u64, line: *const c_char) {
        if line.is_null() {
            return;
        }
        let line = unsafe { CStr::from_ptr(line) }.to_string_lossy();
        // Ingen panik over FFI-grænsen.
        let _ = std::panic::catch_unwind(|| super::receive(id, &line));
    }

    pub fn start(id: u64, url: &str, scheme: &str) {
        let (Ok(url), Ok(scheme)) = (CString::new(url), CString::new(scheme)) else {
            super::receive(id, "");
            return;
        };
        // Swift kopierer strengene med det samme.
        unsafe { tt_web_auth_start(id, url.as_ptr(), scheme.as_ptr(), on_outcome) }
    }

    pub fn cancel(id: u64) {
        unsafe { tt_web_auth_cancel(id) }
    }
}

/// Uden broen (andre platforme, og testene): intet sker.
#[cfg(any(test, not(all(target_os = "macos", feature = "mas"))))]
mod native {
    pub fn start(_: u64, _: &str, _: &str) {}
    pub fn cancel(_: u64) {}
}

#[cfg(test)]
mod tests {
    use super::{Outcome, Session, delete_account_url, receive, register_url};
    use crate::screens::login::{AuthError, parse_auth_callback, query_params};
    use tt_core::edition::EDITION;

    #[test]
    fn mas_udfald_fra_broen() {
        assert_eq!(
            Outcome::parse(
                r#"{"result":"callback","url":"timetrack://auth/callback?code=a&state=s"}"#
            ),
            Outcome::Callback {
                url: "timetrack://auth/callback?code=a&state=s".into()
            }
        );
        assert_eq!(
            Outcome::parse(r#"{"result":"cancelled"}"#),
            Outcome::Cancelled
        );
        assert_eq!(
            Outcome::parse(r#"{"result":"failed","message":"Ingen forbindelse"}"#),
            Outcome::Failed {
                message: "Ingen forbindelse".into()
            }
        );
        for junk in ["", "{", r#"{"result":"andet"}"#, r#"{"result":"callback"}"#] {
            assert_eq!(
                Outcome::parse(junk),
                Outcome::Failed {
                    message: String::new()
                },
                "{junk}"
            );
        }
    }

    /// Oprettelse vender tilbage til præcis samme godkendelse, også når
    /// adressen selv har kodede parametre.
    #[test]
    fn mas_oprettelse_fortsaetter_til_godkendelsen() {
        let origin = "https://timewren.com";
        let back = "/auth/device?state=s1&challenge=c&device_name=Min%27+Mac&redirect_uri=timewren%3A%2F%2Fauth%2Fcallback";
        let url = register_url(&format!("{origin}{back}")).unwrap();
        assert!(
            url.starts_with(
                "https://timewren.com/register?redirect=%2Fauth%2Fdevice%3Fstate%3Ds1%26"
            ),
            "{url}"
        );
        assert_eq!(
            query_params(&url),
            vec![("redirect".to_owned(), back.to_owned())]
        );
        assert_eq!(register_url(origin), None);
        assert_eq!(register_url("ikke en adresse"), None);
    }

    #[test]
    fn mas_slet_konto_paa_egen_server() {
        assert_eq!(
            delete_account_url("https://time.example.com/"),
            "https://time.example.com/dashboard/settings#slet-konto"
        );
        assert_eq!(
            delete_account_url(EDITION.web_url),
            format!("{}#slet-konto", EDITION.settings_url)
        );
    }

    /// Callbacken fra sessionen tjekkes som et deep link: eget skema og
    /// vores egen `state`.
    #[test]
    fn mas_callback_tjekkes_som_deep_link() {
        let link = |state: &str| format!("{}?code=k&state={state}", EDITION.redirect_uri());
        assert_eq!(parse_auth_callback(&link("s1"), "s1"), Ok("k".into()));
        assert_eq!(
            parse_auth_callback(&link("fremmed"), "s1"),
            Err(AuthError::StateMismatch)
        );
        assert_eq!(
            parse_auth_callback("andet://auth/callback?code=k&state=s1", "s1"),
            Err(AuthError::NotAuthLink)
        );
    }

    #[test]
    fn mas_kun_foerste_udfald_og_intet_efter_drop() {
        let a = Session::start("https://example.com");
        let b = Session::start("https://example.com");
        assert_ne!(a.id(), b.id());
        let (rx_a, rx_b) = (a.outcome(), b.outcome());
        receive(a.id(), r#"{"result":"cancelled"}"#);
        receive(a.id(), r#"{"result":"failed"}"#);
        assert_eq!(rx_a.try_recv(), Ok(Outcome::Cancelled));
        assert!(rx_a.try_recv().is_err());
        let id = b.id();
        drop(b);
        receive(id, r#"{"result":"callback","url":"x"}"#);
        assert_eq!(rx_b.try_recv(), Err(async_channel::TryRecvError::Closed));
    }
}
