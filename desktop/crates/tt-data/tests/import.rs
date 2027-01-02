//! Lokal → cloud: alle entiteter uden tab (fixture med 1.200 poster),
//! dry-run uden skrivninger, og idempotens ved gentagelse.

mod common;

use common::*;
use futures_lite::future::block_on;
use tt_data::import::{
    EntityReport, ExportBundle, ServerImportError, ServerImportReport, ServerImportResult, dry_run, export_local, merge_results,
    server_batches,
};
use tt_data::*;

struct Fixture {
    entries: usize,
    total_hours: rust_decimal::Decimal,
    klippekort_remaining: rust_decimal::Decimal,
}

fn build(repo: &LocalRepo) -> Fixture {
    block_on(async {
        let mut clients = Vec::new();
        for (i, name) in ["Bageriet på hjørnet", "Ærø Cykler", "Østerbro Tandlæger"].iter().enumerate() {
            clients.push(
                repo.create_client(NewClient {
                    name: (*name).into(),
                    default_hourly_rate: Some(d(&format!("{}", 600 + i * 100))),
                    domains: if i == 0 { vec!["https://www.Bageriet.dk/kontakt".into()] } else { vec![] },
                    ..Default::default()
                })
                .await
                .unwrap(),
            );
        }
        let mut projects = Vec::new();
        for i in 0..6 {
            projects.push(
                repo.create_project(NewProject {
                    name: format!("Projekt {i}"),
                    client_id: Some(clients[i % 3].id.clone()),
                    url_patterns: vec![format!("github.com/kunde{i}/*")],
                    ..Default::default()
                })
                .await
                .unwrap(),
            );
        }
        repo.set_project_status(&projects[5].id, ProjectStatus::Completed).await.unwrap();
        let k = repo
            .create_klippekort(NewPrepaidPackage {
                name: "Supportkort".into(),
                client_id: clients[0].id.clone(),
                total_hours: d("40"),
                hourly_rate: d("650"),
                purchase_date: "2026-08-01".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        let task = repo
            .create_task(NewTask { title: "Ny forside".into(), project_id: Some(projects[0].id.clone()), ..Default::default() })
            .await
            .unwrap();
        // Et brugt og arkiveret kort (ingen poster trækker på det).
        let old = repo
            .create_klippekort(NewPrepaidPackage {
                name: "Gammelt kort".into(),
                client_id: clients[1].id.clone(),
                total_hours: d("10"),
                hourly_rate: d("600"),
                purchase_date: "2025-01-01".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        repo.archive_klippekort(&old.id).await.unwrap();
        let mut total = d("0");
        let mut invoice_entries = Vec::new();
        let n = 1200;
        for i in 0..n {
            let date = day() - chrono::Duration::days((i % 60) as i64);
            let hours = d(["0.25", "0.5", "1", "1.75", "2.5"][i % 5]);
            let start = date.and_hms_opt(8 + (i % 8) as u32, 0, 0).unwrap().and_utc();
            let timed = i % 3 != 0;
            let prepaid = i % 100 == 0 && i < 1000;
            let input = NewTimeEntry {
                project_id: if prepaid { None } else { Some(projects[i % 6].id.clone()) },
                client_id: prepaid.then(|| clients[0].id.clone()),
                prepaid_package_id: prepaid.then(|| k.id.clone()),
                task_id: (i % 50 == 0 && !prepaid).then(|| task.id.clone()),
                description: format!("Arbejde nr. {i}: æøå"),
                hours,
                date,
                start_time: timed.then_some(start),
                end_time: timed.then(|| start + chrono::Duration::minutes(15)),
                ..Default::default()
            };
            let e = repo.create_entry(input).await.unwrap();
            if i % 6 == 1 && invoice_entries.len() < 3 {
                invoice_entries.push(e.entry.id.clone());
            }
            total += hours;
        }
        let inv = repo
            .create_invoice_draft(NewInvoiceDraft {
                client_id: clients[1].id.clone(),
                time_entry_ids: invoice_entries,
                ..Default::default()
            })
            .await
            .unwrap();
        // En rettet linje: fakturaen følger linjerne, ikke timer × sats.
        let mut lines = repo.invoice_lines(&inv.id).await.unwrap();
        lines[0].description = "Rabat på første post".into();
        lines[0].unit_price = d("100");
        lines[0].amount = (lines[0].quantity * d("100")).round_dp(2);
        repo.save_invoice_lines(&inv.id, lines).await.unwrap();
        repo.send_invoice(&inv.id).await.unwrap();
        repo.archive_client(&clients[2].id).await.unwrap();
        repo.upsert_rule(MatchingRule {
            id: String::new(),
            kind: RuleKind::Repo,
            pattern: "git@github.com:bageriet/webshop.git".into(),
            project_id: Some(projects[0].id.clone()),
            client_id: None,
            source: RuleSource::Learned,
            confirmations: 5,
            not_work: false,
            updated_at: None,
        })
        .await
        .unwrap();
        // "Ikke arbejde" uden mål.
        repo.upsert_rule(MatchingRule {
            id: String::new(),
            kind: RuleKind::Domain,
            pattern: "netbank.dk".into(),
            project_id: None,
            client_id: None,
            source: RuleSource::User,
            confirmations: 0,
            not_work: true,
            updated_at: None,
        })
        .await
        .unwrap();
        let remaining = repo.list_klippekort(None, true).await.unwrap().iter().find(|p| p.id == k.id).unwrap().remaining_hours;
        Fixture { entries: n, total_hours: total, klippekort_remaining: remaining }
    })
}

#[test]
fn imports_everything_once_without_loss() {
    let clock = FakeClock::new();
    let local = local(&clock);
    let fx = build(&local);
    let bundle = export_local(&local, "dev-test", clock.now()).unwrap();
    assert_eq!(bundle.time_entries.len(), fx.entries);

    // Lokal dry-run: hvad der flyttes, uden netværk.
    let report = dry_run(&bundle);
    assert!(report.can_import(), "{:?}", report.errors);
    assert_eq!(report.counts.clients, 3);
    assert_eq!(report.counts.projects, 6);
    assert_eq!(report.counts.klippekort, 2);
    assert_eq!(report.counts.tasks, 1);
    assert_eq!(report.counts.time_entries, 1200);
    assert_eq!(report.counts.invoices, 1);
    assert_eq!(report.counts.rules, 2, "projekt-mønstre følger projekterne");
    assert_eq!(report.total_hours, fx.total_hours);
    assert!(report.warnings.iter().any(|w| w.contains("Fakturanumre")));

    // Serverens dry-run skriver intet.
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_registered(true);
    // Alt kommer med: også opgaver, regler (også "ikke arbejde"),
    // fakturalinjer og arkiverede klippekort.
    let expected = report.counts;
    let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
    assert!(dry.dry_run);
    assert_eq!(dry.created, expected, "{:?}", dry.errors);
    assert!(dry.errors.is_empty(), "{:?}", dry.errors);
    assert!(dry.warnings.iter().all(|w| !w.contains("opgaver") && !w.contains("klippekort")), "{:?}", dry.warnings);
    // Web's form: top-level lister med localId (højst 64 tegn) og data.
    // Fakturaen sendes med sine 3 poster (ved dry-run kender et kald kun
    // sine egne id'er), resten i bidder á 500: 1 + 3 kald.
    assert_eq!(import_calls(&mock).len(), 4);
    let sent = mock.last_input("extension.import.run").unwrap();
    assert!(sent.get("bundle").is_none());
    assert_eq!(sent["clients"].as_array().unwrap().len(), 3);
    assert_eq!(sent["entries"].as_array().unwrap().len(), 197);
    assert!(sent["invoices"].as_array().unwrap().is_empty());
    let e0 = &sent["entries"][0];
    assert!(e0["localId"].as_str().unwrap().len() <= 64);
    assert!(e0["data"]["hours"].is_number());
    assert!(e0["data"].get("clientEntryId").is_none(), "web afleder nøglen selv");
    assert_eq!(sent["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(sent["rules"].as_array().unwrap().len(), 2);
    // Arkiveringen sendes kun i sidste kald (efter alle poster).
    let calls = import_calls(&mock);
    let archived_in = |c: &serde_json::Value| c["prepaidPackages"].as_array().unwrap().iter().any(|p| p["isArchived"] == true);
    assert!(!archived_in(&calls[0]) && archived_in(calls.last().unwrap()));
    // Fakturaen har sine linjer med, med lokale post-referencer.
    let inv_call = calls.iter().find(|c| !c["invoices"].as_array().unwrap().is_empty()).unwrap();
    let lines = inv_call["invoices"][0]["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 3);
    assert!(lines.iter().all(|l| l["entryLocalId"].is_string() && l["amount"].is_string()));
    assert!(block_on(mock.repo().list_entries(EntryFilter::default())).unwrap().is_empty());

    // Rigtig import.
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!(done.created, expected, "{:?}", done.errors);
    assert_eq!(done.skipped.total(), 0);

    // Alt er på serveren, læst gennem CloudRepo.
    let server_entries = block_on(cloud.list_entries(EntryFilter::default())).unwrap();
    assert_eq!(server_entries.len(), 1200);
    let hours: rust_decimal::Decimal = server_entries.iter().map(|e| e.hours).sum();
    assert_eq!(hours, fx.total_hours);
    let mut descs: Vec<_> = server_entries.iter().filter_map(|e| e.description.clone()).collect();
    descs.sort();
    descs.dedup();
    assert_eq!(descs.len(), 1200, "hver post præcis én gang");
    assert_eq!(server_entries.iter().filter(|e| e.has_time_range()).count(), 800);
    assert_eq!(block_on(cloud.list_clients(true)).unwrap().len(), 3);
    assert_eq!(block_on(cloud.list_clients(false)).unwrap().len(), 2, "arkiveret kunde forbliver arkiveret");
    let projects = block_on(cloud.list_projects(true)).unwrap();
    assert_eq!(projects.len(), 6);
    assert_eq!(projects.iter().filter(|p| p.status == ProjectStatus::Completed).count(), 1);
    let k = block_on(cloud.list_klippekort(None, true)).unwrap();
    let support = k.iter().find(|p| p.name == "Supportkort").unwrap();
    assert_eq!(support.remaining_hours, fx.klippekort_remaining, "saldoen er den samme efter træk");
    let old = k.iter().find(|p| p.name == "Gammelt kort").unwrap();
    assert_eq!(old.is_archived, Some(true), "arkiveret kort forbliver arkiveret");
    let invoices = block_on(cloud.list_invoices()).unwrap();
    assert_eq!(invoices.len(), 1);
    assert_eq!(invoices[0].status, InvoiceStatus::Sent);
    let local_lines = block_on(local.invoice_lines(&bundle.invoices[0].item.invoice.id)).unwrap();
    let server_lines = block_on(cloud.invoice_lines(&invoices[0].id)).unwrap();
    let shape = |ls: &[InvoiceLine]| ls.iter().map(|l| (l.description.clone(), l.amount)).collect::<Vec<_>>();
    assert_eq!(shape(&server_lines), shape(&local_lines), "linjerne er de samme");
    assert_eq!(invoices[0].amount, local_lines.iter().map(|l| l.amount).sum::<rust_decimal::Decimal>());
    let tasks = block_on(cloud.list_tasks(TaskFilter::default())).unwrap();
    assert_eq!(tasks.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(), ["Ny forside"]);
    assert_eq!(server_entries.iter().filter(|e| e.task_id.as_deref() == Some(tasks[0].id.as_str())).count(), bundle.time_entries.iter().filter(|k| k.item.task_id.is_some()).count(), "posterne har opgaven");
    let rules = block_on(cloud.matching_rules()).unwrap();
    assert_eq!(rules.iter().filter(|r| r.source != RuleSource::Project).count(), 2);
    assert!(rules.iter().any(|r| r.not_work && r.pattern == "netbank.dk" && r.project_id.is_none()));
    assert_eq!(rules.iter().filter(|r| r.source == RuleSource::Project).count(), 5, "aktive projekters mønstre");
    let bageriet = block_on(cloud.list_clients(true)).unwrap().into_iter().find(|c| c.name == "Bageriet på hjørnet").unwrap();
    assert_eq!(bageriet.domains, ["bageriet.dk"], "kundens domæner følger med");

    // Et gentaget (fx afbrudt) import opretter intet nyt.
    let again = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!(again.created.total(), 0);
    assert_eq!(again.skipped, expected);
    assert_eq!(block_on(mock.repo().list_entries(EntryFilter::default())).unwrap().len(), 1200);
}

#[test]
fn billed_entries_without_an_imported_invoice_stay_billed() {
    let clock = FakeClock::new();
    let local = local(&clock);
    let c = block_on(local.create_client(NewClient { name: "Kunde".into(), ..Default::default() })).unwrap();
    for desc in ["Faktureret andetsteds", "Åben"] {
        block_on(local.create_entry(NewTimeEntry {
            client_id: Some(c.id.clone()),
            description: desc.into(),
            hours: d("1"),
            date: day(),
            ..Default::default()
        }))
        .unwrap();
    }
    let mut bundle = export_local(&local, "dev-test", clock.now()).unwrap();
    // Fx på en kreditnota, der ikke importeres, eller markeret manuelt.
    let billed = bundle.time_entries.iter_mut().find(|k| k.item.description.as_deref() == Some("Faktureret andetsteds")).unwrap();
    billed.item.is_billed = Some(true);
    let (mock, cloud) = common::cloud(&clock);
    block_on(cloud.import_bundle(&bundle, false)).unwrap();
    let sent = mock.last_input("extension.import.run").unwrap();
    let flags: Vec<Option<bool>> = sent["entries"].as_array().unwrap().iter().map(|e| e["data"]["isBilled"].as_bool()).collect();
    assert_eq!(flags.iter().filter(|f| **f == Some(true)).count(), 1);
    let open = block_on(cloud.uninvoiced_entries(&block_on(cloud.list_clients(false)).unwrap()[0].id)).unwrap();
    assert_eq!(open.iter().map(|e| e.description.as_deref().unwrap_or("")).collect::<Vec<_>>(), ["Åben"], "den fakturerede er ikke åben i web");
}

#[test]
fn broken_references_stop_the_import() {
    let clock = FakeClock::new();
    let local = local(&clock);
    let c = block_on(local.create_client(NewClient { name: "A".into(), ..Default::default() })).unwrap();
    block_on(local.create_entry(NewTimeEntry {
        client_id: Some(c.id.clone()),
        description: "x".into(),
        hours: d("1"),
        date: day(),
        ..Default::default()
    }))
    .unwrap();
    let mut bundle = export_local(&local, "dev-test", clock.now()).unwrap();
    bundle.clients.clear();
    let report = dry_run(&bundle);
    assert!(!report.can_import());
    let (mock, cloud) = common::cloud(&clock);
    assert!(matches!(block_on(cloud.import_bundle(&bundle, false)), Err(DataError::Validation(_))));
    assert_eq!(mock.calls("extension.import.run"), 0);
}

/// Én gyldig række af hver slags, som testene nedenfor bryder eller kopierer.
fn small_bundle() -> ExportBundle {
    let clock = FakeClock::new();
    let local = local(&clock);
    block_on(async {
        let c = local
            .create_client(NewClient { name: "Bageriet".into(), default_hourly_rate: Some(d("600")), ..Default::default() })
            .await
            .unwrap();
        let p = local
            .create_project(NewProject { name: "Webshop".into(), client_id: Some(c.id.clone()), ..Default::default() })
            .await
            .unwrap();
        local
            .create_klippekort(NewPrepaidPackage {
                name: "Supportkort".into(),
                client_id: c.id.clone(),
                total_hours: d("10"),
                hourly_rate: d("600"),
                purchase_date: "2026-08-01".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        local
            .create_task(NewTask { title: "Ny forside".into(), project_id: Some(p.id.clone()), ..Default::default() })
            .await
            .unwrap();
        local
            .upsert_rule(MatchingRule {
                id: String::new(),
                kind: RuleKind::Domain,
                pattern: "bageriet.dk".into(),
                project_id: Some(p.id.clone()),
                client_id: None,
                source: RuleSource::User,
                confirmations: 0,
                not_work: false,
                updated_at: None,
            })
            .await
            .unwrap();
        let e = local
            .create_entry(NewTimeEntry {
                project_id: Some(p.id),
                description: "Design".into(),
                hours: d("1.5"),
                date: day(),
                ..Default::default()
            })
            .await
            .unwrap();
        local
            .create_invoice_draft(NewInvoiceDraft { client_id: c.id, time_entry_ids: vec![e.entry.id], ..Default::default() })
            .await
            .unwrap();
    });
    export_local(&local, "dev-test", clock.now()).unwrap()
}

/// Kundens afrundingsvalg følger med: "ingen" skal sendes, ellers arver kunden
/// brugerens afrunding i web. Kun arv udelades.
#[test]
fn client_rounding_choice_is_exported() {
    use serde_json::{Value, json};
    use tt_core::afrunding::{ClientRounding, RoundingMethod};
    let on = ClientRounding::On { minutes: 30, method: RoundingMethod::Down };
    for (rounding, want) in [
        (ClientRounding::Off, [json!(false), Value::Null, Value::Null]),
        (on, [json!(true), json!(30), json!("down")]),
        (ClientRounding::Inherit, [Value::Null, Value::Null, Value::Null]),
    ] {
        let mut bundle = small_bundle();
        let c = &mut bundle.clients[0].item;
        let (enabled, minutes, method) = rounding.to_fields();
        (c.rounding_enabled, c.rounding_minutes, c.rounding_method) = (enabled, minutes, method.map(Into::into));
        let batches = serde_json::to_value(server_batches(&bundle, false).unwrap()).unwrap();
        let data = &batches[0]["clients"][0]["data"];
        assert_eq!(data["name"], "Bageriet");
        let got = ["roundingEnabled", "roundingMinutes", "roundingMethod"].map(|k| data[k].clone());
        assert_eq!(got, want, "{rounding:?}");
        // Uden flaget runder web ikke fakturaen, som den lokale app gjorde.
        let flag = if rounding == on { json!(true) } else { Value::Null };
        assert_eq!(data["roundInvoiceHours"], flag, "{rounding:?}");
    }
}

/// Hver slags ødelagt reference stopper importen for sig og siger hvor.
#[test]
fn each_broken_reference_is_named_and_stops_the_import() {
    let missing = || Some("findes-ikke".to_owned());
    type Break = Box<dyn Fn(&mut ExportBundle)>;
    let cases: Vec<(&str, Break)> = vec![
        ("Projektet \"Webshop\"", Box::new(move |b| b.projects[0].item.client_id = missing())),
        ("Klippekortet \"Supportkort\"", Box::new(|b| b.klippekort[0].item.client_id = "findes-ikke".into())),
        ("Opgaven \"Ny forside\"", Box::new(move |b| b.tasks[0].item.project_id = missing())),
        ("Opgaven \"Ny forside\"", Box::new(move |b| b.tasks[0].item.client_id = missing())),
        ("Reglen \"bageriet.dk\"", Box::new(move |b| b.rules[0].item.project_id = missing())),
        ("Reglen \"bageriet.dk\"", Box::new(move |b| b.rules[0].item.client_id = missing())),
        ("Posten \"Design\"", Box::new(move |b| b.time_entries[0].item.project_id = missing())),
        ("Posten \"Design\"", Box::new(move |b| b.time_entries[0].item.prepaid_package_id = missing())),
        ("Posten \"Design\"", Box::new(move |b| b.time_entries[0].item.task_id = missing())),
        ("En linje på faktura", Box::new(move |b| b.invoices[0].item.lines[0].time_entry_id = missing())),
        ("mangler beskrivelse", Box::new(|b| b.time_entries[0].item.description = Some("  ".into()))),
        ("Ukendt eksportformat", Box::new(|b| b.version += 1)),
    ];
    let valid = small_bundle();
    assert_eq!(dry_run(&valid).errors, Vec::<String>::new());
    for (n, (expected, break_it)) in cases.iter().enumerate() {
        let mut bundle = valid.clone();
        break_it(&mut bundle);
        let report = dry_run(&bundle);
        assert_eq!(report.errors.len(), 1, "sag {n} ({expected}): {:?}", report.errors);
        assert!(report.errors[0].contains(expected), "sag {n} ({expected}): {:?}", report.errors);
        assert!(!report.can_import());
    }
}

/// Tallene, brugeren godkender importen på.
#[test]
fn dry_run_reports_hours_period_and_warnings() {
    let mut bundle = small_bundle();
    let template = bundle.time_entries[0].clone();
    let clients = bundle.clients[0].clone();
    // (timer, dage før, faktureret, har mål)
    for (i, (hours, back, billed, target)) in
        [("24", 40, true, true), ("24.25", 3, false, true), ("2", 10, false, false), ("4", 1, false, false)].into_iter().enumerate()
    {
        let mut k = template.clone();
        k.item.id = format!("ekstra-{i}");
        k.item.hours = d(hours);
        k.item.date = day() - chrono::Duration::days(back);
        k.item.is_billed = Some(billed);
        if !target {
            k.item.project_id = None;
            k.item.client_id = None;
        }
        bundle.time_entries.push(k);
    }
    let mut twin = clients;
    twin.item.id = "tvilling".into();
    twin.item.name = " BAGERIET ".into();
    bundle.clients.push(twin);

    let r = dry_run(&bundle);
    assert_eq!(r.errors, Vec::<String>::new());
    assert_eq!(r.total_hours, d("55.75"));
    assert_eq!(r.billed_hours, d("25.5"), "1,5 på kladden + 24");
    assert_eq!(r.first_date, Some(day() - chrono::Duration::days(40)));
    assert_eq!(r.last_date, Some(day()));
    assert_eq!(
        r.warnings,
        [
            "2 kunder hedder \"bageriet\". De importeres hver for sig",
            "2 poster har hverken kunde eller projekt",
            "1 poster er længere end 24 timer",
        ],
        "præcis 24 timer er ikke for langt, og en kladde får ikke nyt nummer"
    );
}

/// Tre fakturaer á 200 poster, en kreditnota og 501 løse poster: en faktura
/// må aldrig komme i et andet kald end sine poster, og ingen post må mangle
/// eller sendes to gange.
#[test]
fn invoices_travel_with_their_entries_and_no_entry_is_lost_or_doubled() {
    let mut bundle = small_bundle();
    let entry = bundle.time_entries.remove(0);
    let invoice = bundle.invoices.remove(0);
    let add_entry = |b: &mut ExportBundle, id: String, billed: bool| {
        let mut k = entry.clone();
        k.item.id = id;
        k.item.is_billed = Some(billed);
        b.time_entries.push(k);
    };
    for (name, n, amount) in [("a", 200, "2.01"), ("b", 200, "2.01"), ("c", 200, "2.01"), ("kredit", 1, "-600")] {
        let mut k = invoice.clone();
        k.item.invoice.id = name.into();
        // Beløbet på fakturaen er forældet; linjernes sum gælder.
        k.item.invoice.amount = d(if name == "kredit" { "-600" } else { "1" });
        k.item.lines = (0..n)
            .map(|i| {
                add_entry(&mut bundle, format!("{name}-{i}"), true);
                InvoiceLine { time_entry_id: Some(format!("{name}-{i}")), amount: d(amount), ..invoice.item.lines[0].clone() }
            })
            .collect();
        bundle.invoices.push(k);
    }
    for i in 0..501 {
        add_entry(&mut bundle, format!("fri-{i}"), false);
    }

    let calls = server_batches(&bundle, false).unwrap();
    let ids = |v: &serde_json::Value, key: &str| -> Vec<String> {
        v.as_array().unwrap().iter().map(|x| x[key].as_str().unwrap().to_owned()).collect()
    };
    // a+b (400), c (200), så 502 resterende: 500 + 2.
    assert_eq!(calls.iter().map(|c| c["entries"].as_array().unwrap().len()).collect::<Vec<_>>(), [400, 200, 500, 2]);
    assert_eq!(calls.iter().map(|c| ids(&c["invoices"], "localId")).collect::<Vec<_>>(), [vec!["a", "b"], vec!["c"], vec![], vec![]]);
    let mut sent = Vec::new();
    for call in &calls {
        let here = ids(&call["entries"], "localId");
        for inv in call["invoices"].as_array().unwrap() {
            let refs = inv["entryLocalIds"].as_array().unwrap();
            assert_eq!(refs.len(), 200);
            assert!(refs.iter().all(|r| here.iter().any(|h| h == r)), "{}: post i et andet kald", inv["localId"]);
            assert_eq!(inv["data"]["amount"], "402.00", "200 linjer á 2,01");
        }
        sent.extend(here);
    }
    sent.sort();
    let mut expected: Vec<String> = bundle.time_entries.iter().map(|k| k.item.id.clone()).collect();
    expected.sort();
    assert_eq!(sent, expected);
    // Kreditnotaens post kan ikke faktureres igen i web.
    let marked: Vec<&serde_json::Value> =
        calls.iter().flat_map(|c| c["entries"].as_array().unwrap()).filter(|e| e["data"]["isBilled"] == true).collect();
    assert_eq!(marked.iter().map(|e| e["localId"].as_str().unwrap()).collect::<Vec<_>>(), ["kredit-0"]);
}

/// Resultatet over flere kald: grunddata tælles én gang, poster og fakturaer
/// lægges sammen, og samme fejl fra to kald vises én gang.
#[test]
fn merged_result_counts_each_row_once() {
    let mut bundle = small_bundle();
    bundle.invoices[0].item.invoice.amount = d("0");
    bundle.rules[0].item.project_id = None;
    let report = |created, existing, failed| EntityReport { total: created + existing + failed, created, existing, failed };
    let error = |entity: &str| ServerImportError { entity: entity.into(), local_id: "x".into(), message: "Planens grænse".into(), upgrade_url: None };
    let call = |clients, entries, invoices, errors| ServerImportResult {
        report: ServerImportReport { clients, entries, invoices, ..Default::default() },
        errors,
        ..Default::default()
    };
    let r = merge_results(
        &bundle,
        false,
        &[
            call(report(3, 1, 1), report(400, 5, 2), report(2, 0, 0), vec![error("client")]),
            call(report(0, 4, 1), report(90, 0, 7), report(1, 0, 1), vec![error("client"), error("entry")]),
        ],
    );
    assert_eq!((r.created.clients, r.skipped.clients, r.failed.clients), (3, 1, 1), "kun første kald");
    assert_eq!((r.created.time_entries, r.skipped.time_entries, r.failed.time_entries), (490, 5, 9));
    assert_eq!((r.created.invoices, r.failed.invoices), (3, 1));
    assert_eq!(r.errors, ["client x: Planens grænse", "entry x: Planens grænse"]);
    assert_eq!(
        r.warnings,
        [
            "1 regler uden kunde eller projekt kommer ikke med",
        ]
    );
}

/// Planens kundeloft: web's link kommer med i rapporten, også ved prøven.
/// Uden feltet (ældre server) eller med et fremmed link er der intet.
#[test]
fn plan_limit_link_reaches_the_report() {
    let clock = FakeClock::new();
    let local = local(&clock);
    build(&local);
    let bundle = export_local(&local, "dev-test", clock.now()).unwrap();
    let (mock, cloud) = common::cloud(&clock);
    mock.set_client_limit(Some(1));
    let link = format!("{}/dashboard/settings/subscription", mock.base_url().replace("http://", "https://"));
    for (sent, shown) in [
        (None, None),
        (Some("https://evil.example/betal"), None),
        (Some(link.as_str()), Some(link.as_str())),
    ] {
        mock.set_upgrade_url(sent);
        let r = block_on(cloud.import_bundle(&bundle, true)).unwrap();
        assert!(r.failed.clients > 0, "{r:?}");
        assert!(r.errors.iter().any(|e| e.contains("højst 5 aktive kunder")), "{:?}", r.errors);
        assert_eq!(r.upgrade_url.as_deref(), shown);
    }
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!(done.upgrade_url.as_deref(), Some(link.as_str()));
    // Ingen grænse ramt: intet link.
    mock.set_client_limit(None);
    let again = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((again.failed.total(), again.upgrade_url), (0, None));
}

type Case<'a> = (&'a str, InvoiceStatus, Option<&'a str>, Option<&'a str>, bool);

/// `small_bundle` med én faktura pr. (nummer, status, sats, moms, usikker),
/// hver med sin egen post.
fn with_invoices(list: &[Case]) -> ExportBundle {
    let mut bundle = small_bundle();
    let first = bundle.invoices[0].clone();
    let entry = bundle.time_entries[0].clone();
    bundle.invoices.clear();
    bundle.time_entries.clear();
    for (number, status, rate, vat, check) in list {
        let mut e = entry.clone();
        e.item.id = format!("post-{number}");
        e.item.client_entry_id = Some(e.item.id.clone());
        e.item.description = Some(format!("Arbejde {number}"));
        e.item.is_billed = Some(false);
        e.item.invoice_id = Some(format!("id-{number}"));
        let mut i = first.clone();
        i.item.invoice.id = format!("id-{number}");
        i.item.invoice.invoice_number = (*number).into();
        i.item.invoice.status = *status;
        i.item.invoice.amount = d("1000");
        i.item.invoice.vat_rate = rate.map(d);
        i.item.invoice.vat_amount = vat.map(d);
        i.item.check = *check;
        i.item.lines.truncate(1);
        i.item.lines[0].quantity = d("1");
        i.item.lines[0].unit_price = d("1000");
        i.item.lines[0].amount = d("1000");
        i.item.lines[0].time_entry_id = Some(e.item.id.clone());
        bundle.time_entries.push(e);
        bundle.invoices.push(i);
    }
    bundle
}

/// Importens kald uden det første, der kun spørger efter fakturaer fra en
/// tidligere import.
fn import_calls(mock: &tt_data::mock::MockWeb) -> Vec<serde_json::Value> {
    let mut calls = mock.inputs("extension.import.run");
    calls.retain(|c| !c["clients"].as_array().unwrap().is_empty());
    calls
}

/// Numrene på de fakturaer, der er sendt, og de poster, der er sendt som
/// faktureret uden en faktura.
fn sent_and_billed(mock: &tt_data::mock::MockWeb) -> (Vec<String>, Vec<String>) {
    let (mut sent, mut billed) = (vec![], vec![]);
    for call in import_calls(mock) {
        for i in call["invoices"].as_array().unwrap() {
            sent.push(i["invoiceNumber"].as_str().unwrap().to_owned());
        }
        for e in call["entries"].as_array().unwrap() {
            if e["data"]["isBilled"] == true {
                assert_eq!(e["data"]["isBillable"], false, "web ser bort fra isBilled");
                billed.push(e["localId"].as_str().unwrap().trim_start_matches("post-").to_owned());
            }
        }
    }
    sent.sort();
    sent.dedup();
    billed.sort();
    billed.dedup();
    (sent, billed)
}

/// En sendt eller betalt faktura må ikke stå i web med en anden total end i
/// appen. Den bliver i appen, og dens timer kan ikke faktureres igen.
#[test]
fn issued_invoice_goes_to_web_only_with_the_same_total() {
    use InvoiceStatus::{Draft, Paid, Sent};
    let all = [
        ("F-1", Sent, None, None, false),
        ("F-2", Paid, Some("25"), Some("250"), false),
        ("F-3", Sent, Some("0"), Some("0"), false),
        ("F-4", Paid, Some("12.5"), Some("125"), false),
        // Et øre til forskel: totalen er ikke den samme.
        ("F-5", Sent, Some("25"), Some("250.01"), false),
        ("F-6", Sent, Some("25"), Some("250"), true),
        ("K-7", Draft, Some("0"), None, false),
    ];
    for (registered, want_sent, want_kept) in [
        (true, vec!["F-1", "F-2", "K-7"], vec!["F-3", "F-4", "F-5", "F-6"]),
        // En ny konto uden CVR er ikke momsregistreret.
        (false, vec!["F-3", "K-7"], vec!["F-1", "F-2", "F-4", "F-5", "F-6"]),
    ] {
        let clock = FakeClock::new();
        let bundle = with_invoices(&all);
        let (mock, cloud) = common::cloud(&clock);
        mock.set_vat_registered(registered);
        let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
        assert_eq!(mock.calls("extension.invoices.totals"), 0);
        assert_eq!(sent_and_billed(&mock), (want_sent.iter().map(|s| s.to_string()).collect(), want_kept.iter().map(|s| s.to_string()).collect()));
        let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
        assert!(done.errors.is_empty(), "{:?}", done.errors);
        assert_eq!((done.created.invoices, done.kept), (want_sent.len(), want_kept.len()));
        assert_eq!(done.warnings, dry.warnings, "prøven siger det samme som importen");
        let text = done.warnings.join("\n");
        for n in want_kept.iter().filter(|n| **n != "F-6") {
            assert!(text.contains(&format!("{n} (")), "{n}: {text}");
        }
        assert_eq!(text.contains("Jeg er momsregistreret"), !registered, "{text}");
        assert!(text.contains("kan ikke flyttes senere"), "{text}");
        assert_eq!(text.contains("K-7"), registered, "kladden får en anden moms: {text}");
        assert!(text.contains(&format!("{} registrering", want_kept.len())) && text.contains("ikke-fakturerbare i web"), "{text}");
        assert!(dry_run(&bundle).warnings.iter().any(|w| w.contains("skal tjekkes: F-6.")));
        // Alt, der står i web, har appens total.
        for i in block_on(cloud.list_invoices()).unwrap().iter().filter(|i| i.status != Draft) {
            let total = block_on(cloud.invoice_totals(&i.id)).unwrap().total;
            assert_eq!(total, if registered { d("1250") } else { d("1000") });
        }
        let client = &block_on(cloud.list_clients(false)).unwrap()[0].id;
        assert!(block_on(cloud.uninvoiced_entries(client)).unwrap().is_empty(), "ingen timer kan faktureres igen");
    }
}

/// Regner web alligevel anderledes, stopper importen efter den første faktura
/// og siger begge beløb. Resten bliver i appen.
#[test]
fn import_stops_after_the_first_wrong_total() {
    use InvoiceStatus::Sent;
    let clock = FakeClock::new();
    let bundle = with_invoices(&["F-1", "F-2", "F-3"].map(|n| (n, Sent, Some("25"), Some("250"), false)));
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_claimed(true);
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!(sent_and_billed(&mock), (vec!["F-1".into()], vec!["F-1".into(), "F-2".into(), "F-3".into()]));
    assert_eq!(done.errors, ["Faktura F-1 står i web med 1000,00 kr., men er på 1250,00 kr. i appen. Ret den i web"]);
    let text = done.warnings.join("\n");
    assert!(text.contains("F-2 (1250,00 kr.), F-3 (1250,00 kr.)") && !text.contains("F-1"), "{text}");
    let client = &block_on(cloud.list_clients(false)).unwrap()[0].id;
    assert!(block_on(cloud.uninvoiced_entries(client)).unwrap().is_empty());
}

/// Svarer web med en fejl på momsen, er intet sendt, og næste forsøg virker.
#[test]
fn failing_vat_lookup_stops_before_anything_is_sent() {
    let clock = FakeClock::new();
    let bundle = with_invoices(&[("F-1", InvoiceStatus::Sent, None, None, false)]);
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_registered(true);
    for code in ["INTERNAL_SERVER_ERROR", "TOO_MANY_REQUESTS"] {
        mock.fail_next("extension.company.get", code, 1);
        assert!(block_on(cloud.import_bundle(&bundle, false)).is_err(), "{code}");
        assert_eq!(mock.calls("extension.import.run"), 0, "{code}");
    }
    assert_eq!(block_on(cloud.import_bundle(&bundle, false)).unwrap().created.invoices, 1);
}

/// Forbindelsen dør, efter den første faktura er gemt, men før totalen er
/// sammenlignet. Næste forsøg laver ingen dublet og sammenligner den.
#[test]
fn import_resumes_with_the_comparison() {
    use InvoiceStatus::Sent;
    for (right, code) in [(true, "INTERNAL_SERVER_ERROR"), (true, "TOO_MANY_REQUESTS"), (false, "TOO_MANY_REQUESTS")] {
        let clock = FakeClock::new();
        let bundle = with_invoices(&["F-1", "F-2"].map(|n| (n, Sent, Some("25"), Some("250"), false)));
        let (mock, cloud) = common::cloud(&clock);
        if right { mock.set_vat_registered(true) } else { mock.set_vat_claimed(true) }
        mock.fail_next("extension.invoices.totals", code, 1);
        assert!(block_on(cloud.import_bundle(&bundle, false)).is_err());
        assert_eq!(sent_and_billed(&mock), (vec!["F-1".into()], vec![]), "kun den første er sendt");
        let again = block_on(cloud.import_bundle(&bundle, false)).unwrap();
        let in_web = block_on(cloud.list_invoices()).unwrap();
        // F-1 er fra et tidligere forsøg og stopper ikke F-2, som sendes alene.
        assert_eq!(in_web.len(), 2, "ingen dublet");
        assert_eq!(again.warnings.join("\n").contains("tidligere import og står allerede i web: F-1 ("), !right);
        assert_eq!(again.errors.len(), usize::from(!right), "{:?}", again.errors);
        let client = &block_on(cloud.list_clients(false)).unwrap()[0].id;
        assert!(block_on(cloud.uninvoiced_entries(client)).unwrap().is_empty());
    }
}

/// Afviser web den første faktura, sendes den næste også alene. Først når én
/// er sammenlignet, sendes resten samlet.
#[test]
fn invoices_go_one_by_one_until_one_is_compared() {
    use InvoiceStatus::Sent;
    let clock = FakeClock::new();
    let mut bundle = with_invoices(&["F-1", "F-2", "F-3", "F-4", "F-5"].map(|n| (n, Sent, None, None, false)));
    // Web tager ikke imod en faktura uden poster.
    for k in &mut bundle.invoices[..2] {
        k.item.lines[0].time_entry_id = None;
    }
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_registered(true);
    let r = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((r.created.invoices, r.failed.invoices), (3, 2), "{:?}", r.errors);
    let sent: Vec<Vec<String>> = import_calls(&mock)
        .iter()
        .map(|c| c["invoices"].as_array().unwrap().iter().map(|i| i["invoiceNumber"].as_str().unwrap().to_owned()).collect())
        .collect();
    assert_eq!(sent, [vec!["F-1"], vec!["F-2"], vec!["F-3"], vec!["F-4", "F-5"], vec![]]);
}

/// En ældre server siger ikke, hvilken moms den bruger.
#[test]
fn unknown_vat_in_web_keeps_issued_invoices_in_the_app() {
    use InvoiceStatus::{Draft, Sent};
    let clock = FakeClock::new();
    let bundle = with_invoices(&[("F-1", Sent, None, None, false), ("K-2", Draft, None, None, false)]);
    let (mock, cloud) = common::cloud(&clock);
    mock.hide_procedure("extension.company.get");
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!(sent_and_billed(&mock), (vec!["K-2".into()], vec!["F-1".into()]));
    let text = done.warnings.join("\n");
    assert!(text.contains("F-1 (1250,00 kr.)") && text.contains("Disse kladder"), "{text}");
}

/// En faktura (`F-1`), en post, der hører til den, men ikke står på linjen, og
/// en post, brugeren selv har markeret som faktureret.
fn moved_before() -> ExportBundle {
    let mut bundle = with_invoices(&[("F-1", InvoiceStatus::Sent, Some("25"), Some("250"), false)]);
    for (id, invoice, day) in [("samlet", Some("id-F-1"), 3), ("selv", None, 4)] {
        let mut e = bundle.time_entries[0].clone();
        e.item.id = id.into();
        e.item.client_entry_id = Some(id.into());
        e.item.description = Some(id.into());
        e.item.invoice_id = invoice.map(str::to_owned);
        e.item.is_billed = Some(true);
        e.item.hours = d("1.5");
        e.item.date = chrono::NaiveDate::from_ymd_opt(2026, 2, day).unwrap();
        bundle.time_entries.push(e);
    }
    bundle
}

/// 0.2.35 sendte fakturaer med en anden total og fakturerede poster som
/// ufakturerede. Appen siger det og retter posterne, for importen ændrer
/// aldrig noget, web har i forvejen.
#[test]
fn time_from_an_earlier_import_cannot_be_billed_again() {
    let clock = FakeClock::new();
    let bundle = moved_before();
    let mut old = bundle.clone();
    old.time_entries.iter_mut().for_each(|e| e.item.is_billed = Some(false));
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_registered(true);
    block_on(cloud.import_bundle(&old, false)).unwrap();
    mock.set_vat_registered(false);
    let client = block_on(cloud.list_clients(false)).unwrap()[0].clone();
    let open = || block_on(cloud.uninvoiced_entries(&client.id)).unwrap();
    assert_eq!(open().len(), 2);

    let moved = "tidligere import og står allerede i web: F-1 (1250,00 kr. i appen, 1000,00 kr. i web)";
    let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
    let text = dry.warnings.join("\n");
    assert!(text.contains(moved) && !text.contains("flyttes ikke"), "{text}");
    assert!(text.contains("2 registreringer (3,00 timer) af dem ligger allerede i web"), "{text}");
    assert_eq!((dry.kept, dry.fixed, open().len()), (0, 2, 2), "prøven ændrer intet");

    // En fejl, der går over, stopper; web's klare nej nævnes med kunde og dato.
    mock.fail_next("extension.entries.update", "TOO_MANY_REQUESTS", 1);
    assert!(block_on(cloud.import_bundle(&bundle, false)).is_err());
    assert_eq!(open().len(), 2);
    mock.fail_next("extension.entries.update", "FORBIDDEN", 1);
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    let text = done.warnings.join("\n");
    let left = open();
    assert_eq!((left.len(), done.fixed), (1, 1));
    let place = format!("{} {}", client.name, left[0].date.format("%d.%m.%Y"));
    assert!(text.contains("1 registrering (1,50 timer) af dem lå allerede i web"), "{text}");
    assert!(text.contains("står som ufakturerede i web: ") && text.contains(&place), "{text}");

    let before = block_on(cloud.get_entry(&left[0].id)).unwrap();
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert!(open().is_empty());
    assert_eq!(done.fixed, 1);
    let after = block_on(cloud.get_entry(&left[0].id)).unwrap();
    assert_eq!(TimeEntry { is_billable: Some(false), updated_at: after.updated_at, notes: after.notes.clone(), ..before }, after, "kun ét felt er ændret");
    assert!(done.warnings.join("\n").contains(moved) && done.errors.is_empty(), "{:?}", done);
    // Et forsøg til retter intet, og prøven siger det på forhånd.
    assert_eq!(block_on(cloud.import_bundle(&bundle, true)).unwrap().fixed, 0);
    let updates = mock.calls("extension.entries.update");
    let again = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((again.created.total(), again.fixed, mock.calls("extension.entries.update")), (0, 0, updates));
    let text = again.warnings.join("\n");
    assert!(text.contains("2 registreringer (3,00 timer) er faktureret") && !text.contains("ufakturerede"), "{text}");
}

/// Brugerens valg i web vinder: en post, der er ændret dér, røres ikke, men
/// nævnes med kunde og dato.
#[test]
fn users_own_change_in_web_wins() {
    let clock = FakeClock::new();
    let bundle = moved_before();
    let mut old = bundle.clone();
    old.time_entries.iter_mut().for_each(|e| e.item.is_billed = Some(false));
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_registered(true);
    block_on(cloud.import_bundle(&old, false)).unwrap();
    let client = block_on(cloud.list_clients(false)).unwrap()[0].clone();
    let get = |text: &str| {
        let all = block_on(cloud.list_entries(EntryFilter::default())).unwrap();
        all.into_iter().find(|e| e.description.as_deref() == Some(text)).unwrap()
    };
    clock.advance_minutes(60);
    let own = TimeEntryPatch { hours: Some(d("2")), ..Default::default() };
    block_on(cloud.update_entry(&get("selv").id, own)).unwrap();
    let edited = get("selv");
    let r = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!(get("selv"), edited);
    assert_eq!(get("samlet").is_billable, Some(false));
    let text = r.warnings.join("\n");
    assert!(text.contains("1 registrering (1,50 timer) er faktureret i appen, men er ændret i web"), "{text}");
    assert!(text.contains(&format!("{} 04.02.2026", client.name)), "{text}");

    // Appen lukkede den, og brugeren slår "Fakturerbar" til igen.
    clock.advance_minutes(60);
    let on = TimeEntryPatch { is_billable: Some(true), ..Default::default() };
    block_on(cloud.update_entry(&get("samlet").id, on)).unwrap();
    let edited = get("samlet");
    for dry in [true, false] {
        let r = block_on(cloud.import_bundle(&bundle, dry)).unwrap();
        assert_eq!(get("samlet"), edited);
        assert!(r.warnings.join("\n").contains("2 registreringer (3,00 timer) er faktureret i appen, men er ændret i web"), "{r:?}");
    }
}

/// En faktura med en gammel, forkert total i web stopper ikke de nye, og
/// prøven siger det samme som flytningen.
#[test]
fn wrong_invoice_from_an_earlier_import_does_not_stop_the_new_ones() {
    use InvoiceStatus::Sent;
    let clock = FakeClock::new();
    let bundle = with_invoices(&["F-1", "F-2", "F-3", "F-4"].map(|n| (n, Sent, Some("25"), Some("250"), false)));
    let mut old = bundle.clone();
    old.invoices.truncate(1);
    old.invoices[0].item.invoice.vat_rate = Some(d("0"));
    old.invoices[0].item.invoice.vat_amount = Some(d("0"));
    old.time_entries.truncate(1);
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_registered(false);
    block_on(cloud.import_bundle(&old, false)).unwrap();
    let id = block_on(cloud.list_invoices()).unwrap()[0].id.clone();
    mock.set_vat_registered(true);
    mock.issued_without_vat(&id);
    let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
    let before = import_calls(&mock).len();
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((done.created.invoices, done.kept, done.errors.len()), (3, 0, 0), "{done:?}");
    assert_eq!((dry.created, dry.kept, &dry.warnings, &dry.errors), (done.created, done.kept, &done.warnings, &done.errors));
    assert!(done.warnings[0].contains("F-1 (1250,00 kr. i appen, 1000,00 kr. i web)"), "{:?}", done.warnings);
    let sent: Vec<usize> = import_calls(&mock)[before..].iter().map(|c| c["invoices"].as_array().unwrap().len()).collect();
    assert_eq!(sent, [1, 1, 2], "den første nye sendes stadig alene");
}

/// Er totalen rigtig i web, siger appen intet om en faktura fra før.
#[test]
fn right_invoice_from_an_earlier_import_is_not_mentioned() {
    let clock = FakeClock::new();
    let bundle = with_invoices(&[("F-1", InvoiceStatus::Sent, Some("25"), Some("250"), false)]);
    let (mock, cloud) = common::cloud(&clock);
    mock.set_vat_registered(true);
    block_on(cloud.import_bundle(&bundle, false)).unwrap();
    for hidden in [false, true] {
        if hidden {
            // Uden web's sats ville den være holdt tilbage, hvis den var ny.
            mock.hide_procedure("extension.company.get");
        }
        for dry in [true, false] {
            let r = block_on(cloud.import_bundle(&bundle, dry)).unwrap();
            assert_eq!((r.kept, r.created.total(), r.warnings.len(), r.errors.len()), (0, 0, 0, 0), "{r:?}");
        }
    }
}

/// 0 kr. og en betalt faktura uden dato nævnes, før noget sendes.
#[test]
fn dry_run_names_zero_and_undated_invoices() {
    use InvoiceStatus::{Paid, Sent};
    let mut bundle = with_invoices(&[("F-1", Paid, None, None, false), ("F-2", Sent, None, None, false)]);
    bundle.invoices[0].item.invoice.paid_date = None;
    bundle.invoices[1].item.invoice.amount = d("0");
    let r = dry_run(&bundle);
    assert_eq!(r.counts.invoices, 1);
    let text = r.warnings.join("\n");
    assert!(text.contains("beløb over 0 kr.: F-2.") && text.contains("som betalingsdato: F-1"), "{text}");
}

/// Mod web's rigtige kode med en tom testdatabase. `TT_REAL_WEB` er adressen,
/// og hvert token hører til sin egen konto, som prøven i web har lavet.
fn real_web(token: &str) -> CloudRepo {
    let url = std::env::var("TT_REAL_WEB").expect("TT_REAL_WEB");
    let token = std::env::var(token).expect("token");
    let mut creds = common::credentials();
    creds.access_token = token;
    let cfg = CloudConfig::new(url, common::device());
    CloudRepo::new(cfg, std::sync::Arc::new(MemorySecretStore::with(creds))).unwrap()
}

/// Totalen i web pr. status, og om nogen timer kan faktureres igen.
fn web_state(cloud: &CloudRepo) -> (Vec<(InvoiceStatus, String)>, usize) {
    let mut invoices: Vec<(InvoiceStatus, String)> = block_on(cloud.list_invoices())
        .unwrap()
        .iter()
        .map(|i| (i.status, format!("{:.2}", block_on(cloud.invoice_totals(&i.id)).unwrap().total)))
        .collect();
    invoices.sort_by_key(|(s, t)| (s.as_str().to_owned(), t.clone()));
    let open = block_on(cloud.list_clients(false))
        .unwrap()
        .iter()
        .map(|c| block_on(cloud.uninvoiced_entries(&c.id)).unwrap().len())
        .sum();
    (invoices, open)
}

#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn real_web_totals() {
    use InvoiceStatus::{Paid, Sent};
    let all = [
        ("F-1", Sent, None, None, false),
        ("F-2", Paid, Some("25"), Some("250"), false),
        ("F-3", Sent, Some("0"), Some("0"), false),
        ("F-4", Sent, Some("12.5"), Some("125"), false),
    ];
    let run = |token: &str| {
        let (bundle, cloud) = (with_invoices(&all), real_web(token));
        let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
        assert!(web_state(&cloud).0.is_empty(), "prøven opretter intet");
        let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
        println!("{token}: {} oprettet, {} bliver, fejl {:?}, {:?}", done.created.invoices, done.kept, done.errors, done.warnings);
        assert_eq!((dry.kept, &dry.warnings), (done.kept, &done.warnings));
        assert!(done.errors.is_empty());
        let (invoices, open) = web_state(&cloud);
        assert_eq!(open, 0, "ingen timer kan faktureres igen");
        // Et forsøg til opretter intet nyt.
        assert_eq!(block_on(cloud.import_bundle(&bundle, false)).unwrap().created.total(), 0);
        assert_eq!(web_state(&cloud).0.len(), invoices.len());
        invoices
    };
    assert_eq!(run("TT_REGISTERED"), [(Paid, "1250.00".to_string()), (Sent, "1250.00".into())]);
    assert_eq!(run("TT_UNREGISTERED"), [(Sent, "1000.00".to_string())]);
    assert_eq!(run("TT_TEMPLATE"), [(Sent, "1125.00".to_string())]);
}

/// Momsregistreringen slås fra i web, efter appen har læst den.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn real_web_wrong_total_stops() {
    use InvoiceStatus::Sent;
    let bundle = with_invoices(&["F-1", "F-2", "F-3"].map(|n| (n, Sent, None, None, false)));
    let cloud = real_web("TT_CHANGED");
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    println!("fejl {:?}, {:?}", done.errors, done.warnings);
    assert_eq!((done.created.invoices, done.kept, done.errors.len()), (1, 2, 1));
    assert!(done.errors[0].contains("1000,00 kr.") && done.errors[0].contains("1250,00 kr."));
    assert_eq!(web_state(&cloud), (vec![(Sent, "1000.00".into())], 0));
}

/// Svaret på totalen går tabt, efter den første faktura er gemt.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn real_web_resumes() {
    use InvoiceStatus::Sent;
    let bundle = with_invoices(&["F-1", "F-2", "F-3"].map(|n| (n, Sent, None, None, false)));
    let cloud = real_web("TT_LOST");
    assert!(block_on(cloud.import_bundle(&bundle, false)).is_err());
    assert_eq!(web_state(&cloud).0.len(), 1);
    let again = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((again.created.invoices, again.kept, again.errors.len()), (2, 0, 0));
    assert_eq!(web_state(&cloud), (vec![(Sent, "1250.00".into()); 3], 0));
}

/// Hele `build`: kunder, projekter, klippekort, opgave, regler, 1.200 poster og
/// en faktura med en rettet linje.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn real_web_everything() {
    let clock = FakeClock::new();
    let local = local(&clock);
    let fx = build(&local);
    let bundle = export_local(&local, "dev-test", clock.now()).unwrap();
    let expected = dry_run(&bundle).counts;
    let cloud = real_web("TT_ALL");
    let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
    println!("prøve: {:?} {:?} {:?}", dry.created, dry.errors, dry.warnings);
    assert_eq!(dry.created, expected);
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    println!("import: {:?} {:?} {:?}", done.created, done.errors, done.warnings);
    assert_eq!((&done.created, done.failed.total(), done.errors.len()), (&expected, 0, 0));
    let entries = block_on(cloud.list_entries(EntryFilter::default())).unwrap();
    assert_eq!(entries.iter().map(|e| e.hours).sum::<rust_decimal::Decimal>(), fx.total_hours);
    assert_eq!(block_on(cloud.list_clients(false)).unwrap().len(), 2, "arkiveret kunde er stadig arkiveret");
    let cards = block_on(cloud.list_klippekort(None, true)).unwrap();
    let card = |name: &str| cards.iter().find(|p| p.name == name).unwrap();
    assert_eq!(card("Supportkort").remaining_hours, fx.klippekort_remaining);
    assert_eq!(card("Gammelt kort").is_archived, Some(true));
    let inv = &bundle.invoices[0].item;
    let sum: rust_decimal::Decimal = inv.lines.iter().map(|l| l.amount).sum();
    assert_eq!(web_state(&cloud).0, [(InvoiceStatus::Sent, format!("{:.2}", sum + (sum * d("0.25")).round_dp(2)))]);
    let again = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((again.created.total(), again.skipped), (0, expected));
}

/// Samme data flyttes først af 0.2.35 og så af denne udgave.
fn twice_file() -> std::path::PathBuf {
    std::env::var_os("TT_BUNDLE").expect("TT_BUNDLE").into()
}

#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn twice_write() {
    let mut bundle = moved_before();
    let (mut credit, mut entry) = (bundle.invoices[0].clone(), bundle.time_entries[1].clone());
    credit.item.invoice.id = "id-K-9".into();
    credit.item.invoice.invoice_number = "K-9".into();
    credit.item.invoice.amount = d("-1000");
    credit.item.invoice.vat_amount = Some(d("-250"));
    credit.item.lines[0].id = Some("linje-K-9".into());
    credit.item.lines[0].amount = d("-1000");
    credit.item.lines[0].unit_price = d("-1000");
    credit.item.lines[0].time_entry_id = Some("post-K-9".into());
    entry.item.id = "post-K-9".into();
    entry.item.client_entry_id = Some("post-K-9".into());
    entry.item.invoice_id = Some("id-K-9".into());
    bundle.invoices.push(credit);
    bundle.time_entries.push(entry);
    std::fs::write(twice_file(), serde_json::to_vec(&bundle).unwrap()).unwrap();
}

#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn twice_after() {
    let bundle: ExportBundle = serde_json::from_slice(&std::fs::read(twice_file()).unwrap()).unwrap();
    let cloud = real_web("TT_TWICE");
    let all = || web_entries("TT_TWICE");
    let (before, (invoices, open)) = (all(), web_state(&cloud));
    println!("efter 0.2.35: {invoices:?}, {open} poster kan faktureres igen");
    assert_eq!((before.len(), open), (4, 3));
    assert_eq!(invoices, [(InvoiceStatus::Sent, "1000.00".to_string())]);
    let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
    println!("prøve: {:?} {:?}", dry.warnings, dry.errors);
    assert_eq!(all(), before, "prøven ændrer intet");
    // Intet nyt, men noget at rette: det er det, knappen "Flyt data" går efter.
    assert_eq!((dry.created.total(), dry.fixed), (0, 3));
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    println!("import: {:?} {:?}", done.warnings, done.errors);
    assert_eq!((done.created.total(), done.errors.len(), done.kept, done.fixed), (0, 0, 1, 3));
    assert_eq!(web_state(&cloud), (invoices.clone(), 0));
    let after = all();
    let mut closed = 0;
    for (b, a) in before.iter().zip(&after) {
        if a.is_billable == Some(false) {
            closed += 1;
            assert_eq!(&TimeEntry { is_billable: Some(false), updated_at: a.updated_at, ..b.clone() }, a);
        } else {
            assert_eq!(b, a);
        }
    }
    assert_eq!(closed, 3);
    let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
    assert_eq!((dry.created.total(), dry.fixed), (0, 0));
    let again = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((again.created.total(), again.errors.len()), (0, 0));
    assert_eq!((all(), web_state(&cloud)), (after, (invoices, 0)));

    // Brugeren slår en af dem til igen: appen slår den ikke fra.
    let on = TimeEntryPatch { is_billable: Some(true), ..Default::default() };
    block_on(cloud.update_entry(&named(&all(), "selv").id, on)).unwrap();
    let chosen = all();
    for _ in 0..2 {
        let r = block_on(cloud.import_bundle(&bundle, false)).unwrap();
        println!("slået til igen: {:?}", r.warnings);
        assert_eq!((all(), r.fixed), (chosen.clone(), 0));
        assert!(r.warnings.join("\n").contains("1 registrering (1,50 timer) er faktureret i appen, men er ændret i web"));
    }
}

/// Læst uden om appens egen kopi.
fn web_entries(token: &str) -> Vec<TimeEntry> {
    let mut e = block_on(real_web(token).list_entries(EntryFilter::default())).unwrap();
    e.sort_by(|a, b| a.id.cmp(&b.id));
    e
}

fn named(all: &[TimeEntry], text: &str) -> TimeEntry {
    all.iter().find(|e| e.description.as_deref() == Some(text)).unwrap().clone()
}

/// 0.2.35 har flyttet, og siden har brugeren arbejdet i web: ændret en post,
/// sat en anden på en faktura og oprettet sin egen. En kollega har også en.
/// Ingen af dem røres.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn twice_own_work() {
    let bundle: ExportBundle = serde_json::from_slice(&std::fs::read(twice_file()).unwrap()).unwrap();
    let (cloud, colleague) = (real_web("TT_OWN_WORK"), real_web("TT_COLLEAGUE"));
    let start = web_entries("TT_OWN_WORK");
    let own = TimeEntryPatch {
        hours: Some(d("2.25")),
        description: Some("Rettet i web".into()),
        ..Default::default()
    };
    block_on(cloud.update_entry(&named(&start, "selv").id, own)).unwrap();
    let client = block_on(cloud.list_clients(false)).unwrap()[0].id.clone();
    let on_invoice = start.iter().filter(|e| e.description.as_deref() == Some("samlet")).map(|e| e.id.clone()).min().unwrap();
    let draft = NewInvoiceDraft { client_id: client.clone(), time_entry_ids: vec![on_invoice.clone()], notes: None, due_date: None };
    block_on(cloud.create_invoice_draft(draft)).unwrap();
    for (who, text) in [(&cloud, "Ny i web"), (&colleague, "Kollega")] {
        let new = NewTimeEntry {
            client_id: Some(client.clone()),
            description: text.into(),
            hours: d("1"),
            date: day(),
            ..Default::default()
        };
        block_on(who.create_entry(new)).unwrap();
    }
    let (before, theirs) = (web_entries("TT_OWN_WORK"), web_entries("TT_COLLEAGUE"));
    assert_eq!(theirs.len(), 1);
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    println!("eget arbejde: {:?} {:?}", done.warnings, done.errors);
    let after = web_entries("TT_OWN_WORK");
    assert_eq!(web_entries("TT_COLLEAGUE"), theirs, "kollegaens post");
    let mut closed = vec![];
    for (b, a) in before.iter().zip(&after) {
        if a != b {
            assert_eq!(&TimeEntry { is_billable: Some(false), updated_at: a.updated_at, ..b.clone() }, a);
            closed.push(a.id.clone());
        }
    }
    assert_eq!(closed.len(), 1, "kun den ene, brugeren ikke har rørt");
    let (edited, own) = (named(&after, "Rettet i web"), named(&after, "Ny i web"));
    assert!(![edited.id, own.id, on_invoice].contains(&closed[0]));
    assert!(done.warnings.join("\n").contains("er ændret i web, siden de blev flyttet"), "{:?}", done.warnings);
}

/// F-1 blev flyttet med 0.2.35 uden moms i web. Brugeren slår momsen til, og de
/// nye fakturaer kommer med. Prøven siger det samme som flytningen.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn twice_new_invoices() {
    let cloud = real_web("TT_NEW_INVOICES");
    assert_eq!(web_state(&cloud).0, [(InvoiceStatus::Sent, "1000.00".to_string())]);
    let mut bundle: ExportBundle = serde_json::from_slice(&std::fs::read(twice_file()).unwrap()).unwrap();
    for n in ["F-2", "F-3", "F-4"] {
        let (mut i, mut e) = (bundle.invoices[0].clone(), bundle.time_entries[0].clone());
        e.item.id = format!("post-{n}");
        e.item.client_entry_id = Some(e.item.id.clone());
        e.item.invoice_id = Some(format!("id-{n}"));
        i.item.invoice.id = format!("id-{n}");
        i.item.invoice.invoice_number = n.into();
        i.item.lines[0].id = Some(format!("linje-{n}"));
        i.item.lines[0].time_entry_id = Some(e.item.id.clone());
        bundle.invoices.push(i);
        bundle.time_entries.push(e);
    }
    real_web_get("/vat-on");
    let dry = block_on(cloud.import_bundle(&bundle, true)).unwrap();
    let done = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    println!("nye fakturaer: {:?} {:?}", done.warnings, done.errors);
    assert_eq!((dry.created, dry.kept, &dry.errors), (done.created, done.kept, &done.errors));
    assert_eq!((done.created.invoices, done.kept, done.errors.len()), (3, 1, 0));
    let mut want = vec![(InvoiceStatus::Sent, "1000.00".to_string())];
    want.extend(vec![(InvoiceStatus::Sent, "1250.00".into()); 3]);
    assert_eq!(web_state(&cloud), (want, 0));
    assert!(done.warnings.join("\n").contains("F-1 (1250,00 kr. i appen, 1000,00 kr. i web)"));
}

/// Uden virksomhedsprofil afviser web fakturaen, men tager posterne. De bliver
/// nævnt, og når profilen er på plads, kommer fakturaen med ved næste forsøg.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn real_web_rejected_invoice() {
    let bundle = with_invoices(&[("F-1", InvoiceStatus::Sent, Some("0"), Some("0"), false)]);
    let cloud = real_web("TT_NO_PROFILE");
    for dry in [true, false] {
        let r = block_on(cloud.import_bundle(&bundle, dry)).unwrap();
        println!("uden profil: {:?} {:?}", r.warnings, r.errors);
        assert_eq!((r.failed.invoices, r.errors.len()), (1, 1));
        assert!(r.warnings.join("\n").contains("1 registrering ("), "{:?}", r.warnings);
        assert!(r.warnings.join("\n").contains("ufakturerede i web: "));
    }
    assert_eq!(web_state(&cloud), (vec![], 1));
    real_web_get("/profile");
    let r = block_on(cloud.import_bundle(&bundle, false)).unwrap();
    assert_eq!((r.created.invoices, r.errors.len(), r.warnings.len()), (1, 0, 0), "{r:?}");
    assert_eq!(web_state(&cloud), (vec![(InvoiceStatus::Sent, "1000.00".into())], 0));
}

/// Prøvens egen server ændrer noget i web for brugeren.
fn real_web_get(path: &str) {
    use std::io::{Read, Write};
    let url = std::env::var("TT_REAL_WEB").unwrap();
    let host = url.trim_start_matches("http://");
    let mut s = std::net::TcpStream::connect(host).unwrap();
    write!(s, "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").unwrap();
    s.read_to_end(&mut Vec::new()).unwrap();
}
