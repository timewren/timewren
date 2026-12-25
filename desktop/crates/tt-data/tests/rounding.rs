//! Afrunding af fakturatid i lokal tilstand (issue #5, porteret fra Tauri-appen):
//! kundens valg rammer fakturalinjen, ikke den registrerede tid.

mod common;

use common::*;
use futures_lite::future::block_on;
use tt_core::afrunding::{ClientRounding, RoundingMethod};
use tt_data::*;

async fn draft_for(
    repo: &LocalRepo,
    rounding: Option<ClientRounding>,
    hours: &str,
) -> (Invoice, TimeEntry, Vec<InvoiceLine>) {
    let client = repo
        .create_client(NewClient {
            name: "Bageriet".into(),
            default_hourly_rate: Some(d("800")),
            ..Default::default()
        })
        .await
        .unwrap();
    if let Some(r) = rounding {
        repo.update_client(
            &client.id,
            ClientPatch {
                rounding: Some(r),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    }
    let e = repo
        .create_entry(NewTimeEntry {
            client_id: Some(client.id.clone()),
            description: "Webshop".into(),
            hours: d(hours),
            date: day(),
            ..Default::default()
        })
        .await
        .unwrap()
        .entry;
    let inv = repo
        .create_invoice_draft(NewInvoiceDraft {
            client_id: client.id,
            time_entry_ids: vec![e.id.clone()],
            ..Default::default()
        })
        .await
        .unwrap();
    let lines = repo.invoice_lines(&inv.id).await.unwrap();
    let entry = repo.get_entry(&e.id).await.unwrap();
    (inv, entry, lines)
}

#[test]
fn uden_afrunding_er_linjen_den_rå_tid() {
    let repo = local(&FakeClock::new());
    let (inv, _, lines) = block_on(draft_for(&repo, None, "1.1"));
    assert_eq!(lines[0].quantity, d("1.1"));
    assert_eq!(inv.amount, d("880"));
}

#[test]
fn kundens_afrunding_ramler_linjen_men_ikke_posten() {
    let repo = local(&FakeClock::new());
    let rule = ClientRounding::On {
        minutes: 15,
        method: RoundingMethod::Up,
    };
    let (inv, entry, lines) = block_on(draft_for(&repo, Some(rule), "1.1"));
    // 1,1 t = 66 min → 75 min = 1,25 t à 800 kr.
    assert_eq!(lines[0].quantity, d("1.25"));
    assert_eq!(lines[0].amount, d("1000"));
    assert_eq!(inv.amount, d("1000"));
    assert_eq!(entry.hours, d("1.1"), "den registrerede tid er uændret");
}

#[test]
fn afrundingens_retning_og_interval_foelges() {
    let down = ClientRounding::On {
        minutes: 30,
        method: RoundingMethod::Down,
    };
    let (_, _, lines) = block_on(draft_for(&local(&FakeClock::new()), Some(down), "1.9"));
    assert_eq!(lines[0].quantity, d("1.5"));
    let nearest = ClientRounding::On {
        minutes: 10,
        method: RoundingMethod::Nearest,
    };
    // 1,1 t = 66 min → nærmeste 10 min = 70 min.
    let (_, _, lines) = block_on(draft_for(&local(&FakeClock::new()), Some(nearest), "1.1"));
    assert_eq!(lines[0].quantity.round_dp(2), d("1.17"));
}

#[test]
fn bevidst_ingen_afrunding_og_arv_rammer_ikke_linjen() {
    for r in [ClientRounding::Off, ClientRounding::Inherit] {
        let (_, _, lines) = block_on(draft_for(&local(&FakeClock::new()), Some(r), "1.1"));
        assert_eq!(lines[0].quantity, d("1.1"), "{r:?}");
    }
}

#[test]
fn kundens_valg_gemmes_og_kan_aendres_og_ryddes() {
    let repo = local(&FakeClock::new());
    let rule = ClientRounding::On {
        minutes: 5,
        method: RoundingMethod::Nearest,
    };
    let c = block_on(repo.create_client(NewClient {
        name: "Ny".into(),
        rounding_enabled: Some(true),
        rounding_minutes: Some(5),
        rounding_method: Some("nearest".into()),
        ..Default::default()
    }))
    .unwrap();
    let read = |c: &Client| {
        ClientRounding::from_fields(
            c.rounding_enabled,
            c.rounding_minutes,
            c.rounding_method.as_deref(),
        )
    };
    assert_eq!(read(&c), rule);
    let c = block_on(repo.update_client(
        &c.id,
        ClientPatch {
            name: Some("Nyt navn".into()),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        read(&c),
        rule,
        "en rettelse af noget andet rører ikke afrundingen"
    );
    let c = block_on(repo.update_client(
        &c.id,
        ClientPatch {
            rounding: Some(ClientRounding::Inherit),
            ..Default::default()
        },
    ))
    .unwrap();
    assert_eq!(
        read(&block_on(repo.get_client(&c.id)).unwrap()),
        ClientRounding::Inherit
    );
}

/// Kladden for én post à 900 kr./t med reglen: (timer på linjen, beløb).
fn invoiced(minutes: i32, method: RoundingMethod, hours: &str) -> (rust_decimal::Decimal, rust_decimal::Decimal) {
    let repo = local(&FakeClock::new());
    let (mut inv, _, mut lines) = block_on(async {
        let c = repo
            .create_client(NewClient {
                name: "Bageriet".into(),
                default_hourly_rate: Some(d("900")),
                rounding_enabled: Some(true),
                rounding_minutes: Some(minutes),
                rounding_method: Some(method.as_str().into()),
                ..Default::default()
            })
            .await
            .unwrap();
        let e = repo
            .create_entry(NewTimeEntry {
                client_id: Some(c.id.clone()),
                description: "Webshop".into(),
                hours: d(hours),
                date: day(),
                ..Default::default()
            })
            .await
            .unwrap()
            .entry;
        let inv = repo
            .create_invoice_draft(NewInvoiceDraft {
                client_id: c.id,
                time_entry_ids: vec![e.id.clone()],
                ..Default::default()
            })
            .await
            .unwrap();
        let lines = repo.invoice_lines(&inv.id).await.unwrap();
        (inv, e, lines)
    });
    assert_eq!(std::mem::take(&mut inv.amount), lines[0].amount);
    let l = lines.remove(0);
    (l.quantity, l.amount)
}

/// Timer gemmes med to decimaler, så 10 min står som 0,17 t (10,2 min). Reglen
/// skal regne på de 10 minutter, ikke på 10,2, som web's `storedMinutes`.
#[test]
fn reglen_regner_paa_de_hele_minutter_posten_blev_gemt_fra() {
    use RoundingMethod::{Down, Nearest, Up};
    for (minutes, method, stored, hours, amount) in [
        (10, Up, "0.17", "0.17", "153"),
        (5, Up, "0.17", "0.17", "153"),
        (5, Down, "0.08", "0.08", "72"),
        (10, Down, "0.33", "0.33", "297"),
        (10, Nearest, "0.08", "0.17", "153"),
    ] {
        assert_eq!(invoiced(minutes, method, stored), (d(hours), d(amount)), "{minutes} {method:?} af {stored} t");
    }
}

/// Alle hele minutter 1-600 for alle intervaller og retninger mod de timer,
/// web 0.43.1 sætter på fakturalinjen (fixturen er web's egne tal).
#[test]
fn fakturatimerne_er_web_s_for_alle_hele_minutter() {
    let fx: serde_json::Value =
        serde_json::from_str(include_str!("../../tt-core/tests/parity/fixtures/rounding-rates.json")).unwrap();
    let cases = fx["wholeMinutes"].as_array().unwrap();
    assert_eq!(cases.len(), 15);
    let rules: [&dyn BusinessRules; 2] = [&CoreRules, &DefaultRules];
    for case in cases {
        let cfg = tt_data::rules::RoundingConfig {
            enabled: Some(true),
            minutes: Some(case["minutes"].as_i64().unwrap() as i32),
            method: Some(tt_data::rules::RoundingMethod::parse(case["method"].as_str().unwrap())),
        };
        for (i, want) in case["invoiced"].as_array().unwrap().iter().enumerate() {
            let stored = (rust_decimal::Decimal::from(i + 1) / rust_decimal::Decimal::from(60)).round_dp(2);
            for (r, rules) in rules.iter().enumerate() {
                let got = rules.round_hours(stored, Default::default(), cfg, Default::default());
                assert_eq!(got, d(want.as_str().unwrap()), "{} min, {cfg:?}, regel {r}", i + 1);
            }
        }
    }
}
