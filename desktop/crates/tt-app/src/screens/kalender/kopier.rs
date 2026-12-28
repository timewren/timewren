//! "Kopiér forrige uge" (web: kopiér uge i tidsregistreringen). Hver post
//! fra ugen før lægges på samme ugedag, samme tidspunkt, med samme kunde,
//! projekt, opgave, tekst og fakturerbarhed. Klippekort vælges automatisk som
//! ved enhver ny post.
//!
//! En post, der allerede står i målugen (samme dag, kunde, projekt, tekst,
//! tidspunkt og længde), springes over. Så giver to tryk eller en kopiering
//! efter en afbrudt kopiering ikke dobbelte poster. Hver post i målugen dækker
//! kun én post fra ugen før, så to ens poster bliver til to.
//!
//! Går en af de to nætter hen over et skift til eller fra sommertid, er de
//! samme klokkeslæt ikke lige lange. Kopien får længden på sin egen dag.
//! Starter posten i timen, der ikke findes, når sommertiden begynder, rykkes
//! den en time og beholder sin længde.

use chrono::{Days, NaiveDate, NaiveTime, Timelike};

use crate::backend::aktivitet::{local_minute, local_ts};
use crate::backend::{Backend, DateRange, Entry, EntryInput, Result, real_span_minutes};

/// Ugen før den uge, `week_start` (mandag) begynder.
pub fn previous_week(week_start: NaiveDate) -> DateRange {
    let from = week_start - Days::new(7);
    DateRange { from, to: from + Days::new(6) }
}

/// `source` er længden på posten i ugen før. Den gælder også: tidligere fik
/// kopien altid den, også hen over et skift.
fn same(a: &EntryInput, source: u32, b: &Entry) -> bool {
    a.date == b.date
        && a.customer_id == b.customer_id
        && a.project_id == b.project_id
        && a.description.trim() == b.description.trim()
        && a.start == b.start
        && (a.minutes == b.minutes
            || (a.end == b.end && (b.minutes == source || (follows_clock(a) && follows_clock(&input(b))))))
}

/// Er længden den mellem klokkeslættene, regnet som virkelig tid eller (som
/// tidligere) som forskellen på dem? Et minut til forskel er sekunder, der er
/// rundet, eller 24.00, som vises som 23.59.
fn follows_clock(e: &EntryInput) -> bool {
    let Some((s, t)) = e.start.zip(e.end) else {
        return false;
    };
    let clock = (t - s).num_minutes() + if t <= s { 24 * 60 } else { 0 };
    let minutes = i64::from(e.minutes);
    let near = |span: i64| (minutes - span).abs() <= 1;
    near(clock) || real_span_minutes(e.date, s, t).is_some_and(near)
}

fn input(e: &Entry) -> EntryInput {
    EntryInput {
        customer_id: e.customer_id.clone(),
        project_id: e.project_id.clone(),
        task_id: e.task_id.clone(),
        description: e.description.clone(),
        date: e.date,
        start: e.start,
        end: e.end,
        minutes: e.minutes,
        billable: e.billable,
    }
}

/// Findes klokkeslættet på dagen? Øjeblikket skal også vises som det samme
/// klokkeslæt: 02.00 natten til sommertid gemmes og vises som 03.00.
fn exists(date: NaiveDate, time: NaiveTime) -> bool {
    let hm = |t: NaiveTime| (t.hour(), t.minute());
    local_ts(date, time)
        .and_then(local_minute)
        .is_some_and(|(d, t)| d == date && hm(t) == hm(time))
}

/// Posten en uge senere. En længde, der følger klokkeslættene, regnes igen på
/// den nye dag; et timetal, brugeren selv har skrevet, står.
fn week_later(e: &Entry) -> EntryInput {
    let mut new = input(e);
    new.date = e.date + Days::new(7);
    // Starter den i timen, der ikke findes natten til sommertid, rykkes hele
    // posten en time, som starten alligevel bliver, når den gemmes.
    if let Some((s, t)) = e.start.zip(e.end)
        && !exists(new.date, s)
    {
        let hour = chrono::Duration::hours(1);
        (new.start, new.end) = (Some(s + hour), Some(t + hour));
        return new;
    }
    if let Some((s, t)) = e.start.zip(e.end)
        && follows_clock(&input(e))
        && let (Some(old), Some(real)) = (real_span_minutes(e.date, s, t), real_span_minutes(new.date, s, t))
        && old != real
    {
        let minutes = i64::from(e.minutes);
        let real = if (minutes - old).abs() <= 1 { minutes + real - old } else { real };
        new.minutes = u32::try_from(real).unwrap_or(e.minutes);
    }
    new
}

/// De poster, der skal oprettes i ugen fra `week_start`, ud fra posterne i
/// ugen før (`previous`) og dem, der allerede står i målugen (`current`).
pub fn plan(previous: &[Entry], current: &[Entry], week_start: NaiveDate) -> Vec<EntryInput> {
    let range = previous_week(week_start);
    let mut missing: Vec<(EntryInput, u32)> = previous
        .iter()
        .filter(|e| range.contains(e.date) && e.minutes > 0)
        .map(|e| (week_later(e), e.minutes))
        .collect();
    // Hver post i målugen bruges højst én gang. De helt ens parres først, så
    // en post ikke dækker en anden, der kun ligner (opgave, fakturerbarhed).
    let mut unused: Vec<&Entry> = current.iter().collect();
    for exact in [true, false] {
        missing.retain(|(i, source)| {
            let hit = unused.iter().position(|c| {
                same(i, *source, c) && (!exact || (i.task_id == c.task_id && i.billable == c.billable))
            });
            hit.map(|ix| unused.swap_remove(ix)).is_none()
        });
    }
    let mut missing: Vec<EntryInput> = missing.into_iter().map(|(i, _)| i).collect();
    missing.sort_by_key(|a| (a.date, a.start));
    missing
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

    /// #118: hver post i målugen dækker kun én post fra forrige uge.
    #[test]
    fn to_ens_poster_kraever_to_i_maalugen() {
        let prev = [e("a", d(12, 14), None, 30), e("b", d(12, 14), None, 30)];
        let already = [e("x", d(12, 21), None, 30), e("y", d(12, 21), None, 30)];
        assert_eq!(plan(&prev, &[], d(12, 21)).len(), 2);
        assert_eq!(plan(&prev, &already[..1], d(12, 21)).len(), 1, "den ene mangler");
        assert!(plan(&prev, &already, d(12, 21)).is_empty());
    }

    /// To poster, der kun adskiller sig på fakturerbarhed: det er den
    /// manglende, der oprettes, ikke en kopi af den, der allerede står der.
    #[test]
    fn den_manglende_af_to_naesten_ens_oprettes() {
        let prev = [
            e("a", d(12, 14), None, 30),
            Entry { billable: false, ..e("b", d(12, 14), None, 30) },
        ];
        let already = [Entry { billable: false, ..e("x", d(12, 21), None, 30) }];
        let p = plan(&prev, &already, d(12, 21));
        assert_eq!(p.len(), 1);
        assert!(p[0].billable, "den fakturerbare mangler");
    }

    /// En kopi, der bagefter har fået en anden opgave eller fakturerbarhed,
    /// dækker stadig sin post.
    #[test]
    fn rettet_kopi_kopieres_ikke_igen() {
        let prev = [e("a", d(12, 14), None, 30)];
        let already = [Entry {
            billable: false,
            task_id: Some("o1".into()),
            ..e("x", d(12, 21), None, 30)
        }];
        assert!(plan(&prev, &already, d(12, 21)).is_empty());
    }

    /// #118: fejler nummer to af to ens poster, tager næste forsøg den med.
    #[test]
    fn nyt_forsoeg_tager_den_ens_post_der_fejlede() {
        let mock = crate::backend::MockBackend::with_today(d(10, 26));
        let b: &dyn Backend = &mock;
        // To uger uden demodata, så kun de to poster er i spil.
        let week_start = d(12, 21);
        let this_week = DateRange { from: week_start, to: week_start + Days::new(6) };
        assert!(b.entries(previous_week(week_start)).unwrap().is_empty());
        assert!(b.entries(this_week).unwrap().is_empty());
        let input = EntryInput {
            customer_id: b.customers(false).unwrap()[0].id.clone(),
            project_id: None,
            task_id: None,
            description: "Udvikling".into(),
            date: d(12, 14),
            start: None,
            end: None,
            minutes: 30,
            billable: true,
        };
        b.create_entry(input.clone()).unwrap();
        b.create_entry(input).unwrap();

        let limit = crate::backend::BackendError::PlanLimit("Grænsen er nået".into());
        mock.fail_entries_after(Some((1, limit)));
        let (n, err) = copy_previous_week(b, week_start).unwrap();
        assert_eq!(n, 1);
        assert!(err.is_some(), "nummer to fejlede");

        mock.fail_entries_after(None);
        assert_eq!(copy_previous_week(b, week_start).unwrap(), (1, None), "den manglende oprettes");
        assert_eq!(b.entries(this_week).unwrap().len(), 2);
        assert_eq!(copy_previous_week(b, week_start).unwrap(), (0, None), "ingen dubletter");
    }

    #[test]
    fn poster_uden_for_forrige_uge_og_tomme_ignoreres() {
        let prev = [e("gammel", d(12, 7), Some((9, 0)), 60), e("nul", d(12, 16), None, 0)];
        assert!(plan(&prev, &[], d(12, 21)).is_empty());
    }
}
