//! Fakturaerne fra 0.2. Beløb, moms, nummer og dato er dem, kunden har fået,
//! så de læses fra den gamle database og regnes aldrig om.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Local, Utc};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use tt_data::money::round_money;
use tt_data::{Invoice, InvoiceLine, InvoiceStatus, LocalRepo};

use super::{MigrationReport, has_column, long_day, old_date, old_utc, rows_lossy, unreadable};
use crate::i18n::{t, t_in, tf, tf_n};
use crate::ui::format;

/// Titlen uden mærket "Tjek beløbet", som kun er til brugeren selv.
pub fn title_without_mark(title: &str) -> &str {
    for lang in crate::i18n::LANGS {
        if let Some(rest) = title.strip_prefix(t_in(lang, "migrering.check_title")) {
            if rest.is_empty() {
                return rest;
            }
            if let Some(own) = rest.strip_prefix(": ") {
                return own;
            }
        }
    }
    title
}

/// Så mange dage nævnes pr. fakturalinje i beskeden.
const SHOWN: usize = 10;

/// En flyttet post, med det der skal til for at finde den på en fakturalinje.
pub(super) struct MovedEntry {
    pub old_id: String,
    pub new_id: String,
    pub client: Option<String>,
    /// Teksten, 0.2 satte på fakturalinjen.
    pub label: String,
    pub secs: i64,
    pub start: DateTime<Utc>,
    /// Sidst ændret i 0.2.
    pub changed: Option<DateTime<Utc>>,
}

/// Et gemt tal. `Err`: der står noget andet end et tal.
type Stored = Result<Option<Decimal>, ()>;

fn stored(r: &Row<'_>, column: usize) -> rusqlite::Result<Stored> {
    Ok(match r.get_ref(column)? {
        ValueRef::Null => Ok(None),
        ValueRef::Integer(n) => Ok(Some(n.into())),
        ValueRef::Real(f) => Decimal::try_from(f).map(Some).map_err(|_| ()),
        // SQLite laver selv tekst med et tal om til et tal i de her kolonner.
        ValueRef::Text(_) | ValueRef::Blob(_) => Err(()),
    })
}

struct OldInvoice {
    id: String,
    client: String,
    status: String,
    due: Option<String>,
    notes: Option<String>,
    number: Option<String>,
    created: String,
    title: Option<String>,
    subtotal: Stored,
    vat_rate: Stored,
    total: Stored,
}

struct OldLine {
    text: String,
    quantity: Stored,
    price: Stored,
    amount: Stored,
    entry: Option<String>,
}

pub(super) fn import(
    old: &Connection,
    repo: &LocalRepo,
    clients: &HashMap<String, String>,
    entries: &[MovedEntry],
    report: &mut MigrationReport,
) -> Result<(), String> {
    let number_column = if has_column(old, "invoice_drafts", "invoice_number") { "invoice_number" } else { "NULL" };
    let title = if has_column(old, "invoice_drafts", "title") { "title" } else { "NULL" };
    let (list, bad) = rows_lossy(
        old,
        &format!(
            "SELECT id, client_id, status, due_date, notes, {number_column}, created_at, {title}, subtotal, vat_rate, total
             FROM invoice_drafts ORDER BY created_at"
        ),
        0,
        |r| {
            Ok(OldInvoice {
                id: r.get(0)?,
                client: r.get(1)?,
                status: r.get(2)?,
                due: r.get(3)?,
                notes: r.get(4)?,
                number: r.get(5)?,
                created: r.get(6)?,
                title: r.get(7)?,
                subtotal: stored(r, 8)?,
                vat_rate: stored(r, 9)?,
                total: stored(r, 10)?,
            })
        },
    )?;
    unreadable(report, "invoice_drafts", bad);
    let mut billed: HashSet<&str> = HashSet::new();
    let mut unsure: Vec<UnsureLine<'_>> = vec![];
    for inv in list {
        let filled = |s: &Option<String>| s.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
        let (number, title) = (filled(&inv.number), filled(&inv.title));
        let label = number
            .clone()
            .or_else(|| title.clone())
            .unwrap_or_else(|| inv.created.get(..10).unwrap_or_default().to_owned());
        let Some(client_id) = clients.get(&inv.client).cloned() else {
            report.not_moved.other.push(tf("migrering.left.invoice", &[("name", &label)]));
            continue;
        };
        let (old_lines, bad_lines) = rows_lossy(
            old,
            &format!(
                "SELECT COALESCE(description, ''), quantity, unit_price, amount, time_entry_id
                 FROM invoice_lines WHERE invoice_id = '{}' ORDER BY sort_order, id",
                inv.id.replace('\'', "''")
            ),
            0,
            |r| {
                Ok(OldLine {
                    text: r.get(0)?,
                    quantity: stored(r, 1)?,
                    price: stored(r, 2)?,
                    amount: stored(r, 3)?,
                    entry: r.get(4)?,
                })
            },
        )?;
        let created = old_utc(&inv.created);

        // Hvilke poster dækker fakturaen? 0.2 samlede poster med samme tekst på
        // én linje og gemte kun den første.
        let (mut covered, mut missing) = (vec![], 0);
        for line in &old_lines {
            let Some(old_id) = &line.entry else { continue };
            let first = entries.iter().find(|e| e.old_id == *old_id);
            missing += usize::from(first.is_none());
            let (marked, possible) = match first.and_then(|first| proven(line, first, created, entries, &billed)) {
                Some(all) => (all, None),
                None => (first.into_iter().collect(), Some(possible(line, first, &inv.client, created, entries))),
            };
            if let Some(possible) = possible {
                unsure.push(UnsureLine { invoice: label.clone(), line: line_text(line), first, possible });
            }
            // Timeprisen på fakturaen, ikke den, kunden har i dag.
            let rate = line.price.ok().flatten().map(round_money);
            for e in marked {
                if billed.insert(&e.old_id) {
                    covered.push((e.new_id.clone(), rate));
                }
            }
        }
        if missing > 0 {
            // Fakturaen er rigtig, men posterne selv kunne ikke flyttes.
            report.not_moved.other.push(tf_n("migrering.left.invoice_lines", missing, &[("name", &label)]));
        }

        let status = match inv.status.as_str() {
            "paid" => InvoiceStatus::Paid,
            // "exported" er sendt til Billy.
            "sent" | "exported" => InvoiceStatus::Sent,
            _ => InvoiceStatus::Draft,
        };
        let issued = status != InvoiceStatus::Draft;
        let mut sums = amounts(&inv.subtotal, &old_lines);
        sums.sure &= bad_lines.is_empty();
        let (vat_rate, vat_amount, vat_sure) = vat(&inv, sums.amount);
        sums.sure &= vat_sure;
        let title = if sums.sure {
            title
        } else {
            report.not_moved.check_amount.push(match inv.total.ok().flatten().map(round_money) {
                Some(total) => tf("migrering.check_total", &[("name", &label), ("total", &with_decimals(total))]),
                None => label,
            });
            let mark = t("migrering.check_title");
            Some(title.map_or_else(|| mark.to_owned(), |old| format!("{mark}: {old}")))
        };
        let at = created.or_else(|| Some(Utc::now()));
        let invoice = Invoice {
            id: tt_data::local::new_id(),
            invoice_number: match number {
                Some(n) if issued => n,
                None if issued => t("migrering.no_number").into(),
                _ => "Kladde".into(),
            },
            client_id,
            amount: sums.amount,
            status,
            kind: Some("invoice".into()),
            issue_date: at,
            due_date: inv.due.as_deref().and_then(old_date).and_then(|d| d.and_hms_opt(0, 0, 0)).map(|d| d.and_utc()),
            // 0.2 gemte ikke, hvornår en faktura blev betalt.
            paid_date: None,
            notes: filled(&inv.notes),
            created_at: at,
            updated_at: at,
            title,
            vat_rate,
            // En kladde kan ændres, så dens moms følger beløbet.
            vat_amount: vat_amount.filter(|_| issued),
        };
        let lines: Vec<InvoiceLine> = old_lines
            .iter()
            .zip(&sums.lines)
            .map(|(old, sum)| (old.text.clone(), sum, old.entry.as_ref()))
            .chain(sums.difference.iter().map(|sum| (t("migrering.invoice_difference").to_owned(), sum, None)))
            .enumerate()
            .map(|(i, (description, sum, entry))| InvoiceLine {
                id: None,
                description,
                quantity: sum.quantity,
                unit_price: sum.price,
                amount: sum.amount,
                time_entry_id: entry.and_then(|id| entries.iter().find(|e| e.old_id == *id)).map(|e| e.new_id.clone()),
                sort_order: i as i32,
            })
            .collect();
        repo.insert_old_invoice(&invoice, &lines, &covered, !sums.sure).map_err(|e| e.to_string())?;
        report.invoices += 1;
    }
    // Til sidst, så en post, en anden linje viste sig at dække, ikke nævnes.
    report.not_moved.check_billed.extend(unsure.into_iter().map(|u| u.text(&billed)));
    Ok(())
}

/// En linje, hvis timer ikke kan forklares med de poster, der ligger i appen.
struct UnsureLine<'a> {
    invoice: String,
    line: String,
    first: Option<&'a MovedEntry>,
    possible: Vec<&'a MovedEntry>,
}

impl UnsureLine<'_> {
    fn text(&self, billed: &HashSet<&str>) -> String {
        let day = |e: &MovedEntry| long_day(e.start.with_timezone(&Local).date_naive());
        let mut out = format!("{}: {}", self.invoice, self.line);
        if let Some(first) = self.first {
            out.push_str(&format!(". {}", tf("migrering.check_marked", &[("day", &day(first))])));
        }
        let mut days: Vec<String> =
            self.possible.iter().filter(|e| !billed.contains(e.old_id.as_str())).map(|e| day(e)).collect();
        days.dedup();
        if days.len() > SHOWN {
            days.truncate(SHOWN);
            days.push("…".into());
        }
        if !days.is_empty() {
            out.push_str(&format!(". {}", tf("migrering.check_possible", &[("days", &days.join(", "))])));
        }
        out
    }
}

/// Linjens tekst og timer, som de står på fakturaen.
fn line_text(line: &OldLine) -> String {
    let hours = line.quantity.ok().flatten().filter(|q| q.is_sign_positive()).and_then(|q| (q * Decimal::ONE_HUNDRED).round().to_u32());
    match hours {
        Some(h) => format!("\"{}\", {}", line.text, format::hundredths(h)),
        None => format!("\"{}\"", line.text),
    }
}

/// Beløb med to decimaler og komma, uden valuta.
fn with_decimals(d: Decimal) -> String {
    format!("{d:.2}").replace('.', ",")
}

#[derive(Debug, PartialEq)]
struct Sum {
    quantity: Decimal,
    price: Decimal,
    amount: Decimal,
}

struct Sums {
    lines: Vec<Sum>,
    /// Ekstra linje, når linjerne ikke giver fakturaens beløb.
    difference: Option<Sum>,
    amount: Decimal,
    /// Alle tal kunne læses og passer sammen.
    sure: bool,
}

/// Fakturaens gemte beløb og linjer, der tilsammen giver netop det.
fn amounts(subtotal: &Stored, lines: &[OldLine]) -> Sums {
    let mut sure = true;
    let mut out: Vec<Sum> = lines
        .iter()
        .map(|l| {
            sure &= l.quantity.is_ok() && l.price.is_ok() && l.amount.is_ok();
            // 0.2 regnede en linje uden beløb som 0.
            let amount = round_money(l.amount.ok().flatten().unwrap_or_default());
            let (quantity, price) = match (l.quantity.ok().flatten(), l.price.ok().flatten()) {
                (Some(q), Some(p)) => (q.round_dp(4), round_money(p)),
                (Some(q), None) if !q.is_zero() => (q.round_dp(4), round_money(amount / q)),
                _ => (Decimal::ONE, amount),
            };
            Sum { quantity, price, amount }
        })
        .collect();
    let sum: Decimal = out.iter().map(|l| l.amount).sum();
    let amount = match subtotal {
        Ok(Some(s)) => round_money(*s),
        Ok(None) => sum,
        Err(()) => {
            sure = false;
            sum
        }
    };
    let diff = amount - sum;
    let mut difference = None;
    if !diff.is_zero() && !out.is_empty() {
        // 0.2 afrundede først summen, så linjerne kan mangle en øre eller to.
        let rounding = Decimal::new(1, 2) * Decimal::from(out.len());
        match out.iter_mut().max_by_key(|l| l.amount) {
            Some(largest) if diff.abs() <= rounding => largest.amount += diff,
            _ => {
                sure = false;
                difference = Some(Sum { quantity: Decimal::ONE, price: diff, amount: diff });
            }
        }
    }
    Sums { lines: out, difference, amount, sure }
}

/// Momssats, momsbeløb og om de er sikre. 0.2 gemte kun total og sats, så
/// momsen er forskellen. Passer den ikke med satsen, gemmes kun satsen, så
/// 0 % aldrig bliver til 25 %.
fn vat(inv: &OldInvoice, amount: Decimal) -> (Option<Decimal>, Option<Decimal>, bool) {
    let rate = inv.vat_rate.ok().flatten();
    let read = inv.vat_rate.is_ok() && inv.total.is_ok();
    let (Some(r), Some(total)) = (rate, inv.total.ok().flatten()) else { return (rate, None, read) };
    let vat = round_money(total) - amount;
    let expected = amount * r / Decimal::ONE_HUNDRED;
    if (vat - expected).abs() > Decimal::new(2, 2) { (rate, None, false) } else { (rate, Some(vat), true) }
}

/// Posterne, linjen beviseligt dækker, ellers `None`.
///
/// Beviset er, at samtlige poster med samme kunde og tekst som den gemte, fra
/// den og frem til fakturaen, giver linjens timer på sekundet. Er en af dem
/// ændret efter fakturaen, er dens varighed ikke længere et bevis.
fn proven<'a>(
    line: &OldLine,
    first: &'a MovedEntry,
    created: Option<DateTime<Utc>>,
    entries: &'a [MovedEntry],
    billed: &HashSet<&str>,
) -> Option<Vec<&'a MovedEntry>> {
    let want = line.quantity.ok().flatten()? * Decimal::from(3600);
    let hours = |secs: i64| (Decimal::from(secs) - want).abs() < Decimal::new(5, 1);
    let unchanged = |e: &MovedEntry| matches!((e.changed, created), (Some(at), Some(c)) if at <= c);
    if !unchanged(first) {
        return None;
    }
    if hours(first.secs) {
        return Some(vec![first]);
    }
    let all: Vec<&MovedEntry> = std::iter::once(first)
        .chain(entries.iter().filter(|e| {
            e.old_id != first.old_id
                && e.client == first.client
                && e.label == first.label
                && e.start >= first.start
                && created.is_none_or(|c| e.start <= c)
                && !billed.contains(e.old_id.as_str())
        }))
        .collect();
    (all.iter().all(|e| unchanged(e)) && hours(all.iter().map(|e| e.secs).sum())).then_some(all)
}

/// Poster, linjen også kan dække: samme kunde og linjens tekst eller den
/// gemte posts tekst.
fn possible<'a>(
    line: &OldLine,
    first: Option<&MovedEntry>,
    client: &str,
    created: Option<DateTime<Utc>>,
    entries: &'a [MovedEntry],
) -> Vec<&'a MovedEntry> {
    entries
        .iter()
        .filter(|e| {
            first.is_none_or(|f| f.old_id != e.old_id)
                && e.client.as_deref() == Some(client)
                && (e.label == line.text || first.is_some_and(|f| f.label == e.label))
                && created.is_none_or(|c| e.start <= c)
        })
        .collect()
}
