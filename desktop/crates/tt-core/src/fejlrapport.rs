//! Fejlrapportering til fejlspor (Sentry-protokollen), kun efter samtykke.
//!
//! Porteret fra Tauri-appens `sentry_setup.rs` (issue #24, samtykke til
//! fejlrapportering): intet sendes, før brugeren selv har slået det til
//! (opt-in), og "ukendt" (valget er ikke læst endnu, fx under opstart) tæller
//! som nej. Dette modul er den rene del uden netværk: DSN'en, samtykket, hvad en
//! rapport må indeholde, og selve beskeden (en Sentry-"envelope"). Afsendelsen
//! og panik-krogen ligger i `tt-app` (`fejlrapport.rs`).
//!
//! En rapport indeholder kun: at der var en panik, hvor i appens egen kode
//! (`crates/…/fil.rs:linje`), appens version, styresystem og arkitektur. Aldrig
//! panikkens tekst, en stakketrace, vinduestitler, kunde- eller projektnavne,
//! stier med brugernavn, brugerens id eller IP-adresse fra klienten.

use serde_json::{json, Value};

/// Hvad brugeren har valgt, så vidt appen ved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Consent {
    /// Valget er ikke læst endnu (opstart). Sender intet.
    #[default]
    Unknown,
    Off,
    On,
}

impl Consent {
    /// Fra den gemte indstilling (`None` = aldrig gemt = ukendt).
    pub fn from_setting(stored: Option<bool>) -> Self {
        match stored {
            Some(true) => Self::On,
            Some(false) => Self::Off,
            None => Self::Unknown,
        }
    }

    /// Må en rapport sendes? Kun ved et ja.
    pub fn may_send(self) -> bool {
        self == Self::On
    }
}

/// En fejlsporings-DSN: `https://<nøgle>@<vært>/<projekt-id>`. Klientnøglen er
/// offentlig (den står i appen), men DSN'en kommer fra byggekonfigurationen og
/// står ikke i koden.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dsn {
    scheme: &'static str,
    key: String,
    host: String,
    project: String,
}

impl Dsn {
    /// Læs en DSN. Kun `https` (og `http` til localhost, til tests), en
    /// ikke-tom nøgle og et projekt-id af cifre. Alt andet giver `None`, så en
    /// forkert DSN slår rapporteringen fra i stedet for at sende et sted hen,
    /// der ikke var ment.
    pub fn parse(s: &str) -> Option<Dsn> {
        let (scheme, rest) = s.trim().split_once("://")?;
        let (key, rest) = rest.split_once('@')?;
        // Gamle DSN'er har "nøgle:hemmelighed"; kun nøglen bruges.
        let key = key
            .split(':')
            .next()
            .filter(|k| !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric()))?;
        let (host, project) = rest.split_once('/')?;
        let project = project.trim_end_matches('/');
        let host_ok = !host.is_empty()
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'));
        if !host_ok || project.is_empty() || !project.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let local = host.starts_with("localhost") || host.starts_with("127.0.0.1");
        let scheme = match scheme {
            "https" => "https",
            "http" if local => "http",
            _ => return None,
        };
        Some(Dsn {
            scheme,
            key: key.to_owned(),
            host: host.to_owned(),
            project: project.to_owned(),
        })
    }

    /// Adressen, en envelope sendes til.
    pub fn envelope_url(&self) -> String {
        format!(
            "{}://{}/api/{}/envelope/",
            self.scheme, self.host, self.project
        )
    }

    /// Værdien af `X-Sentry-Auth`.
    pub fn auth_header(&self, client: &str) -> String {
        format!(
            "Sentry sentry_version=7, sentry_key={}, sentry_client={client}",
            self.key
        )
    }

    fn to_dsn_string(&self) -> String {
        format!(
            "{}://{}@{}/{}",
            self.scheme, self.key, self.host, self.project
        )
    }
}

/// Stedet i koden uden noget, der kan afsløre brugeren: fra `crates/` og ud
/// (appens egen kode), ellers kun de to sidste led (`src/fil.rs`). Både `/` og
/// `\` tælles som skilletegn, så en Windows-sti med brugernavn aldrig slipper med.
pub fn scrub_path(file: &str) -> String {
    let norm = file.replace('\\', "/");
    if let Some(i) = norm.find("crates/") {
        // Kun hvis `crates/` står som et helt led.
        if i == 0 || norm.as_bytes()[i - 1] == b'/' {
            return norm[i..].to_owned();
        }
    }
    let parts: Vec<&str> = norm.split('/').filter(|p| !p.is_empty()).collect();
    let tail = &parts[parts.len().saturating_sub(2)..];
    tail.join("/")
}

/// Det, en rapport om en panik indeholder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PanicReport<'a> {
    /// Kildefilen fra panikkens placering (rå; renses i [`build_envelope`]).
    pub file: &'a str,
    pub line: u32,
    /// Fx "tt-app@0.2.32".
    pub release: &'a str,
    /// "release" eller "debug".
    pub environment: &'a str,
    pub os: &'a str,
    pub arch: &'a str,
}

/// Sentry-beskeden for en panik: tre JSON-linjer (header, elementtype, hændelse).
/// `event_id` er 32 små hex-tegn; `timestamp` er sekunder siden 1970.
pub fn build_envelope(dsn: &Dsn, r: &PanicReport<'_>, event_id: &str, timestamp: i64) -> String {
    let place = format!("{}:{}", scrub_path(r.file), r.line);
    let header = json!({ "event_id": event_id, "dsn": dsn.to_dsn_string() });
    let item = json!({ "type": "event" });
    let event: Value = json!({
        "event_id": event_id,
        "timestamp": timestamp,
        "platform": "native",
        "level": "fatal",
        "logger": "panic",
        "release": r.release,
        "environment": r.environment,
        "exception": { "values": [{ "type": "Panic", "value": format!("panic i {place}") }] },
        "fingerprint": ["panic", place],
        "tags": { "os": r.os, "arch": r.arch },
        "sdk": { "name": "timetrack.fejlrapport", "version": "1" },
    });
    format!("{header}\n{item}\n{event}\n")
}

/// En besked klar til afsendelse.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outgoing {
    pub url: String,
    pub auth: String,
    pub body: String,
}

/// Porten for en panik: kun med samtykke (et ja) og en kendt DSN bliver der en
/// besked; ellers `None`, og intet forlader maskinen.
pub fn prepare_panic(
    consent: Consent,
    dsn: Option<&Dsn>,
    report: &PanicReport<'_>,
    event_id: &str,
    timestamp: i64,
    client: &str,
) -> Option<Outgoing> {
    if !consent.may_send() {
        return None;
    }
    let dsn = dsn?;
    Some(Outgoing {
        url: dsn.envelope_url(),
        auth: dsn.auth_header(client),
        body: build_envelope(dsn, report, event_id, timestamp),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DSN: &str = "https://testkey@fejlspor.example.com/44";

    #[test]
    fn ukendt_og_nej_sender_intet_kun_ja_sender() {
        assert!(!Consent::default().may_send(), "standarden er nej");
        assert!(
            !Consent::from_setting(None).may_send(),
            "aldrig gemt = ukendt = nej"
        );
        assert!(!Consent::from_setting(Some(false)).may_send());
        assert!(Consent::from_setting(Some(true)).may_send());
    }

    #[test]
    fn dsn_laeses_og_giver_envelope_adresse_og_auth() {
        let d = Dsn::parse(DSN).unwrap();
        assert_eq!(
            d.envelope_url(),
            "https://fejlspor.example.com/api/44/envelope/"
        );
        assert_eq!(
            d.auth_header("tt/1"),
            "Sentry sentry_version=7, sentry_key=testkey, sentry_client=tt/1"
        );
        // Gammel DSN med hemmelighed, og afsluttende skråstreg.
        let old = Dsn::parse("https://abc:hemmelig@fejlspor.example.com/7/").unwrap();
        assert_eq!(
            old.envelope_url(),
            "https://fejlspor.example.com/api/7/envelope/"
        );
        assert!(!old.auth_header("x").contains("hemmelig"));
    }

    #[test]
    fn forkerte_dsn_er_ingen_dsn() {
        for bad in [
            "",
            "fejlspor.example.com/44",
            "http://abc@fejlspor.example.com/44", // http kun til localhost
            "ftp://abc@fejlspor.example.com/44",
            "https://@fejlspor.example.com/44",
            "https://abc@fejlspor.example.com/",
            "https://abc@fejlspor.example.com/projekt",
            "https://abc@/44",
            "https://abc@evil.dk\\@fejlspor.example.com/44",
            "https://a b@fejlspor.example.com/44",
        ] {
            assert_eq!(Dsn::parse(bad), None, "{bad:?}");
        }
        assert!(Dsn::parse("http://abc@localhost:9000/1").is_some());
    }

    #[test]
    fn stien_renses_for_brugernavn() {
        assert_eq!(
            scrub_path("crates/tt-app/src/a.rs"),
            "crates/tt-app/src/a.rs"
        );
        assert_eq!(
            scrub_path("/home/mads/dev/timetrack/crates/tt-core/src/b.rs"),
            "crates/tt-core/src/b.rs"
        );
        assert_eq!(
            scrub_path(r"C:\Users\Mads Holst\dev\timetrack\crates\tt-data\src\c.rs"),
            "crates/tt-data/src/c.rs"
        );
        // Kode uden for appen (afhængigheder): kun de to sidste led.
        assert_eq!(
            scrub_path("/Users/mads/.cargo/registry/src/index.crates.io-1/ureq-3.5.0/src/d.rs"),
            "src/d.rs"
        );
        assert_eq!(
            scrub_path("/rustc/abc/library/core/src/option.rs"),
            "src/option.rs"
        );
        // `crates/` midt i et ord tæller ikke.
        assert_eq!(scrub_path("/home/mads/mycrates/x/e.rs"), "x/e.rs");
        assert_eq!(scrub_path("f.rs"), "f.rs");
    }

    fn report() -> PanicReport<'static> {
        PanicReport {
            file: "crates/tt-app/src/a.rs",
            line: 1,
            release: "tt-app@0.2.32",
            environment: "release",
            os: "linux",
            arch: "x86_64",
        }
    }

    /// Porten: kun et ja og en DSN giver en besked. Alle andre kombinationer
    /// sender intet (opt-in, som Tauri-appens `må_sendes`).
    #[test]
    fn kun_samtykke_og_dsn_giver_en_besked() {
        let d = Dsn::parse(DSN).unwrap();
        let go = |c, dsn: Option<&Dsn>| prepare_panic(c, dsn, &report(), "e", 1, "tt/1");
        for c in [Consent::Unknown, Consent::Off] {
            assert_eq!(go(c, Some(&d)), None, "{c:?} må ikke sende");
        }
        assert_eq!(go(Consent::On, None), None, "uden DSN sendes intet");
        let out = go(Consent::On, Some(&d)).expect("ja + DSN");
        assert_eq!(out.url, "https://fejlspor.example.com/api/44/envelope/");
        assert!(out.auth.contains("sentry_key=testkey"));
        assert!(out.body.contains("panic i crates/tt-app/src/a.rs:1"));
        // Et skift fra ja til nej gælder med det samme.
        assert_eq!(go(Consent::from_setting(Some(false)), Some(&d)), None);
    }

    #[test]
    fn beskeden_indeholder_kun_det_aftalte() {
        let d = Dsn::parse(DSN).unwrap();
        let r = PanicReport {
            file: r"C:\Users\Mads\dev\x\crates\tt-app\src\screens\hjem.rs",
            line: 321,
            release: "tt-app@0.2.32",
            environment: "release",
            os: "windows",
            arch: "x86_64",
        };
        let body = build_envelope(&d, &r, "0123456789abcdef0123456789abcdef", 1_700_000_000);
        let lines: Vec<&str> = body.lines().collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(
            serde_json::from_str::<Value>(lines[1]).unwrap(),
            json!({ "type": "event" })
        );
        let header: Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(header["event_id"], "0123456789abcdef0123456789abcdef");
        assert_eq!(header["dsn"], DSN);
        let event: Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(
            event["exception"]["values"][0]["value"],
            "panic i crates/tt-app/src/screens/hjem.rs:321"
        );
        assert_eq!(event["tags"], json!({ "os": "windows", "arch": "x86_64" }));
        assert_eq!(
            event["fingerprint"],
            json!(["panic", "crates/tt-app/src/screens/hjem.rs:321"])
        );
        // Intet om brugeren: ingen sti med brugernavn, ingen user, ingen server_name, ingen stakketrace.
        assert!(!body.contains("Users") && !body.contains("Mads"), "{body}");
        for forbidden in [
            "user",
            "server_name",
            "stacktrace",
            "request",
            "breadcrumbs",
            "extra",
        ] {
            assert!(event.get(forbidden).is_none(), "{forbidden} må ikke med");
        }
    }
}
