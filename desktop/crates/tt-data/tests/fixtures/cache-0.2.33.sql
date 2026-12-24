-- Cloud-cachen, som 0.2.33 skrev den (skema 3), med en post i køen og en afvist.
    CREATE TABLE cache (
        key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        json TEXT NOT NULL,
        stale INTEGER NOT NULL DEFAULT 0,
        fetched_at TEXT NOT NULL
    );
    CREATE INDEX cache_kind_idx ON cache(kind);
    CREATE TABLE outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT NOT NULL UNIQUE,
        op TEXT NOT NULL,
        created_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
    );
    CREATE TABLE id_map (
        temp_id TEXT PRIMARY KEY,
        real_id TEXT NOT NULL
    );
    CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    ALTER TABLE outbox ADD COLUMN organization_id TEXT;
    CREATE TABLE dead_letter (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT NOT NULL UNIQUE,
        op TEXT NOT NULL,
        created_at TEXT NOT NULL,
        organization_id TEXT,
        user_id TEXT NOT NULL,
        error_code TEXT,
        error_message TEXT NOT NULL,
        status INTEGER,
        rejected_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        client_name TEXT,
        project_name TEXT
    );
    CREATE INDEX dead_letter_user_idx ON dead_letter(user_id);
PRAGMA user_version = 3;
INSERT INTO meta VALUES ('outbox_user', 'user-1');
INSERT INTO outbox (op_id, op, created_at, attempts) VALUES
  ('op-koe', '{"op":"createEntry","tempId":"tmp-1111","input":{"description":"I køen før opdateringen","hours":1.0,"date":"2026-10-26","clientEntryId":"11111111-1111-4111-8111-111111111111"}}', '2026-10-26T07:00:00+00:00', 1);
INSERT INTO dead_letter (op_id, op, created_at, user_id, error_code, error_message, status, rejected_at, attempts, client_name) VALUES
  ('op-afvist', '{"op":"createEntry","tempId":"tmp-2222","input":{"description":"Afvist før opdateringen","hours":1.0,"date":"2026-10-26","clientEntryId":"22222222-2222-4222-8222-222222222222"}}', '2026-10-26T06:00:00+00:00', 'user-1', 'FORBIDDEN', 'Planen er låst', 403, '2026-10-26T06:05:00+00:00', 2, 'Bageriet');
