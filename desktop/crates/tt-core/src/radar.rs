//! Ufaktureret-radar: hvor meget fakturerbar tid ligger der uden faktura, hvad
//! er den værd, og hvor gammel er den ældste post?
//!
//! Porteret fra Tauri-appens `get_unbilled_summary` (issue #15). Funktionen
//! får de poster, datalaget allerede regner for ufakturerede (fakturerbare,
//! uden faktura og uden klippekorttræk, se `Repository::uninvoiced_entries`),
//! og samler dem pr. kunde og projekt. Tid og beløb er dem, en fakturakladde
//! får: postens fakturatimer (`Repository::invoice_hours`) × prisen på posten,
//! afrundet til nærmeste øre pr. post. Poster uden pris tælles som timer, men giver 0 kr
//! og står for sig i `minutes_without_rate`.

use std::collections::BTreeMap;

use chrono::NaiveDate;

/// Én ufaktureret registrering.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RadarEntry {
    pub id: String,
    pub customer_id: String,
    pub project_id: Option<String>,
    /// Timerne på en fakturalinje, i hundrededele (0,25 t = 25).
    pub hours_hundredths: u32,
    /// Timeprisen på posten i øre. `None` = ingen.
    pub rate_ore: Option<i64>,
    pub date: NaiveDate,
}

/// Ufaktureret tid for ét projekt hos én kunde.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RadarGroup {
    pub customer_id: String,
    pub project_id: Option<String>,
    pub minutes: u32,
    pub amount_ore: i64,
    pub minutes_without_rate: u32,
    /// Dagen for den ældste post.
    pub oldest: NaiveDate,
    /// Posternes id'er, ældste først: de kan gives direkte til en fakturakladde.
    pub entry_ids: Vec<String>,
}

/// Radaren: totalerne og grupperne, den største værdi først.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Radar {
    pub minutes: u32,
    pub amount_ore: i64,
    pub minutes_without_rate: u32,
    pub oldest: Option<NaiveDate>,
    pub groups: Vec<RadarGroup>,
}

impl Radar {
    pub fn is_empty(&self) -> bool {
        self.groups.is_empty()
    }

    /// Hele dage fra den ældste post til `today` (0 = i dag eller intet).
    pub fn oldest_age_days(&self, today: NaiveDate) -> i64 {
        self.oldest.map_or(0, |o| (today - o).num_days().max(0))
    }
}

/// Minutter → timer med to decimaler (i hundrededele), som poster gemmes.
pub fn minutes_to_hundredths(minutes: u32) -> u32 {
    u32::try_from((u64::from(minutes) * 100 + 30) / 60).unwrap_or(u32::MAX)
}

fn hundredths_to_minutes(hundredths: u32) -> u32 {
    u32::try_from((u64::from(hundredths) * 60 + 50) / 100).unwrap_or(u32::MAX)
}

/// Beløb i øre for timerne til `rate_ore` pr. time, afrundet til nærmeste øre
/// (halvt væk fra nul), som fakturalinjens `amount`.
pub fn amount_ore(hours_hundredths: u32, rate_ore: i64) -> i64 {
    let n = rate_ore.saturating_mul(i64::from(hours_hundredths));
    let half = 50;
    if n >= 0 {
        (n + half) / 100
    } else {
        (n - half) / 100
    }
}

/// Saml posterne pr. (kunde, projekt). Grupperne sorteres efter beløb (størst
/// først), så ældste post, så kunde og projekt, så rækkefølgen er stabil.
/// Poster uden timer at fakturere springes over.
pub fn build_radar(entries: &[RadarEntry]) -> Radar {
    let mut groups: BTreeMap<(String, Option<String>), Vec<&RadarEntry>> = BTreeMap::new();
    for e in entries.iter().filter(|e| e.hours_hundredths > 0) {
        groups
            .entry((e.customer_id.clone(), e.project_id.clone()))
            .or_default()
            .push(e);
    }
    let mut radar = Radar::default();
    for ((customer_id, project_id), mut list) in groups {
        list.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.id.cmp(&b.id)));
        let mut g = RadarGroup {
            customer_id,
            project_id,
            minutes: 0,
            amount_ore: 0,
            minutes_without_rate: 0,
            oldest: list[0].date,
            entry_ids: Vec::with_capacity(list.len()),
        };
        for e in list {
            let minutes = hundredths_to_minutes(e.hours_hundredths);
            g.minutes += minutes;
            match e.rate_ore {
                Some(rate) => g.amount_ore += amount_ore(e.hours_hundredths, rate),
                None => g.minutes_without_rate += minutes,
            }
            g.entry_ids.push(e.id.clone());
        }
        radar.minutes += g.minutes;
        radar.amount_ore += g.amount_ore;
        radar.minutes_without_rate += g.minutes_without_rate;
        radar.oldest = Some(radar.oldest.map_or(g.oldest, |o| o.min(g.oldest)));
        radar.groups.push(g);
    }
    radar.groups.sort_by(|a, b| {
        b.amount_ore
            .cmp(&a.amount_ore)
            .then_with(|| a.oldest.cmp(&b.oldest))
            .then_with(|| a.customer_id.cmp(&b.customer_id))
            .then_with(|| a.project_id.cmp(&b.project_id))
    });
    radar
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 11, day).unwrap()
    }

    fn e(
        id: &str,
        customer: &str,
        project: Option<&str>,
        minutes: u32,
        rate: Option<i64>,
        day: u32,
    ) -> RadarEntry {
        RadarEntry {
            id: id.into(),
            customer_id: customer.into(),
            project_id: project.map(Into::into),
            hours_hundredths: minutes_to_hundredths(minutes),
            rate_ore: rate,
            date: d(day),
        }
    }

    #[test]
    fn tom_radar() {
        let r = build_radar(&[]);
        assert!(r.is_empty());
        assert_eq!((r.minutes, r.amount_ore, r.oldest), (0, 0, None));
        assert_eq!(r.oldest_age_days(d(20)), 0);
    }

    #[test]
    fn beloeb_afrundes_til_naermeste_oere() {
        assert_eq!(amount_ore(100, 85_000), 85_000);
        assert_eq!(amount_ore(150, 85_000), 127_500);
        // 0,25 t à 850,50 kr/t = 21.262,5 øre → 21.263.
        assert_eq!(amount_ore(25, 85_050), 21_263);
        assert_eq!(amount_ore(25, 85_049), 21_262);
        assert_eq!(amount_ore(0, 85_000), 0);
        // Kreditlinje: halvt væk fra nul.
        assert_eq!(amount_ore(25, -85_050), -21_263);
    }

    #[test]
    fn minutter_overlever_turen_over_to_decimaler() {
        assert_eq!(minutes_to_hundredths(10), 17);
        for m in 0..=1_440 {
            assert_eq!(hundredths_to_minutes(minutes_to_hundredths(m)), m);
        }
    }

    #[test]
    fn ti_minutter_koster_som_paa_fakturalinjen() {
        // 10 min gemmes som 0,17 t: 153 kr., ikke 150.
        let r = build_radar(&[e("a", "k1", None, 10, Some(90_000), 5)]);
        assert_eq!((r.minutes, r.amount_ore), (10, 15_300));
    }

    #[test]
    fn samler_pr_kunde_og_projekt_og_finder_den_aeldste() {
        let entries = [
            e("a", "k1", Some("p1"), 60, Some(80_000), 12),
            e("b", "k1", Some("p1"), 30, Some(80_000), 3),
            e("c", "k1", None, 120, Some(50_000), 8),
            e("d", "k2", Some("p9"), 45, Some(100_000), 20),
        ];
        let r = build_radar(&entries);
        assert_eq!(r.minutes, 255);
        assert_eq!(r.amount_ore, 80_000 + 40_000 + 100_000 + 75_000);
        assert_eq!(r.oldest, Some(d(3)));
        assert_eq!(r.oldest_age_days(d(10)), 7);
        assert_eq!(r.groups.len(), 3);
        // Størst værdi først: k1/p1 (120.000), k1/uden projekt (100.000), k2/p9 (75.000).
        let order: Vec<_> = r
            .groups
            .iter()
            .map(|g| (g.customer_id.as_str(), g.project_id.as_deref()))
            .collect();
        assert_eq!(
            order,
            [("k1", Some("p1")), ("k1", None), ("k2", Some("p9"))]
        );
        let g = &r.groups[0];
        assert_eq!((g.minutes, g.amount_ore, g.oldest), (90, 120_000, d(3)));
        assert_eq!(g.entry_ids, ["b", "a"], "ældste post først");
    }

    #[test]
    fn poster_uden_timepris_taelles_som_tid_men_ikke_som_beloeb() {
        let r = build_radar(&[
            e("a", "k1", Some("p1"), 60, Some(80_000), 5),
            e("b", "k1", Some("p1"), 30, None, 6),
        ]);
        assert_eq!(
            (r.minutes, r.amount_ore, r.minutes_without_rate),
            (90, 80_000, 30)
        );
        assert_eq!(r.groups[0].minutes_without_rate, 30);
    }

    #[test]
    fn nulminutposter_springes_over() {
        let r = build_radar(&[e("a", "k1", None, 0, Some(80_000), 5)]);
        assert!(r.is_empty());
    }

    #[test]
    fn lige_store_beloeb_sorteres_efter_aeldste_og_er_stabile() {
        let entries = [
            e("a", "k2", None, 60, Some(50_000), 9),
            e("b", "k1", None, 60, Some(50_000), 9),
            e("c", "k3", None, 60, Some(50_000), 2),
        ];
        let r = build_radar(&entries);
        let order: Vec<_> = r.groups.iter().map(|g| g.customer_id.as_str()).collect();
        assert_eq!(order, ["k3", "k1", "k2"]);
    }
}
