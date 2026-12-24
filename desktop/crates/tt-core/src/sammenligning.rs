//! Periodesammenligning i rapporter: den foregående periode, ændring i timer og
//! procent, og en række-for-række-sammenligning, der også finder grupper, som
//! kun findes i den ene periode.
//!
//! Porteret fra Tauri-appens rapportsammenligning (issue #4: `comparisonRange`
//! i `src/lib/reportComparison.ts` og `delta`/`group_deltas` i
//! `commands/reports.rs`). Alt regnes på kalenderdatoer og minutter; kalderen
//! henter selv rapporten for sammenligningsperioden.

use std::collections::BTreeMap;

use chrono::{Days, Months, NaiveDate};

/// Hvad der sammenlignes med.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Comparison {
    /// Perioden lige før, med samme antal kalenderdage.
    Previous,
    /// Samme datoer en måned tidligere (kortet ned til månedens sidste dag).
    LastMonth,
}

/// Sammenligningsperioden for `from..=to` (begge inklusive). `None`, hvis
/// perioden er ugyldig (`from` efter `to`) eller datoen ligger uden for
/// kalenderen.
pub fn comparison_range(
    from: NaiveDate,
    to: NaiveDate,
    mode: Comparison,
) -> Option<(NaiveDate, NaiveDate)> {
    if from > to {
        return None;
    }
    match mode {
        Comparison::Previous => {
            let days = (to - from).num_days() + 1;
            let prev_to = from.checked_sub_days(Days::new(1))?;
            let prev_from = from.checked_sub_days(Days::new(u64::try_from(days).ok()?))?;
            Some((prev_from, prev_to))
        }
        Comparison::LastMonth => Some((
            from.checked_sub_months(Months::new(1))?,
            to.checked_sub_months(Months::new(1))?,
        )),
    }
}

/// Ændring fra den forrige til den nuværende værdi.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Delta {
    /// Nuværende minus forrige, i minutter.
    pub minutes: i64,
    /// Ændring i procent af den forrige. `None`, når den forrige er 0 (der
    /// kan ikke regnes en procent af nul; vis kun ændringen i timer).
    pub percent: Option<f64>,
}

impl Delta {
    /// Er der ingen ændring?
    pub fn is_zero(&self) -> bool {
        self.minutes == 0
    }
}

/// Ændringen fra `previous` til `current` minutter.
pub fn delta(current: u32, previous: u32) -> Delta {
    let minutes = i64::from(current) - i64::from(previous);
    Delta {
        minutes,
        percent: (previous != 0).then(|| minutes as f64 / f64::from(previous) * 100.0),
    }
}

/// Procenten som helt tal til visning (afrundet til nærmeste, halvt væk fra nul).
pub fn percent_label(percent: f64) -> i64 {
    percent.round() as i64
}

/// Én gruppe (kunde, projekt eller dag) i en periode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    pub key: String,
    pub label: String,
    pub minutes: u32,
    pub billable_minutes: u32,
}

/// En gruppe set i begge perioder.
#[derive(Debug, Clone, PartialEq)]
pub struct GroupDelta {
    pub key: String,
    /// Navnet i den nuværende periode, ellers i den forrige (omdøbt eller væk).
    pub label: String,
    pub current_minutes: u32,
    pub previous_minutes: u32,
    pub minutes: Delta,
    pub billable: Delta,
}

/// Sammenlign grupperne på nøgle. En gruppe, der kun findes i den ene periode,
/// regnes som 0 i den anden. Rækkefølgen er størst nuværende tid først, så
/// størst tidligere tid, så nøgle (stabil).
pub fn group_deltas(current: &[Group], previous: &[Group]) -> Vec<GroupDelta> {
    // (label, nuværende, nuværende fakt., forrige, forrige fakt.)
    let mut rows: BTreeMap<&str, (&str, u32, u32, u32, u32)> = BTreeMap::new();
    for g in previous {
        let r = rows.entry(&g.key).or_insert((&g.label, 0, 0, 0, 0));
        r.3 += g.minutes;
        r.4 += g.billable_minutes;
    }
    for g in current {
        let r = rows.entry(&g.key).or_insert((&g.label, 0, 0, 0, 0));
        r.0 = &g.label;
        r.1 += g.minutes;
        r.2 += g.billable_minutes;
    }
    let mut out: Vec<GroupDelta> = rows
        .into_iter()
        .map(|(key, (label, cur, cur_b, prev, prev_b))| GroupDelta {
            key: key.to_owned(),
            label: label.to_owned(),
            current_minutes: cur,
            previous_minutes: prev,
            minutes: delta(cur, prev),
            billable: delta(cur_b, prev_b),
        })
        .collect();
    out.sort_by(|a, b| {
        b.current_minutes
            .cmp(&a.current_minutes)
            .then_with(|| b.previous_minutes.cmp(&a.previous_minutes))
            .then_with(|| a.key.cmp(&b.key))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    fn g(key: &str, label: &str, minutes: u32, billable: u32) -> Group {
        Group {
            key: key.into(),
            label: label.into(),
            minutes,
            billable_minutes: billable,
        }
    }

    #[test]
    fn forrige_periode_har_samme_antal_dage() {
        // En uge (man-søn) → ugen før.
        assert_eq!(
            comparison_range(d(2026, 6, 8), d(2026, 6, 14), Comparison::Previous),
            Some((d(2026, 6, 1), d(2026, 6, 7)))
        );
        // Én dag.
        assert_eq!(
            comparison_range(d(2026, 6, 8), d(2026, 6, 8), Comparison::Previous),
            Some((d(2026, 6, 7), d(2026, 6, 7)))
        );
        // Hen over årsskiftet.
        assert_eq!(
            comparison_range(d(2026, 1, 1), d(2026, 1, 31), Comparison::Previous),
            Some((d(2025, 12, 1), d(2025, 12, 31)))
        );
    }

    #[test]
    fn samme_datoer_sidste_maaned_kortes_til_maanedens_sidste_dag() {
        assert_eq!(
            comparison_range(d(2026, 6, 8), d(2026, 6, 14), Comparison::LastMonth),
            Some((d(2026, 5, 8), d(2026, 5, 14)))
        );
        // 31. marts → 28. februar (2026 er ikke skudår).
        assert_eq!(
            comparison_range(d(2026, 3, 1), d(2026, 3, 31), Comparison::LastMonth),
            Some((d(2026, 2, 1), d(2026, 2, 28)))
        );
        assert_eq!(
            comparison_range(d(2026, 1, 15), d(2026, 1, 20), Comparison::LastMonth),
            Some((d(2025, 12, 15), d(2025, 12, 20)))
        );
    }

    #[test]
    fn ugyldig_periode_giver_ingen_sammenligning() {
        assert_eq!(
            comparison_range(d(2026, 6, 14), d(2026, 6, 8), Comparison::Previous),
            None
        );
        assert_eq!(
            comparison_range(d(2026, 6, 14), d(2026, 6, 8), Comparison::LastMonth),
            None
        );
    }

    #[test]
    fn delta_haandterer_nul_og_fald() {
        // Tauri-testen: 12 t mod 10 t = +20 %, 0 mod 4 = −100 %, 3 mod 0 = ingen procent.
        assert_eq!(
            delta(720, 600),
            Delta {
                minutes: 120,
                percent: Some(20.0)
            }
        );
        assert_eq!(
            delta(0, 240),
            Delta {
                minutes: -240,
                percent: Some(-100.0)
            }
        );
        assert_eq!(
            delta(180, 0),
            Delta {
                minutes: 180,
                percent: None
            }
        );
        let nul = delta(0, 0);
        assert!(nul.is_zero());
        assert_eq!(nul.percent, None);
        assert_eq!(delta(600, 600).percent, Some(0.0));
    }

    #[test]
    fn procent_vises_afrundet() {
        assert_eq!(percent_label(33.333), 33);
        assert_eq!(percent_label(-33.5), -34);
        assert_eq!(percent_label(0.4), 0);
    }

    #[test]
    fn grupper_der_kun_findes_i_den_ene_periode_tages_med() {
        let rows = group_deltas(
            &[g("ny", "Ny", 180, 120)],
            &[g("gammel", "Gammel", 300, 240)],
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].key, "ny");
        assert_eq!(
            rows[0].minutes,
            Delta {
                minutes: 180,
                percent: None
            }
        );
        assert_eq!(rows[1].key, "gammel");
        assert_eq!(rows[1].minutes.minutes, -300);
        assert_eq!(rows[1].billable.minutes, -240);
        assert_eq!(rows[1].current_minutes, 0);
    }

    #[test]
    fn grupper_matches_paa_noegle_ogsaa_naar_navnet_er_aendret() {
        let rows = group_deltas(
            &[g("", "Uden projekt", 360, 240), g("p1", "Omdøbt", 720, 480)],
            &[
                g("p1", "Gammelt navn", 600, 480),
                g("", "Uden projekt", 180, 120),
            ],
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].key, "p1");
        assert_eq!(rows[0].label, "Omdøbt", "navnet fra den nuværende periode");
        assert_eq!(rows[0].minutes.minutes, 120);
        assert_eq!(rows[0].billable.percent, Some(0.0));
        assert_eq!(rows[1].key, "");
        assert_eq!(rows[1].minutes.percent, Some(100.0));
    }

    #[test]
    fn navn_fra_den_forrige_periode_naar_gruppen_er_vaek() {
        let rows = group_deltas(&[], &[g("p1", "Gammelt navn", 60, 60)]);
        assert_eq!(rows[0].label, "Gammelt navn");
    }
}
