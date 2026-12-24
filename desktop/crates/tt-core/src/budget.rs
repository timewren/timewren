//! Projektbudget: forbrug i procent, niveau (ok, advarsel, grænse) og en
//! prognose for, hvornår budgettet er brugt.
//!
//! Porteret fra Tauri-appens `src-tauri/src/budget.rs` (issue #17). Budgettet
//! er et antal minutter på projektet (`Project::budget_minutes`); desktop-appen
//! regner lokalt, uden nyt serverkald. Et beløbsbudget findes ikke i
//! datamodellen (web's projekter har kun timer), så det er ikke med her.
//!
//! Advarselsgrænsen er 80 %, budgetgrænsen 100 % (som i Tauri-appen). Én
//! varsling pr. niveau: [`should_alert`] siger ja, når niveauet stiger, og
//! kalderen gemmer det senest varslede niveau pr. projekt.

use chrono::{Days, NaiveDate};

/// Standard for advarselsniveauet i procent af budgettet.
pub const DEFAULT_WARN_PERCENT: f64 = 80.0;
/// Standard for grænseniveauet i procent af budgettet.
pub const DEFAULT_LIMIT_PERCENT: f64 = 100.0;

/// Hvor langt projektet er nået. Rækkefølgen er alvoren (`Ok` < `Warning` < `Limit`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BudgetLevel {
    /// Under advarselsgrænsen.
    Ok,
    /// Ved eller over advarselsgrænsen, men under budgettet.
    Warning,
    /// Budgettet er brugt eller overskredet.
    Limit,
}

/// Et projekts forbrug set mod budgettet.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BudgetStatus {
    pub used_minutes: u32,
    pub budget_minutes: u32,
    /// Forbrug i procent af budgettet (kan overstige 100).
    pub percent: f64,
    pub level: BudgetLevel,
    /// Dagen budgettet er (eller blev) brugt, hvis tempoet holder. `None`
    /// uden forbrug eller uden første post.
    pub forecast: Option<NaiveDate>,
}

impl BudgetStatus {
    /// Procenten som helt tal, afrundet ned (til visning).
    pub fn percent_floor(&self) -> u32 {
        self.percent.floor().clamp(0.0, f64::from(u32::MAX)) as u32
    }

    /// Er budgettet brugt op eller overskredet?
    pub fn is_reached(&self) -> bool {
        self.percent >= 100.0
    }
}

/// Niveauet for en procent. Ugyldige grænser (NaN) giver `Ok`.
pub fn level_for(percent: f64, warn_percent: f64, limit_percent: f64) -> BudgetLevel {
    if percent >= limit_percent {
        BudgetLevel::Limit
    } else if percent >= warn_percent {
        BudgetLevel::Warning
    } else {
        BudgetLevel::Ok
    }
}

/// Dagen budgettet er brugt, hvis forbruget fortsætter i samme tempo som siden
/// første post: `første + ceil(dage siden første × 100 / procent) − 1`.
/// `None` uden forbrug, uden første post, når første post ligger efter i dag,
/// eller når datoen ville ligge urimeligt langt ude.
pub fn forecast_date(
    first: Option<NaiveDate>,
    today: NaiveDate,
    percent: f64,
) -> Option<NaiveDate> {
    let first = first?;
    if !percent.is_finite() || percent <= 0.0 || first > today {
        return None;
    }
    let elapsed = (today - first).num_days() + 1;
    let days = (elapsed as f64 * 100.0 / percent).ceil();
    if days > 365_000.0 {
        return None;
    }
    first.checked_add_days(Days::new(days as u64 - 1))
}

/// Projektets status. `None` uden budget (0 minutter tæller som intet budget).
pub fn budget_status(
    used_minutes: u32,
    budget_minutes: Option<u32>,
    first_entry: Option<NaiveDate>,
    today: NaiveDate,
) -> Option<BudgetStatus> {
    let budget = budget_minutes.filter(|b| *b > 0)?;
    let percent = f64::from(used_minutes) / f64::from(budget) * 100.0;
    Some(BudgetStatus {
        used_minutes,
        budget_minutes: budget,
        percent,
        level: level_for(percent, DEFAULT_WARN_PERCENT, DEFAULT_LIMIT_PERCENT),
        forecast: forecast_date(first_entry, today, percent),
    })
}

/// Skal der varsles nu? Kun når niveauet er steget over det senest varslede
/// (`None` = intet varslet endnu) og er mere end `Ok`. Når kalderen gemmer
/// `current` hver gang, genarmes varslingen, hvis forbruget falder igen, eller
/// budgettet fjernes og sættes på ny (gem da `None`).
pub fn should_alert(last_alerted: Option<BudgetLevel>, current: BudgetLevel) -> bool {
    current > BudgetLevel::Ok && current > last_alerted.unwrap_or(BudgetLevel::Ok)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, m, day).unwrap()
    }

    #[test]
    fn niveauer_foelger_graenserne() {
        assert_eq!(level_for(79.9, 80.0, 100.0), BudgetLevel::Ok);
        assert_eq!(level_for(80.0, 80.0, 100.0), BudgetLevel::Warning);
        assert_eq!(level_for(99.9, 80.0, 100.0), BudgetLevel::Warning);
        assert_eq!(level_for(100.0, 80.0, 100.0), BudgetLevel::Limit);
        assert_eq!(level_for(250.0, 80.0, 100.0), BudgetLevel::Limit);
        assert_eq!(level_for(f64::NAN, 80.0, 100.0), BudgetLevel::Ok);
    }

    #[test]
    fn uden_budget_er_der_ingen_status() {
        assert!(budget_status(600, None, None, d(8, 5)).is_none());
        assert!(budget_status(600, Some(0), None, d(8, 5)).is_none());
    }

    #[test]
    fn otte_af_ti_timer_er_en_advarsel() {
        // Tauri-testen: 2 t af 2,5 t = 80 %.
        let s = budget_status(120, Some(150), Some(d(8, 1)), d(8, 5)).unwrap();
        assert_eq!(s.percent, 80.0);
        assert_eq!(s.level, BudgetLevel::Warning);
        assert!(!s.is_reached());
        assert_eq!(s.percent_floor(), 80);
    }

    #[test]
    fn prognosen_ud_fra_tempoet() {
        // 80 % efter 5 dage: 5 × 100 / 80 = 6,25 → 7 dage, dvs. d. 7.
        assert_eq!(forecast_date(Some(d(8, 1)), d(8, 5), 80.0), Some(d(8, 7)));
        // Brugt op: datoen ligger i fortiden (første + 2 dage ... d. 2).
        assert_eq!(forecast_date(Some(d(8, 1)), d(8, 5), 250.0), Some(d(8, 2)));
        // Samme dag som første post.
        assert_eq!(forecast_date(Some(d(8, 5)), d(8, 5), 50.0), Some(d(8, 6)));
    }

    #[test]
    fn ingen_prognose_uden_grundlag() {
        assert_eq!(forecast_date(None, d(8, 5), 50.0), None);
        assert_eq!(forecast_date(Some(d(8, 1)), d(8, 5), 0.0), None);
        assert_eq!(forecast_date(Some(d(8, 1)), d(8, 5), f64::NAN), None);
        // Første post i fremtiden (som Tauri-testen med starttid efter i dag).
        assert_eq!(forecast_date(Some(d(8, 6)), d(8, 5), 50.0), None);
        // Næsten intet forbrug: urimeligt langt ude.
        assert_eq!(forecast_date(Some(d(8, 1)), d(8, 5), 0.000_001), None);
    }

    #[test]
    fn varsler_kun_ved_stigende_niveau() {
        use BudgetLevel::*;
        assert!(!should_alert(None, Ok));
        assert!(should_alert(None, Warning));
        assert!(should_alert(None, Limit));
        assert!(!should_alert(Some(Warning), Warning));
        assert!(should_alert(Some(Warning), Limit));
        assert!(!should_alert(Some(Limit), Limit));
        assert!(!should_alert(Some(Limit), Warning));
        assert!(should_alert(Some(Ok), Warning));
    }

    /// Som Tauri-testen "removing_and_restoring_budgets_rearms_critical_alert":
    /// kalderen gemmer niveauet hver gang og `None`, når budgettet fjernes.
    #[test]
    fn genarmes_naar_budgettet_fjernes_og_saettes_igen() {
        let mut last: Option<BudgetLevel> = None;
        let mut sent = vec![];
        // (budget i minutter, brugt)
        for budget in [Some(60), None, Some(60), Some(1_000), Some(60)] {
            let status = budget_status(120, budget, Some(d(8, 1)), d(8, 5));
            match status {
                Some(s) => {
                    if should_alert(last, s.level) {
                        sent.push(s.level);
                    }
                    last = Some(s.level);
                }
                None => last = None,
            }
        }
        // Limit, (fjernet), Limit igen, så Ok (genarmet), så Limit igen.
        assert_eq!(
            sent,
            [BudgetLevel::Limit, BudgetLevel::Limit, BudgetLevel::Limit]
        );
    }
}
