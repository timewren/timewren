//! Ufaktureret-radar: hvor meget fakturerbar tid ligger der uden faktura, hvad
//! er den værd, og hvor gammel er den ældste post?
//!
//! Porteret fra Tauri-appens `get_unbilled_summary` (issue #15). Funktionen
//! får de poster, datalaget allerede regner for ufakturerede (fakturerbare,
//! uden faktura og uden klippekorttræk, se `Repository::uninvoiced_entries`),
//! og samler dem pr. kunde og projekt. Beløbet er minutter × timepris
//! (projekt, ellers kunde) afrundet til nærmeste øre pr. post, som på en
//! fakturalinje. Poster uden kendt timepris tælles som timer, men giver 0 kr
//! og står for sig i `minutes_without_rate`.

use std::collections::BTreeMap;

use chrono::NaiveDate;

/// Én ufaktureret registrering.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RadarEntry {
    pub id: String,
    pub customer_id: String,
    pub project_id: Option<String>,
    pub minutes: u32,
    /// Den gældende timepris i øre. `None` = ukendt.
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

/// Beløb i øre for `minutes` til `rate_ore` pr. time, afrundet til nærmeste øre
/// (halvt væk fra nul), som fakturalinjens `amount`.
pub fn amount_ore(minutes: u32, rate_ore: i64) -> i64 {
    let n = rate_ore.saturating_mul(i64::from(minutes));
    let half = 30;
    if n >= 0 {
        (n + half) / 60
    } else {
        (n - half) / 60
    }
}

/// Saml posterne pr. (kunde, projekt). Grupperne sorteres efter beløb (størst
/// først), så ældste post, så kunde og projekt, så rækkefølgen er stabil.
/// Poster uden minutter springes over.
pub fn build_radar(entries: &[RadarEntry]) -> Radar {
    let mut groups: BTreeMap<(String, Option<String>), Vec<&RadarEntry>> = BTreeMap::new();
    for e in entries.iter().filter(|e| e.minutes > 0) {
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
            g.minutes += e.minutes;
            match e.rate_ore {
                Some(rate) => g.amount_ore += amount_ore(e.minutes, rate),
                None => g.minutes_without_rate += e.minutes,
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
            minutes,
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
        assert_eq!(amount_ore(60, 85_000), 85_000);
        assert_eq!(amount_ore(90, 85_000), 127_500);
        // 1 min à 100,50 kr/t = 167,5 øre → 168.
        assert_eq!(amount_ore(1, 10_050), 168);
        assert_eq!(amount_ore(1, 10_049), 167);
        assert_eq!(amount_ore(0, 85_000), 0);
        // Kreditlinje: halvt væk fra nul.
        assert_eq!(amount_ore(1, -10_050), -168);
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
