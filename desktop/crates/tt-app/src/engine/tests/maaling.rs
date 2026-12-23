//! Måling af det, appen beregner ved hvert vindueskift: forslag og dagens
//! aktivitet gennem `RepoBackend`, SQLite og matcheren. Dagen er den travleste
//! i det syntetiske v3-sæt (`tt_matcher::synthetic3`).
//!
//! Køres kun på bestilling:
//! `cargo test -p tt-app --lib --release maaling -- --ignored --nocapture`

use std::collections::BTreeMap;

use super::*;
use crate::backend::repo::Options;
use crate::backend::{Backend, CustomerInput, DateRange, EntryInput, ProjectInput, RepoBackend};

const RUNDER: usize = 30;

fn maal(navn: &str, mut f: impl FnMut()) {
    f(); // opvarmning
    let mut ms: Vec<f64> = (0..RUNDER)
        .map(|_| {
            let t = Instant::now();
            f();
            t.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    ms.sort_by(f64::total_cmp);
    println!("{navn:<44} median {:>8.2} ms   maks {:>8.2} ms", ms[RUNDER / 2], ms[RUNDER - 1]);
}

#[test]
#[ignore = "måling, ikke en test"]
fn maaling_af_et_vindueskift() {
    let set = mm::synthetic3::generate(5);
    let mut days: BTreeMap<i64, Vec<&mm::ActivitySegment>> = BTreeMap::new();
    for s in &set.segments {
        days.entry(s.segment.start.div_euclid(86_400)).or_default().push(&s.segment);
    }
    let (epoch_day, busiest) = days.into_iter().max_by_key(|(_, v)| v.len()).unwrap();
    let midnight = at(day(), 0, 0);
    let time_of = |ts: i64| midnight + chrono::Duration::seconds(ts - epoch_day * 86_400);
    let segments: Vec<tr::ActivitySegment> = busiest
        .iter()
        .map(|s| tr::ActivitySegment {
            id: None,
            app: s.app.clone(),
            app_id: s.app.to_lowercase(),
            title: s.title.clone(),
            url: s.url.clone(),
            domain: s.domain.clone(),
            repo_remote: s.repo_remote.clone(),
            repo_root: None,
            branch: None,
            path: s.path.clone(),
            document: s.document.clone(),
            start: time_of(s.start),
            end: time_of(s.end),
            idle: false,
        })
        .collect();

    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), &segments);
    let detection = Arc::new(engine(dir.path()));
    let b = RepoBackend::open_with(Options::for_tests(dir.path().join("data"), detection)).unwrap();
    let mut ids = BTreeMap::new();
    for c in &set.catalog.clients {
        let made = b
            .create_customer(CustomerInput { name: c.name.clone(), ..Default::default() })
            .unwrap();
        ids.insert(c.id.clone(), made.id);
    }
    for p in &set.catalog.projects {
        b.create_project(ProjectInput {
            customer_id: p.client_id.as_ref().map(|c| ids[c].clone()).unwrap_or_default(),
            name: p.name.clone(),
            ..Default::default()
        })
        .unwrap();
    }
    // Et års historik: fire poster pr. dag.
    let customers: Vec<&String> = ids.values().collect();
    for i in 0..1_000u32 {
        b.create_entry(EntryInput {
            customer_id: customers[i as usize % customers.len()].clone(),
            project_id: None,
            task_id: None,
            description: "Historik".into(),
            date: day() - chrono::Duration::days(1 + i64::from(i / 4)),
            start: None,
            end: None,
            minutes: 60,
            billable: true,
        })
        .unwrap();
    }

    println!("{} segmenter, {} kunder, {} projekter", segments.len(), ids.len(), set.catalog.projects.len());
    maal("customers + projects", || {
        b.customers(false).unwrap();
        b.projects(None, false).unwrap();
    });
    maal("entries (i dag)", || drop(b.entries(DateRange::day(day())).unwrap()));
    maal("timer + settings", || {
        b.timer().unwrap();
        b.settings().unwrap();
    });
    maal("suggestions", || drop(b.suggestions(day()).unwrap()));
    maal("activity_day", || drop(b.activity_day(day()).unwrap()));
    // Hjem henter forslag og aktivitet; tray'en henter forslag igen.
    maal("et vindueskift (Hjem + tray)", || {
        b.suggestions(day()).unwrap();
        b.activity_day(day()).unwrap();
        b.suggestions(day()).unwrap();
    });
}
