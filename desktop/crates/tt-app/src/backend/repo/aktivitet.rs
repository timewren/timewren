//! Aktivitet oven på datalaget: dagens poster markerer blokke som
//! registreret, og "Tildel" opretter poster, før detektionen lærer.

use chrono::{DateTime, Duration, NaiveDate, NaiveTime, Utc};
use tt_data::EntryFilter;

use super::{RepoBackend, map};
use crate::backend::services::RegisteredSpan;
use crate::backend::*;

/// Nabo-blokke med højst så mange sekunder imellem bliver én post.
const JOIN_GAP_SECS: i64 = 60;

/// En post og de øjeblikke, den begynder og slutter.
pub type TimedEntry = (EntryInput, DateTime<Utc>, DateTime<Utc>);

impl RepoBackend {
    pub(super) fn activity_day_impl(&self, date: NaiveDate) -> Result<ActivityDay> {
        let (customers, projects) = self.catalog()?;
        let registered = self.registered_on(date)?;
        let detection = &self.shared.opts.detection;
        detection.set_web_catalog(self.web_catalog());
        detection.activity_day(date, &customers, &projects, &registered)
    }

    /// Det, der allerede er registreret på den lokale dag. Nabodagene er med:
    /// en post over midnat står på den dag, den begyndte, og en post fra en
    /// anden tidszone kan stå på dagen før eller efter.
    pub(super) fn registered_on(&self, date: NaiveDate) -> Result<Vec<RegisteredSpan>> {
        let filter = EntryFilter {
            start_date: Some(date - Duration::days(1)),
            end_date: Some(date + Duration::days(1)),
            ..EntryFilter::default()
        };
        let list = self.run("Posterne", self.repo().list_entries(filter))?;
        Ok(registered_spans(&list, date))
    }

    /// Fletter blokkene og alt imellem dem. Registrerede blokke og pauser
    /// kan ikke flettes ind: så kunne Tildel registrere dem igen.
    pub(super) fn merge_activity_impl(&self, date: NaiveDate, block_ids: &[Id]) -> Result<()> {
        let spans = block_spans(block_ids)?;
        if spans.len() < 2 {
            return Err(BackendError::Validation("Vælg mindst to blokke".into()));
        }
        let span = (spans[0].0, spans.iter().map(|s| s.1).max().unwrap_or(spans[0].1));
        let day = self.activity_day_impl(date)?;
        let blocked = day.blocks.iter().any(|b| {
            block_span(&b.id).is_some_and(|(a, z)| a < span.1 && span.0 < z)
                && matches!(b.status, ActivityStatus::Registered | ActivityStatus::Idle)
        });
        if blocked {
            return Err(BackendError::Validation(
                "Registrerede blokke og pauser kan ikke flettes".into(),
            ));
        }
        self.shared.opts.detection.merge_activity(span)
    }

    pub(super) fn assign_activity_impl(
        &self,
        date: NaiveDate,
        input: AssignActivity,
    ) -> Result<AssignResult> {
        if input.customer_id.trim().is_empty() && input.project_id.is_none() {
            return Err(BackendError::Validation("Vælg en kunde".into()));
        }
        let spans = block_spans(&input.block_ids)?;
        let day = self.activity_day_impl(date)?;
        for id in &input.block_ids {
            let block = day
                .blocks
                .iter()
                .find(|b| &b.id == id)
                .ok_or_else(|| BackendError::NotFound("Blokken".into()))?;
            match block.status {
                ActivityStatus::Registered => {
                    return Err(BackendError::Conflict(
                        "Blokken er allerede registreret".into(),
                    ));
                }
                ActivityStatus::Idle => {
                    return Err(BackendError::Validation(
                        "En pause kan ikke registreres som arbejde".into(),
                    ));
                }
                _ => {}
            }
        }
        // En fletning kan dække en post, der er kommet til bagefter: den tid
        // er registreret og må ikke registreres igen.
        let registered = self.tracked_spans(date)?;
        let free = subtract_spans(&join_spans(&spans, JOIN_GAP_SECS), &registered);
        let mut entries = Vec::new();
        for (a, b) in free {
            let Some((mut input, from, to)) = entry_input(date, a, b, &input) else {
                continue;
            };
            self.fill_description(&mut input);
            entries.push(self.create_entry_at(input, from, to)?);
        }
        if entries.is_empty() {
            return Err(BackendError::Validation(
                "Blokkene er kortere end ét minut".into(),
            ));
        }
        let (customers, projects) = self.catalog()?;
        self.shared.opts.detection.activity_assigned(
            &spans,
            &input.customer_id,
            input.project_id.as_deref(),
            input.remember,
            &customers,
            &projects,
        );
        let mut similar = Vec::new();
        if input.remember {
            self.shared.trigger_pattern_sync();
            similar = similar_blocks(&self.activity_day_impl(date)?, &input);
        }
        Ok(AssignResult { entries, similar })
    }
}

/// Den del af posterne, der ligger på den lokale dag `date`, som tidsrum.
/// Regnes på de gemte øjeblikke, ikke på klokkeslæt og dato.
fn registered_spans(entries: &[tt_data::TimeEntry], date: NaiveDate) -> Vec<RegisteredSpan> {
    let midnight = |d| map::local_to_utc(d, NaiveTime::MIN).timestamp();
    let (day_start, day_end) = (midnight(date), midnight(date + Duration::days(1)));
    entries
        .iter()
        .filter_map(|e| {
            let start = e.start_time?.timestamp().max(day_start);
            let end = e.end_time?.timestamp().min(day_end);
            (end > start).then(|| RegisteredSpan {
                start,
                end,
                customer_id: e.client_id.clone().filter(|c| !c.is_empty()),
                project_id: e.project_id.clone(),
            })
        })
        .collect()
}

/// Posten for tidsrummet `[a, b)` på `date` og dens øjeblikke, eller `None`,
/// hvis den er under ét minut. Minutterne er den virkelige varighed, også
/// når uret stilles imens.
pub fn entry_input(date: NaiveDate, a: i64, b: i64, input: &AssignActivity) -> Option<TimedEntry> {
    let a = a.max(map::local_to_utc(date, NaiveTime::MIN).timestamp());
    let (_, start) = local_minute(a)?;
    let (mut end_date, mut end) = local_minute(b)?;
    let mut b = b;
    if end_date > date {
        end = NaiveTime::from_hms_opt(23, 59, 0)?;
        end_date = date;
        b = local_ts(end_date, end)?;
    }
    let instant = |ts: i64| DateTime::<Utc>::from_timestamp(ts - ts.rem_euclid(60), 0);
    let (from, to) = (instant(a)?, instant(b)?);
    let minutes = (to - from).num_minutes();
    (minutes >= 1).then(|| {
        let input = EntryInput {
            customer_id: input.customer_id.clone(),
            project_id: input.project_id.clone(),
            task_id: input.task_id.clone(),
            description: input.description.clone(),
            date,
            start: Some(start),
            end: Some(end),
            minutes: minutes as u32,
            billable: input.billable,
        };
        (input, from, to)
    })
}

/// Blokke, der efter læringen foreslås til samme mål.
pub fn similar_blocks(day: &ActivityDay, input: &AssignActivity) -> Vec<Id> {
    day.blocks
        .iter()
        .filter(|b| {
            b.status == ActivityStatus::Suggested
                && b.customer_id.as_deref().unwrap_or("") == input.customer_id
                && (input.project_id.is_none() || b.project_id == input.project_id)
        })
        .map(|b| b.id.clone())
        .collect()
}
