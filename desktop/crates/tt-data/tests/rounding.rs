//! Afrunding af fakturatid i lokal tilstand (issue #5, porteret fra Tauri-appen):
//! kundens valg rammer fakturalinjen, ikke den registrerede tid.

mod common;

use common::*;
use futures_lite::future::block_on;
use rust_decimal::Decimal;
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
fn invoiced(minutes: i32, method: RoundingMethod, hours: &str) -> (Decimal, Decimal) {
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
            let stored = (Decimal::from(i + 1) / Decimal::from(60)).round_dp(2);
            for (r, rules) in rules.iter().enumerate() {
                let got = rules.round_hours(stored, Default::default(), cfg, Default::default());
                assert_eq!(got, d(want.as_str().unwrap()), "{} min, {cfg:?}, regel {r}", i + 1);
            }
        }
    }
}

/// Ufaktureret beløb, rapport og kladde for poster à 0,25 t til 850,50 kr.
fn half_ore(entries: usize) -> (Decimal, Decimal, Invoice, Vec<InvoiceLine>) {
    let repo = local(&FakeClock::new());
    block_on(async {
        let client = repo
            .create_client(NewClient {
                name: "Bageriet".into(),
                default_hourly_rate: Some(d("850.50")),
                ..Default::default()
            })
            .await
            .unwrap();
        let mut ids = Vec::new();
        for _ in 0..entries {
            let e = repo
                .create_entry(NewTimeEntry {
                    client_id: Some(client.id.clone()),
                    description: "Webshop".into(),
                    hours: d("0.25"),
                    date: day(),
                    ..Default::default()
                })
                .await
                .unwrap();
            ids.push(e.entry.id);
        }
        let uninvoiced = repo.uninvoiced_summary().await.unwrap()[0].amount;
        let report = repo
            .report(ReportQuery {
                start_date: day(),
                end_date: day(),
                ..Default::default()
            })
            .await
            .unwrap();
        let inv = repo
            .create_invoice_draft(NewInvoiceDraft {
                client_id: client.id,
                time_entry_ids: ids,
                ..Default::default()
            })
            .await
            .unwrap();
        let lines = repo.invoice_lines(&inv.id).await.unwrap();
        (uninvoiced, report.total_amount, inv, lines)
    })
}

#[test]
fn en_halv_oere_rundes_vaek_fra_nul_som_i_web() {
    // 0,25 t × 850,50 kr. = 212,625 kr. (#120)
    let (uninvoiced, report, inv, lines) = half_ore(1);
    assert_eq!(lines[0].amount, d("212.63"));
    assert_eq!(inv.amount, d("212.63"));
    assert_eq!(uninvoiced, d("212.63"));
    assert_eq!(report, d("212.63"));
}

#[test]
fn beloeb_rundes_pr_post_saa_rapporten_er_lig_fakturaen() {
    // 2 × 212,63 = 425,26, ikke 2 × 212,625 = 425,25.
    let (uninvoiced, report, inv, _) = half_ore(2);
    assert_eq!(inv.amount, d("425.26"));
    assert_eq!(uninvoiced, d("425.26"));
    assert_eq!(report, d("425.26"));
}

#[test]
fn klippekortets_vaerdi_runder_en_halv_oere_vaek_fra_nul() {
    let repo = local(&FakeClock::new());
    block_on(async {
        let client = repo
            .create_client(NewClient {
                name: "Bageriet".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        let card = repo
            .create_klippekort(NewPrepaidPackage {
                name: "Kort".into(),
                client_id: client.id,
                total_hours: d("0.25"),
                hourly_rate: d("850.50"),
                purchase_date: "2026-10-26".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(card.total_value, d("212.63"));
        // 1,25 × 850,50 = 1.063,125 (den gamle regel gav 1.063,12)
        let card = repo
            .top_up_klippekort(&card.id, d("1"), None)
            .await
            .unwrap();
        assert_eq!(card.total_value, d("1063.13"));
        // 2,25 × 850,50 = 1.913,625
        let card = repo
            .update_klippekort(
                &card.id,
                PrepaidPackagePatch {
                    total_hours: Some(d("2.25")),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(card.total_value, d("1913.63"));
    });
}

/// `invoice_hours` lover de timer, kladden får: begge regner med samme regel.
#[test]
fn invoice_hours_er_kladdens_timer() {
    let repo = local(&FakeClock::new());
    let c = block_on(repo.create_client(NewClient {
        name: "Bageriet".into(),
        default_hourly_rate: Some(d("850.50")),
        rounding_enabled: Some(true),
        rounding_minutes: Some(15),
        rounding_method: Some("up".into()),
        ..Default::default()
    }))
    .unwrap();
    let entry = block_on(repo.create_entry(NewTimeEntry {
        client_id: Some(c.id.clone()),
        description: "Opkald".into(),
        hours: d("0.17"),
        date: day(),
        ..Default::default()
    }))
    .unwrap()
    .entry;
    let open = block_on(repo.uninvoiced_entries(&c.id)).unwrap();
    assert_eq!(block_on(repo.invoice_hours(&c.id, &open)).unwrap(), [d("0.25")]);

    let inv = block_on(repo.create_invoice_draft(NewInvoiceDraft {
        client_id: c.id,
        time_entry_ids: vec![entry.id],
        ..Default::default()
    }))
    .unwrap();
    assert_eq!(block_on(repo.invoice_lines(&inv.id)).unwrap()[0].quantity, d("0.25"));
    // 0,25 t à 850,50 = 212,625: et halvt øre rundes op som i web.
    assert_eq!(inv.amount, d("212.63"));
}

/// Cloud: web runder kun fakturatimerne, når kunden har "Brug afrunding på
/// fakturaer", og sender de timer med posterne. De må ikke afrundes igen her.
#[test]
fn cloud_bruger_de_timer_web_fakturerer() {
    use RoundingMethod::{Nearest, Up};
    for (on, minutes, method, hours, amount) in [
        (true, 15, Up, "0.25", "225"),
        (true, 10, Up, "0.17", "153"),
        (true, 60, Nearest, "0", "0"),
        (false, 15, Up, "0.17", "153"),
        (false, 60, Nearest, "0.17", "153"),
    ] {
        let case = format!("{minutes} {method:?}, valget: {on}");
        let (_mock, repo) = cloud(&FakeClock::new());
        let c = block_on(repo.create_client(NewClient {
            name: "Bageriet".into(),
            default_hourly_rate: Some(d("900")),
            rounding_enabled: Some(true),
            rounding_minutes: Some(minutes),
            rounding_method: Some(method.as_str().into()),
            round_invoice_hours: Some(on),
            ..Default::default()
        }))
        .unwrap();
        let e = block_on(repo.create_entry(NewTimeEntry {
            client_id: Some(c.id.clone()),
            description: "Opkald".into(),
            hours: d("0.17"),
            date: day(),
            ..Default::default()
        }))
        .unwrap()
        .entry;
        let open = block_on(repo.uninvoiced_entries(&c.id)).unwrap();
        assert_eq!(block_on(repo.invoice_hours(&c.id, &open)).unwrap(), [d(hours)], "{case}");
        let inv = block_on(repo.create_invoice_draft(NewInvoiceDraft {
            client_id: c.id,
            time_entry_ids: vec![e.id.clone()],
            ..Default::default()
        }))
        .unwrap();
        let line = block_on(repo.invoice_lines(&inv.id)).unwrap().remove(0);
        assert_eq!((line.quantity, line.amount, inv.amount), (d(hours), d(amount), d(amount)), "{case}");
    }
}

/// Beløb og klippekorttræk, en ældre version har gemt med den gamle afrunding,
/// står uændret, når databasen åbnes. Kun nye beløb følger den nye regel.
#[test]
fn gemte_beloeb_og_klippekorttraek_aendres_ikke_ved_opdatering() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("timetrack.db");
    let open = || LocalRepo::open(&path, device()).unwrap();
    let entry = |client: &str, package: Option<&String>| NewTimeEntry {
        client_id: Some(client.to_owned()),
        prepaid_package_id: package.cloned(),
        description: "Opkald".into(),
        hours: d("0.25"),
        date: day(),
        ..Default::default()
    };
    let repo = open();
    let new_client = |name: &str| {
        block_on(repo.create_client(NewClient {
            name: name.into(),
            default_hourly_rate: Some(d("850.50")),
            ..Default::default()
        }))
        .unwrap()
    };
    let (billed, prepaid) = (new_client("Faktura"), new_client("Klippekort"));
    let e = block_on(repo.create_entry(entry(&billed.id, None))).unwrap().entry;
    let inv = block_on(repo.create_invoice_draft(NewInvoiceDraft {
        client_id: billed.id,
        time_entry_ids: vec![e.id],
        ..Default::default()
    }))
    .unwrap();
    let card = block_on(repo.create_klippekort(NewPrepaidPackage {
        name: "Kort".into(),
        client_id: prepaid.id.clone(),
        total_hours: d("10"),
        hourly_rate: d("850.50"),
        purchase_date: "2026-10-26".into(),
        ..Default::default()
    }))
    .unwrap();
    block_on(repo.create_entry(entry(&prepaid.id, Some(&card.id)))).unwrap();
    let usage = |repo: &LocalRepo| -> Vec<(Decimal, Decimal)> {
        let list = repo.usage_history(&card.id).unwrap();
        list.iter().map(|u| (u.hours_used, u.value_used)).collect()
    };
    assert_eq!(usage(&repo), [(d("0.25"), d("212.63"))], "et nyt træk følger web");

    // Som 0.2.34 gemte dem: 212,625 kr. blev til 212,62 kr.
    repo.run_sync(|c| {
        c.execute_batch(
            "UPDATE invoices SET amount = '212.62';
             UPDATE invoice_lines SET amount = '212.62';
             UPDATE prepaid_usage SET value_used = '212.62';",
        )?;
        Ok(())
    })
    .unwrap();
    let read_card = |repo: &LocalRepo| block_on(repo.list_klippekort(None, true)).unwrap().remove(0);
    let saved_card = read_card(&repo);
    drop(repo);

    let repo = open();
    assert_eq!(block_on(repo.get_invoice(&inv.id)).unwrap().amount, d("212.62"));
    assert_eq!(block_on(repo.invoice_lines(&inv.id)).unwrap()[0].amount, d("212.62"));
    assert_eq!(usage(&repo), [(d("0.25"), d("212.62"))]);
    let card = read_card(&repo);
    assert_eq!(
        (card.used_hours, card.remaining_hours, card.total_value),
        (saved_card.used_hours, saved_card.remaining_hours, saved_card.total_value)
    );
    assert_eq!((card.used_hours, card.remaining_hours), (d("0.25"), d("9.75")));
}
