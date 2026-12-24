//! "Kopiér forrige uge" (web: kopiér uge i tidsregistreringen). Hver post
//! fra ugen før lægges på samme ugedag, samme tidspunkt, med samme kunde,
//! projekt, opgave, tekst og fakturerbarhed. Klippekort vælges automatisk som
//! ved enhver ny post.
//!
//! En post, der allerede står i målugen (samme dag, kunde, projekt, tekst,
//! tidspunkt og længde), springes over. Så giver to tryk eller en kopiering
//! efter en afbrudt kopiering ikke dobbelte poster.

use chrono::{Days, NaiveDate};

use crate::backend::{Backend, DateRange, Entry, EntryInput, Result};

/// Ugen før den uge, `week_start` (mandag) begynder.
pub fn previous_week(week_start: NaiveDate) -> DateRange {
    let from = week_start - Days::new(7);
    DateRange { from, to: from + Days::new(6) }
}

fn same(a: &EntryInput, b: &Entry) -> bool {
    a.date == b.date
        && a.customer_id == b.customer_id
        && a.project_id == b.project_id
        && a.description.trim() == b.description.trim()
        && a.start == b.start
        && a.minutes == b.minutes
}

/// De poster, der skal oprettes i ugen fra `week_start`, ud fra posterne i
/// ugen før (`previous`) og dem, der allerede står i målugen (`current`).
pub fn plan(previous: &[Entry], current: &[Entry], week_start: NaiveDate) -> Vec<EntryInput> {
    let range = previous_week(week_start);
    let mut out: Vec<EntryInput> = previous
        .iter()
        .filter(|e| range.contains(e.date) && e.minutes > 0)
        .map(|e| EntryInput {
            customer_id: e.customer_id.clone(),
            project_id: e.project_id.clone(),
            task_id: e.task_id.clone(),
            description: e.description.clone(),
            date: e.date + Days::new(7),
            start: e.start,
            end: e.end,
            minutes: e.minutes,
            billable: e.billable,
        })
        .filter(|i| !current.iter().any(|c| same(i, c)))
        .collect();
    out.sort_by_key(|a| (a.date, a.start));
    out
}

/// Kopierer ugen før `week_start` ind i ugen fra `week_start`. Giver antal
/// oprettede poster og fejlen, hvis en oprettelse slog fejl undervejs (de
/// allerede oprettede bliver stående; et nyt forsøg tager resten).
pub fn copy_previous_week(b: &dyn Backend, week_start: NaiveDate) -> Result<(usize, Option<String>)> {
    let target = DateRange { from: week_start, to: week_start + Days::new(6) };
    let previous = b.entries(previous_week(week_start))?;
    let current = b.entries(target)?;
    let mut copied = 0usize;
    for input in plan(&previous, &current, week_start) {
        match b.create_entry(input) {
            Ok(_) => copied += 1,
            Err(e) => return Ok((copied, Some(e.to_string()))),
        }
    }
    Ok((copied, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveTime;

    fn d(m: u32, dd: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, m, dd).unwrap()
    }

    fn e(id: &str, date: NaiveDate, start: Option<(u32, u32)>, minutes: u32) -> Entry {
        Entry {
            id: id.into(),
            customer_id: "k1".into(),
            project_id: Some("p1".into()),
            task_id: None,
            description: "Udvikling".into(),
            date,
            start: start.map(|(h, m)| NaiveTime::from_hms_opt(h, m, 0).unwrap()),
            end: start.map(|(h, m)| NaiveTime::from_hms_opt(h, m, 0).unwrap() + chrono::Duration::minutes(minutes as i64)),
            minutes,
            billable: true,
            invoice_id: Some("faktura".into()),
        }
    }

    #[test]
    fn forrige_uge_er_mandag_til_soendag() {
        let r = previous_week(d(12, 21));
        assert_eq!((r.from, r.to), (d(12, 14), d(12, 20)));
    }

    #[test]
    fn samme_ugedag_og_tidspunkt_en_uge_senere() {
        let prev = [e("a", d(12, 14), Some((9, 0)), 90), e("b", d(12, 18), None, 30)];
        let p = plan(&prev, &[], d(12, 21));
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].date, d(12, 21));
        assert_eq!(p[0].start, NaiveTime::from_hms_opt(9, 0, 0));
        assert_eq!(p[0].minutes, 90);
        assert_eq!(p[1].date, d(12, 25));
        assert_eq!(p[1].start, None, "post uden tidspunkt forbliver uden");
    }

    #[test]
    fn allerede_kopierede_springes_over() {
        let prev = [e("a", d(12, 14), Some((9, 0)), 90), e("b", d(12, 15), Some((9, 0)), 60)];
        let already = [e("x", d(12, 21), Some((9, 0)), 90)];
        let p = plan(&prev, &already, d(12, 21));
        assert_eq!(p.len(), 1, "kun tirsdagen mangler");
        assert_eq!(p[0].date, d(12, 22));
        // En anden længde samme sted er en anden post og kopieres.
        let other = [e("y", d(12, 21), Some((9, 0)), 45)];
        assert_eq!(plan(&prev, &other, d(12, 21)).len(), 2);
    }

    /// Mod demo-backenden: forrige uges poster lander i denne uge, og et
    /// nyt forsøg opretter intet.
    #[test]
    fn kopierer_mod_backenden_uden_dubletter() {
        let mock = crate::backend::MockBackend::with_today(d(10, 26));
        let b: &dyn Backend = &mock;
        let week_start = super::super::geo::week_start(b.today());
        let this_week = DateRange { from: week_start, to: week_start + Days::new(6) };
        let before = b.entries(this_week).unwrap().len();
        let previous = b.entries(previous_week(week_start)).unwrap();
        assert!(!previous.is_empty(), "demoen har poster i forrige uge");
        let (n, err) = copy_previous_week(b, week_start).unwrap();
        assert_eq!(err, None);
        assert!(n > 0);
        assert_eq!(b.entries(this_week).unwrap().len(), before + n);
        assert_eq!(copy_previous_week(b, week_start).unwrap(), (0, None), "ingen dubletter");
    }

    #[test]
    fn poster_uden_for_forrige_uge_og_tomme_ignoreres() {
        let prev = [e("gammel", d(12, 7), Some((9, 0)), 60), e("nul", d(12, 16), None, 0)];
        assert!(plan(&prev, &[], d(12, 21)).is_empty());
    }
}
