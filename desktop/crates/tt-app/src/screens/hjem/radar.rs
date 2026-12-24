//! Hjem → "Ufaktureret": radaren for penge, der ligger på bordet (porteret fra
//! Tauri-appens `UnbilledRadar`, issue #15). Samler kundernes ufakturerede
//! poster (`Backend::uninvoiced_entries`, som allerede udelader klippekorttid
//! og fakturerede poster) pr. kunde og projekt med værdi og ældste post. Selve
//! regnestykket er `tt_core::radar`.

use chrono::NaiveDate;
use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::*;
use tt_core::radar::{Radar, RadarEntry, build_radar};

use super::{HjemScreen, Snapshot};
use crate::backend::{Backend, Customer, Entry, Project};
use crate::brand::Brand;
use crate::i18n::{t, tf, tf_n};
use crate::ui::{self, format};

/// Højst så mange grupper vises; resten står i "og N flere".
const MAX_ROWS: usize = 5;

/// Timeprisen i øre på en post: projektets, ellers kundens. Den globale sats
/// kender appen ikke (den ligger i datalaget), så en post uden egen sats tæller
/// som tid uden beløb.
fn rate_ore(e: &Entry, customer: &Customer, projects: &[Project]) -> Option<i64> {
    e.project_id
        .as_deref()
        .and_then(|id| projects.iter().find(|p| p.id == id))
        .and_then(|p| p.hourly_rate)
        .or(customer.hourly_rate)
}

/// Hvor længe en udregnet radar genbruges, så Hjem ikke henter én
/// ufaktureret-liste pr. kunde ved hver timerhandling (i cloud-tilstand er det
/// et HTTP-kald pr. kunde).
const CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(60);

struct Cached {
    at: std::time::Instant,
    key: u64,
    radar: Radar,
}

static CACHE: std::sync::Mutex<Option<Cached>> = std::sync::Mutex::new(None);

/// Stiger ved [`forget`]. Indgår i aftrykket, så en hentning, der var i gang
/// imens, heller ikke kan lægge et forældet svar i cachen.
#[cfg(not(test))]
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

// Pr. tråd i tests, så en anden tests `forget` ikke skjuler et, der mangler.
#[cfg(test)]
thread_local! {
    static TEST_GENERATION: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
    static TEST_USES_CACHE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Slå cachen til i denne test. Kun én test må bruge den, for den er fælles.
#[cfg(all(test, feature = "probe"))]
pub(crate) fn use_cache_in_test() {
    TEST_USES_CACHE.set(true);
}

fn generation() -> u64 {
    #[cfg(test)]
    return TEST_GENERATION.get();
    #[cfg(not(test))]
    GENERATION.load(std::sync::atomic::Ordering::SeqCst)
}

/// Glem den gemte radar. Kaldes, når en handling har ændret, hvad der er
/// ufaktureret (faktura, tidspost, import), for posterne kan ligge på andre
/// dage end i dag, som er de eneste, aftrykket kender.
pub fn forget() {
    #[cfg(test)]
    TEST_GENERATION.set(TEST_GENERATION.get() + 1);
    #[cfg(not(test))]
    GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

/// Aftryk af det, der gør en gammel radar forkert i utide: kunder, satser og
/// dagens poster (en ny eller ændret post fra timeren ændrer aftrykket, så
/// radaren genberegnes med det samme).
fn fingerprint(customers: &[Customer], projects: &[Project], today: &[Entry]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    generation().hash(&mut h);
    for c in customers.iter().filter(|c| !c.archived) {
        (&c.id, c.hourly_rate).hash(&mut h);
    }
    for p in projects {
        (&p.id, p.hourly_rate).hash(&mut h);
    }
    for e in today {
        (&e.id, e.minutes, &e.invoice_id, &e.project_id).hash(&mut h);
    }
    h.finish()
}

/// Som [`load`], men genbruger sidste resultat i op til et minut, så længe
/// aftrykket er uændret. Tests springer den over (se `use_cache_in_test`), så
/// de ikke deler tilstand.
pub fn load_cached(
    b: &dyn Backend,
    customers: &[Customer],
    projects: &[Project],
    today: &[Entry],
) -> crate::backend::Result<Radar> {
    #[cfg(test)]
    if !TEST_USES_CACHE.get() {
        return load(b, customers, projects);
    }
    let key = fingerprint(customers, projects, today);
    if let Some(c) = CACHE.lock().ok().and_then(|g| {
        g.as_ref()
            .filter(|c| c.key == key && c.at.elapsed() < CACHE_TTL)
            .map(|c| c.radar.clone())
    }) {
        return Ok(c);
    }
    let radar = load(b, customers, projects)?;
    if let Ok(mut g) = CACHE.lock() {
        *g = Some(Cached { at: std::time::Instant::now(), key, radar: radar.clone() });
    }
    Ok(radar)
}

/// Radaren for alle aktive kunder.
pub fn load(
    b: &dyn Backend,
    customers: &[Customer],
    projects: &[Project],
) -> crate::backend::Result<Radar> {
    let mut entries = vec![];
    for c in customers.iter().filter(|c| !c.archived) {
        for e in b.uninvoiced_entries(&c.id)? {
            entries.push(RadarEntry {
                rate_ore: rate_ore(&e, c, projects),
                id: e.id,
                customer_id: e.customer_id,
                project_id: e.project_id,
                minutes: e.minutes,
                date: e.date,
            });
        }
    }
    Ok(build_radar(&entries))
}

/// "Ældste post er fra 3/11 (12 dage siden)".
pub fn oldest_text(radar: &Radar, today: NaiveDate) -> Option<String> {
    let oldest = radar.oldest?;
    let days = radar.oldest_age_days(today);
    Some(tf_n(
        "portering.radar.aeldste",
        days as usize,
        &[
            ("dato", &format::date_short(oldest)),
            ("dage", &days.to_string()),
        ],
    ))
}

impl HjemScreen {
    /// Radaren, som skærmen viser den lige nu.
    #[cfg(all(test, feature = "probe"))]
    pub(crate) fn shown_radar(&self) -> Option<&Radar> {
        self.data.ready().map(|d| &d.radar)
    }

    pub(super) fn render_radar(&self, d: &Snapshot, b: &Brand) -> Option<AnyElement> {
        let r = &d.radar;
        if r.is_empty() {
            return None;
        }
        let amount = format::money(r.amount_ore);
        let hours = format::hours(r.minutes);
        let rows = r.groups.iter().take(MAX_ROWS).enumerate().map(|(i, g)| {
            let customer = d.customer_name(&g.customer_id);
            let target = match d.project_name(g.project_id.as_deref()) {
                Some(p) => format!("{customer} · {p}"),
                None => customer,
            };
            let g_hours = format::hours(g.minutes);
            let g_amount = if g.minutes_without_rate == g.minutes {
                t("portering.radar.uden_sats").to_string()
            } else {
                format::money(g.amount_ore)
            };
            ui::list_row(
                b,
                ("radar", i),
                tf(
                    "portering.radar.raekke",
                    &[("mal", &target), ("timer", &g_hours), ("beloeb", &g_amount)],
                ),
            )
            .child(div().flex_1().min_w_0().truncate().child(target))
            .child(div().text_sm().text_color(b.grey).child(g_hours))
            .child(
                div()
                    .w(px(96.))
                    .flex_none()
                    .text_right()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(g_amount),
            )
        });
        let more = r.groups.len().saturating_sub(MAX_ROWS);
        let mut card = ui::titled_card(b, "radar", t("portering.radar.titel"), div()).child(
            v_flex()
                .gap_1()
                .child(
                    h_flex()
                        .gap_3()
                        .items_baseline()
                        .child(
                            ui::text("radar-beloeb", amount)
                                .text_xl()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(b.ink),
                        )
                        .child(ui::muted(b, "radar-timer", hours)),
                )
                .children(
                    oldest_text(r, d.today).map(|s| ui::muted(b, "radar-aeldste", s).text_xs()),
                ),
        );
        card = card.child(ui::list("radar-liste", t("portering.radar.titel")).children(rows));
        if more > 0 {
            card = card.child(ui::muted(
                b,
                "radar-flere",
                tf_n("portering.radar.flere", more, &[("n", &more.to_string())]),
            ));
        }
        if r.minutes_without_rate > 0 {
            card = card.child(
                ui::muted(
                    b,
                    "radar-uden-sats",
                    tf(
                        "portering.radar.sats_mangler",
                        &[("timer", &format::hours(r.minutes_without_rate))],
                    ),
                )
                .text_xs(),
            );
        }
        Some(card.into_any_element())
    }
}

#[cfg(test)]
mod tests {
    use chrono::NaiveDate;

    // Ikke `use super::*`: gpui_kit's glob har sin egen `test`, der skygger for #[test].
    use tt_core::radar::{Radar, RadarEntry, build_radar};

    use super::{oldest_text, rate_ore};
    use crate::backend::{Customer, Entry, Project};
    use crate::ui::format;

    fn d(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 11, day).unwrap()
    }

    fn entry(id: &str, project: Option<&str>, minutes: u32, day: u32) -> Entry {
        Entry {
            id: id.into(),
            customer_id: "k".into(),
            project_id: project.map(Into::into),
            task_id: None,
            description: String::new(),
            date: d(day),
            start: None,
            end: None,
            minutes,
            billable: true,
            invoice_id: None,
        }
    }

    fn project(id: &str, rate: Option<i64>) -> Project {
        Project {
            id: id.into(),
            customer_id: "k".into(),
            name: id.into(),
            status: crate::backend::ProjectStatus::Active,
            hourly_rate: rate,
            budget_minutes: None,
            url_patterns: vec![],
        }
    }

    #[test]
    fn timeprisen_er_projektets_ellers_kundens() {
        let customer = Customer {
            id: "k".into(),
            hourly_rate: Some(80_000),
            ..Default::default()
        };
        let projects = [project("dyr", Some(120_000)), project("uden", None)];
        assert_eq!(
            rate_ore(&entry("a", Some("dyr"), 60, 1), &customer, &projects),
            Some(120_000)
        );
        assert_eq!(
            rate_ore(&entry("b", Some("uden"), 60, 1), &customer, &projects),
            Some(80_000)
        );
        assert_eq!(
            rate_ore(&entry("c", None, 60, 1), &customer, &projects),
            Some(80_000)
        );
        let free = Customer {
            hourly_rate: None,
            ..customer
        };
        assert_eq!(rate_ore(&entry("d", None, 60, 1), &free, &projects), None);
    }

    #[test]
    fn en_faktura_goer_den_gemte_radar_foraeldet() {
        let before = super::fingerprint(&[], &[], &[]);
        super::forget();
        assert_ne!(super::fingerprint(&[], &[], &[]), before);
    }

    #[test]
    fn aeldste_post_oplyses_i_dage() {
        let r = build_radar(&[RadarEntry {
            id: "a".into(),
            customer_id: "k".into(),
            project_id: None,
            minutes: 60,
            rate_ore: Some(80_000),
            date: d(3),
        }]);
        let text = oldest_text(&r, d(10)).unwrap();
        assert!(text.contains(&format::date_short(d(3))), "{text}");
        assert!(text.contains('7'), "7 dage: {text}");
        assert_eq!(oldest_text(&Radar::default(), d(10)), None);
    }
}
