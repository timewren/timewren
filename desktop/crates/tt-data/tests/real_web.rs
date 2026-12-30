//! Rettelser uden net mod web's rigtige kode og en midlertidig testdatabase
//! (`TT_REAL_WEB`). Importens prøver står i `import.rs`.

mod common;

use common::*;
use futures_lite::future::block_on;
use tt_data::*;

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

/// Slå nettet til web fra eller til (kun prøvens egen server kender ruten).
fn real_web_net(on: bool) {
    use std::io::{Read, Write};
    let url = std::env::var("TT_REAL_WEB").unwrap();
    let host = url.trim_start_matches("http://");
    let mut s = std::net::TcpStream::connect(host).unwrap();
    write!(s, "GET /net/{} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n", if on { "on" } else { "off" }).unwrap();
    s.read_to_end(&mut Vec::new()).unwrap();
}

/// En post rettet uden net viser rettelsen med det samme, beholder sine tider
/// og står rigtigt i web bagefter.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn real_web_offline_edit() {
    let cloud = real_web("TT_NET");
    let client = block_on(cloud.create_client(NewClient { name: "Kunde".into(), ..Default::default() })).unwrap();
    // 02.30 dansk tid findes to gange natten til vintertid (25/10) og slet
    // ikke natten til sommertid (29/3).
    let nights = ["2026-10-25T01:30:00Z", "2026-03-29T00:30:00Z"].map(|t| chrono::DateTime::parse_from_rfc3339(t).unwrap().to_utc());
    let input = |text: &str, start: chrono::DateTime<chrono::Utc>| NewTimeEntry {
        client_id: Some(client.id.clone()),
        description: text.into(),
        hours: d("1"),
        date: start.date_naive(),
        start_time: Some(start),
        end_time: Some(start + chrono::Duration::hours(1)),
        ..Default::default()
    };
    let mut ids = Vec::new();
    for start in nights {
        let e = block_on(cloud.create_entry(input("Med net", start))).unwrap().entry;
        block_on(cloud.get_entry(&e.id)).unwrap();
        ids.push((e.id, start));
    }
    // Appen har vist listen, før nettet forsvinder.
    block_on(cloud.list_entries(EntryFilter::default())).unwrap();
    real_web_net(false);
    for start in nights {
        let e = block_on(cloud.create_entry(input("Uden net", start))).unwrap();
        assert!(e.queued);
        ids.push((e.entry.id, start));
    }
    for (id, start) in &ids {
        let text = TimeEntryPatch { description: Some("Rettet".into()), ..Default::default() };
        block_on(cloud.update_entry(id, text)).unwrap();
        let e = block_on(cloud.get_entry(id)).unwrap();
        assert_eq!((e.description.as_deref(), e.start_time, e.hours), (Some("Rettet"), Some(*start), d("1")));
    }
    real_web_net(true);
    assert_eq!(block_on(cloud.sync_now()).unwrap(), 0);
    let all = block_on(cloud.list_entries(EntryFilter::default())).unwrap();
    assert_eq!(all.len(), 4);
    for start in nights {
        let same: Vec<_> = all.iter().filter(|e| e.start_time == Some(start)).collect();
        assert_eq!(same.len(), 2, "{start}");
        for e in same {
            assert_eq!((e.description.as_deref(), e.date, e.hours), (Some("Rettet"), start.date_naive(), d("1")));
        }
    }
}

/// Appen retter uden net, mens web får en nyere ændring af den samme post.
/// Resultatet skal være det samme som i 0.2.35, ikke værre.
#[test]
#[ignore = "kræver web's kode, se TT_REAL_WEB"]
fn real_web_edit_on_both_sides() {
    let (app, web) = (real_web("TT_BOTH"), real_web("TT_BOTH"));
    let client = block_on(app.create_client(NewClient { name: "Kunde".into(), ..Default::default() })).unwrap();
    let new = |text: &str| NewTimeEntry {
        client_id: Some(client.id.clone()),
        description: text.into(),
        hours: d("1"),
        date: day(),
        ..Default::default()
    };
    let text = |t: &str| TimeEntryPatch { description: Some(t.into()), ..Default::default() };
    let [a, b] = ["A", "B"].map(|t| block_on(app.create_entry(new(t))).unwrap().entry.id);
    for id in [&a, &b] {
        block_on(app.get_entry(id)).unwrap();
        block_on(web.get_entry(id)).unwrap();
    }
    block_on(app.list_entries(EntryFilter::default())).unwrap();
    real_web_net(false);
    for id in [&a, &b] {
        assert!(block_on(app.update_entry(id, text("Fra appen"))).unwrap().pending);
    }
    real_web_net(true);
    block_on(web.update_entry(&a, TimeEntryPatch { hours: Some(d("3")), ..Default::default() })).unwrap();
    block_on(web.update_entry(&b, text("Fra web"))).unwrap();
    assert_eq!(block_on(app.sync_now()).unwrap(), 0);
    let get = |id: &str| {
        let e = block_on(web.get_entry(id)).unwrap();
        (e.description.unwrap(), e.hours)
    };
    println!("web bagefter: {:?} og {:?}", get(&a), get(&b));
    // Kendt fejl siden før 0.2.35: appens gamle udgave vinder helt.
    assert_eq!((get(&a), get(&b)), (("Fra appen".into(), d("1")), ("Fra appen".into(), d("1"))));
}
