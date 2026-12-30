//! Fakturaer og klippekort fra 0.2, gemt som den gamle app havde dem.
//!
//! Den almindelige vej (`create_invoice_draft`, `create_entry` med et kort)
//! regner beløb og saldo ud fra nutidens timepriser og poster. En faktura, der
//! er sendt, må aldrig ændre sig, så her skrives tallene direkte.

use rusqlite::Connection;
use rust_decimal::Decimal;

use super::{INVOICES, LocalRepo, insert_line, new_id, setting};
use crate::error::{DataError, Result};
use crate::events::Entity;
use crate::model::{Id, Invoice, InvoiceLine, PrepaidPackage};
use crate::money::line_money;

/// Nøglen i `settings`: id'er på flyttede fakturaer med usikre tal.
const TO_CHECK: &str = "invoices_to_check";

pub(crate) fn invoices_to_check(c: &Connection) -> Result<Vec<Id>> {
    match setting(c, TO_CHECK) {
        None => Ok(vec![]),
        Some(v) => serde_json::from_str(&v).map_err(|e| DataError::Storage(e.to_string())),
    }
}

fn save_invoices_to_check(c: &Connection, ids: &[Id]) -> Result<()> {
    let value = serde_json::to_string(ids).map_err(|e| DataError::Storage(e.to_string()))?;
    c.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [TO_CHECK, &value],
    )?;
    Ok(())
}

/// Brugeren har selv gemt linjerne, så tallene er hans.
pub(super) fn invoice_checked(c: &Connection, id: &str) -> Result<()> {
    let mut ids = invoices_to_check(c)?;
    let n = ids.len();
    ids.retain(|i| i != id);
    if ids.len() < n { save_invoices_to_check(c, &ids) } else { Ok(()) }
}

/// Frigiv de poster, hvis linje er fjernet. `before` er dem, linjerne pegede på,
/// før de blev gemt. 0.2 samlede poster med samme tekst på én linje, så en
/// faktura derfra kan dække poster uden egen linje: de følger den post, deres
/// linje peger på.
pub(super) fn release_removed(c: &Connection, invoice: &str, before: &[Id]) -> Result<()> {
    let on_a_line = "SELECT time_entry_id FROM invoice_lines WHERE invoice_id = ?1 AND time_entry_id IS NOT NULL";
    let ids = |sql: &str| -> Result<Vec<Id>> {
        Ok(c.prepare(sql)?.query_map([invoice], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    };
    let now = ids(on_a_line)?;
    let all = ids("SELECT id FROM time_entries WHERE invoice_id = ?1")?;
    let removed: Vec<&Id> = before.iter().filter(|id| !now.contains(id)).collect();
    for id in all.iter().filter(|id| !now.contains(id)) {
        let same_text = |other: &Id| -> Result<bool> {
            Ok(c.query_row(
                "SELECT a.description IS b.description AND a.client_id IS b.client_id
                 FROM time_entries a, time_entries b WHERE a.id = ?1 AND b.id = ?2",
                [id, other],
                |r| r.get(0),
            )?)
        };
        let any = |others: &[&Id]| -> Result<bool> {
            for other in others {
                if same_text(other)? {
                    return Ok(true);
                }
            }
            Ok(false)
        };
        // Er der stadig en linje med samme tekst, kan den dække posten.
        if before.contains(id)
            || now.is_empty()
            || (any(&removed)? && !any(&now.iter().collect::<Vec<_>>())?)
        {
            c.execute("UPDATE time_entries SET is_billed = 0, invoice_id = NULL WHERE id = ?1", [id])?;
        }
    }
    Ok(())
}

impl LocalRepo {
    /// Fakturaen med dens linjer. `billed` er de poster, den dækker, og
    /// timeprisen på deres linje; de kan derefter ikke faktureres igen.
    /// `check`: tallene er ikke sikre, så fakturaen må ikke sendes videre til web.
    pub fn insert_old_invoice(
        &self,
        invoice: &Invoice,
        lines: &[InvoiceLine],
        billed: &[(Id, Option<Decimal>)],
        check: bool,
    ) -> Result<()> {
        self.run_sync(|c| {
            let tx = c.transaction()?;
            INVOICES.insert(&tx, invoice)?;
            if check {
                let mut ids = invoices_to_check(&tx)?;
                ids.push(invoice.id.clone());
                save_invoices_to_check(&tx, &ids)?;
            }
            for line in lines {
                insert_line(&tx, &invoice.id, line)?;
            }
            for (entry, rate) in billed {
                tx.execute(
                    "UPDATE time_entries SET is_billed = 1, invoice_id = ?1, billable_rate = ?2
                     WHERE id = ?3 AND invoice_id IS NULL",
                    rusqlite::params![invoice.id, rate.map(|r| r.to_string()), entry],
                )?;
            }
            tx.commit()?;
            Ok(())
        })?;
        self.changed(&[Entity::Invoices, Entity::Entries]);
        Ok(())
    }

    /// Kortets forbrug, som det stod i 0.2, og de poster (med timer), der er
    /// trukket fra det. Forbruget kan være større end posternes sum.
    pub fn set_old_card_usage(&self, card: &PrepaidPackage, used: Decimal, entries: &[(Id, Decimal)]) -> Result<()> {
        let covered = used.min(card.total_hours);
        self.run_sync(|c| {
            let tx = c.transaction()?;
            tx.execute(
                "UPDATE prepaid_packages SET used_hours = ?1, remaining_hours = ?2, overdraft_hours = ?3 WHERE id = ?4",
                [&covered.to_string(), &(card.total_hours - covered).to_string(), &(used - covered).to_string(), &card.id],
            )?;
            for (entry, hours) in entries {
                tx.execute(
                    "UPDATE time_entries SET prepaid_package_id = ?1, is_prepaid = 1 WHERE id = ?2",
                    [&card.id, entry],
                )?;
                tx.execute(
                    "INSERT INTO prepaid_usage (id, prepaid_package_id, time_entry_id, hours_used, value_used, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, (SELECT created_at FROM time_entries WHERE id = ?3))",
                    [&new_id(), &card.id, entry, &hours.to_string(), &line_money(*hours, card.hourly_rate).to_string()],
                )?;
            }
            tx.commit()?;
            Ok(())
        })?;
        self.changed(&[Entity::Klippekort, Entity::Entries]);
        Ok(())
    }
}
