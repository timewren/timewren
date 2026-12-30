//! Versionerede migrationer (`PRAGMA user_version`). Tilføj altid en NY
//! migration nederst; ret aldrig en, der er udgivet.

use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::error::{DataError, Result};

pub const MIGRATIONS: &[&str] = &[
    // 1: hele forretningsmodellen (navne som web's schema.ts)
    r#"
    CREATE TABLE clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT, phone TEXT, company TEXT, address TEXT, city TEXT,
        postal_code TEXT, country TEXT, cvr_number TEXT, notes TEXT,
        default_hourly_rate TEXT,
        payment_terms_days INTEGER,
        rounding_enabled INTEGER, rounding_minutes INTEGER, rounding_method TEXT,
        default_billable INTEGER NOT NULL DEFAULT 1,
        color TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT, updated_at TEXT
    );
    CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        client_id TEXT REFERENCES clients(id),
        hourly_rate TEXT,
        rounding_enabled INTEGER, rounding_minutes INTEGER, rounding_method TEXT,
        fixed_price TEXT, monthly_budget_hours TEXT, budget_hours TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        start_date TEXT, end_date TEXT,
        url_patterns TEXT NOT NULL DEFAULT '[]',
        created_at TEXT, updated_at TEXT
    );
    CREATE INDEX projects_client_id_idx ON projects(client_id);
    CREATE TABLE prepaid_packages (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES clients(id),
        total_hours TEXT NOT NULL,
        used_hours TEXT NOT NULL DEFAULT '0',
        remaining_hours TEXT NOT NULL,
        hourly_rate TEXT NOT NULL,
        total_value TEXT NOT NULL,
        purchase_date TEXT,
        expiry_date TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_archived INTEGER NOT NULL DEFAULT 0,
        description TEXT,
        clip_size_minutes INTEGER,
        auto_deduct INTEGER NOT NULL DEFAULT 1,
        overdraft_policy TEXT NOT NULL DEFAULT 'block',
        overdraft_rate TEXT,
        overdraft_hours TEXT NOT NULL DEFAULT '0'
    );
    CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT, notes TEXT,
        project_id TEXT REFERENCES projects(id),
        client_id TEXT REFERENCES clients(id),
        status TEXT NOT NULL DEFAULT 'backlog',
        status_id TEXT,
        priority TEXT DEFAULT 'medium',
        deadline TEXT, completed_at TEXT,
        parent_task_id TEXT,
        position INTEGER DEFAULT 0,
        estimated_minutes INTEGER,
        created_at TEXT, updated_at TEXT
    );
    CREATE TABLE invoices (
        id TEXT PRIMARY KEY,
        invoice_number TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES clients(id),
        amount TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        kind TEXT NOT NULL DEFAULT 'invoice',
        issue_date TEXT, due_date TEXT, paid_date TEXT,
        notes TEXT,
        created_at TEXT, updated_at TEXT
    );
    CREATE TABLE time_entries (
        id TEXT PRIMARY KEY,
        project_id TEXT REFERENCES projects(id),
        client_id TEXT REFERENCES clients(id),
        prepaid_package_id TEXT REFERENCES prepaid_packages(id),
        invoice_id TEXT REFERENCES invoices(id),
        task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        description TEXT, notes TEXT,
        hours TEXT NOT NULL,
        date TEXT NOT NULL,
        start_time TEXT, end_time TEXT,
        billable_rate TEXT,
        is_billable INTEGER NOT NULL DEFAULT 1,
        is_billed INTEGER NOT NULL DEFAULT 0,
        is_prepaid INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'manual',
        client_entry_id TEXT UNIQUE,
        timer_session_id TEXT UNIQUE,
        created_at TEXT, updated_at TEXT
    );
    CREATE INDEX time_entries_date_idx ON time_entries(date);
    CREATE INDEX time_entries_client_id_idx ON time_entries(client_id);
    CREATE INDEX time_entries_project_id_idx ON time_entries(project_id);
    CREATE TABLE prepaid_usage (
        id TEXT PRIMARY KEY,
        prepaid_package_id TEXT NOT NULL REFERENCES prepaid_packages(id),
        time_entry_id TEXT REFERENCES time_entries(id),
        hours_used TEXT NOT NULL,
        overdraft_hours TEXT NOT NULL DEFAULT '0',
        value_used TEXT NOT NULL,
        created_at TEXT
    );
    CREATE INDEX prepaid_usage_entry_idx ON prepaid_usage(time_entry_id);
    CREATE TABLE invoice_lines (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        description TEXT NOT NULL,
        quantity TEXT NOT NULL DEFAULT '1',
        unit_price TEXT NOT NULL,
        amount TEXT NOT NULL,
        time_entry_id TEXT REFERENCES time_entries(id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE timer_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        state TEXT NOT NULL
    );
    CREATE TABLE matching_rules (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        pattern TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id),
        client_id TEXT REFERENCES clients(id),
        source TEXT NOT NULL,
        confirmations INTEGER NOT NULL DEFAULT 0,
        not_work INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT
    );
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
    // 2: kundens domæner (web's clients.domains), JSON-liste
    r#"
    ALTER TABLE clients ADD COLUMN domains TEXT;
    "#,
    // 3: fakturaens titel (lokal tilstand, som 0.2's invoice_drafts.title)
    r#"
    ALTER TABLE invoices ADD COLUMN title TEXT;
    "#,
    // 4: momssats (procent) og momsbeløb på fakturaer fra 0.2. NULL på alle andre.
    r#"
    ALTER TABLE invoices ADD COLUMN vat_rate TEXT;
    ALTER TABLE invoices ADD COLUMN vat_amount TEXT;
    "#,
];

/// Kopien af en ældre database ved siden af den, fx `local.db.foer-v4`.
pub fn upgrade_copy(db: &Path) -> PathBuf {
    PathBuf::from(format!("{}.foer-v{}", db.display(), MIGRATIONS.len()))
}

/// Gem databasen, som den er, før den opgraderes. Gør intet, når der ingen
/// database er, når den er ny nok, eller når kopien allerede findes.
pub fn copy_before_upgrade(db: &Path) -> Result<()> {
    let copy = upgrade_copy(db);
    if !db.is_file() || copy.exists() {
        return Ok(());
    }
    let conn = Connection::open(db)?;
    let version: u32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version == 0 || version as usize >= MIGRATIONS.len() {
        return Ok(());
    }
    // Flyttes på plads til sidst, så en halv kopi aldrig ligner en hel.
    let half = PathBuf::from(format!("{}.tmp", copy.display()));
    let _ = std::fs::remove_file(&half);
    conn.execute("VACUUM INTO ?1", [half.to_string_lossy().as_ref()])?;
    std::fs::rename(&half, &copy).map_err(|e| DataError::Storage(e.to_string()))
}

/// Kør manglende migrationer, hver i sin egen transaktion.
pub fn migrate(conn: &mut Connection) -> Result<u32> {
    let current: u32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let version = i as u32 + 1;
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
        log::info!("lokal database migreret til version {version}");
    }
    Ok(MIGRATIONS.len() as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_once_and_is_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        assert_eq!(migrate(&mut conn).unwrap(), MIGRATIONS.len() as u32);
        assert_eq!(migrate(&mut conn).unwrap(), MIGRATIONS.len() as u32);
        let v: u32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, MIGRATIONS.len() as u32);
    }

    /// En database, som 0.2.35 efterlader den (version 3), med en faktura.
    fn fra_0_2_35(db: &Path) -> Connection {
        let conn = Connection::open(db).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        for sql in &MIGRATIONS[..3] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 3).unwrap();
        conn.execute_batch(OLD_ROWS).unwrap();
        conn
    }

    const OLD_ROWS: &str = "INSERT INTO clients (id, name) VALUES ('k', 'Kunden');
         INSERT INTO invoices (id, invoice_number, client_id, amount, status, kind, title) VALUES ('f', 'INV-001', 'k', '900.00', 'sent', 'invoice', 'Maj');
         INSERT INTO time_entries (id, client_id, description, hours, date, billable_rate) VALUES ('p', 'k', 'Arbejde', '1', '2026-05-04', '900');
         INSERT INTO invoice_lines (id, invoice_id, description, unit_price, amount, time_entry_id) VALUES ('l', 'f', 'Arbejde', '900', '900.00', 'p');";

    fn alt(conn: &Connection) -> Vec<String> {
        let mut out = vec![];
        for (table, columns) in [
            ("clients", "id, name"),
            ("invoices", "id, invoice_number, client_id, amount, status, kind, title, issue_date, notes"),
            ("time_entries", "id, client_id, description, hours, date, billable_rate, is_billed"),
            ("invoice_lines", "id, invoice_id, description, quantity, unit_price, amount, time_entry_id"),
        ] {
            let mut st = conn.prepare(&format!("SELECT {columns} FROM {table}")).unwrap();
            let n = st.column_count();
            let rows = st.query_map([], |r| (0..n).map(|i| r.get::<_, rusqlite::types::Value>(i)).collect::<rusqlite::Result<Vec<_>>>());
            out.extend(rows.unwrap().map(|r| format!("{table}: {:?}", r.unwrap())));
        }
        out
    }

    fn version(conn: &Connection) -> u32 {
        conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap()
    }

    fn aabn(db: &Path) -> crate::LocalRepo {
        let device = crate::DeviceInfo {
            device_id: "test".into(),
            device_name: "test".into(),
            os: "macos".into(),
            app_version: "test".into(),
        };
        crate::LocalRepo::open(db, device).unwrap()
    }

    #[test]
    fn en_database_fra_0_2_35_opgraderes_med_alt_i_behold() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("local.db");
        let before = alt(&fra_0_2_35(&db));
        assert_eq!(before.len(), 4);
        drop(aabn(&db));
        let conn = Connection::open(&db).unwrap();
        assert_eq!((version(&conn), alt(&conn)), (4, before.clone()));
        let vat: (Option<String>, Option<String>) =
            conn.query_row("SELECT vat_rate, vat_amount FROM invoices", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(vat, (None, None), "gamle fakturaer får ingen gættet moms");

        // Kopien er databasen før opgraderingen og overskrives ikke senere.
        let copy = upgrade_copy(&db);
        assert_eq!((version(&Connection::open(&copy).unwrap()), alt(&Connection::open(&copy).unwrap())), (3, before));
        conn.execute("DELETE FROM invoice_lines", []).unwrap();
        drop(aabn(&db));
        assert_eq!(alt(&Connection::open(&copy).unwrap()).len(), 4);

        // 0.2.35 navngiver selv sine kolonner, så den kan stadig skrive.
        conn.execute_batch(&OLD_ROWS.replace("'k'", "'k2'").replace("'f'", "'f2'").replace("'p'", "'p2'").replace("'l'", "'l2'")).unwrap();
    }

    #[test]
    fn en_ny_database_faar_ingen_kopi() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("local.db");
        drop(aabn(&db));
        drop(aabn(&db));
        assert!(!upgrade_copy(&db).exists());
    }

    #[test]
    fn en_afbrudt_opgradering_oedelaegger_intet() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("local.db");
        let conn = fra_0_2_35(&db);
        let before = alt(&conn);
        // Appen lukkes midt i opgraderingen, efter det første felt.
        conn.execute_batch("BEGIN; ALTER TABLE invoices ADD COLUMN vat_rate TEXT;").unwrap();
        drop(conn);
        // En halv kopi fra samme afbrydelse.
        std::fs::write(format!("{}.tmp", upgrade_copy(&db).display()), "halv").unwrap();
        assert_eq!(version(&Connection::open(&db).unwrap()), 3);
        drop(aabn(&db));
        let conn = Connection::open(&db).unwrap();
        assert_eq!((version(&conn), alt(&conn)), (4, before));
        assert_eq!(version(&Connection::open(upgrade_copy(&db)).unwrap()), 3);
    }

    #[test]
    fn en_kopi_der_ikke_kan_laves_stopper_ikke_appen() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("local.db");
        let before = alt(&fra_0_2_35(&db));
        // En mappe på kopiens plads kan ikke erstattes af en fil.
        let half = format!("{}.tmp", upgrade_copy(&db).display());
        std::fs::create_dir(&half).unwrap();
        std::fs::write(Path::new(&half).join("x"), "").unwrap();
        drop(aabn(&db));
        let conn = Connection::open(&db).unwrap();
        assert_eq!((version(&conn), alt(&conn)), (4, before));
    }
}
