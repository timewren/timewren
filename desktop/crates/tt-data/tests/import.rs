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
    assert_eq!(mock.calls("extension.import.run"), 4);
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
    let calls = mock.inputs("extension.import.run");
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
            "1 fakturaer uden positivt beløb (fx kreditnotaer) kan ikke importeres til web",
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
