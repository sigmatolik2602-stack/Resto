import { DatabaseSync } from 'node:sqlite';

export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS tables (
      id INTEGER PRIMARY KEY, number TEXT NOT NULL, hall TEXT NOT NULL,
      capacity INTEGER NOT NULL CHECK(capacity > 0), UNIQUE(hall,number)
    );
    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('waiter','manager','admin','owner')),
      available INTEGER NOT NULL CHECK(available IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS staff_suspensions (
      staff_id INTEGER PRIMARY KEY REFERENCES staff(id), suspended_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS call_policy (
      id INTEGER PRIMARY KEY CHECK(id=1), automatic INTEGER NOT NULL CHECK(automatic IN (0,1))
    );
    INSERT OR IGNORE INTO call_policy VALUES (1,0);
    CREATE TABLE IF NOT EXISTS voice_calls (
      id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id),
      state TEXT NOT NULL CHECK(state IN ('ringing','connected','ended')),
      offer TEXT, answer TEXT, answered_device TEXT, created_at TEXT NOT NULL, answered_at TEXT, ended_at TEXT
    );
    CREATE TABLE IF NOT EXISTS call_requests (
      id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id),
      reason TEXT NOT NULL CHECK(reason IN ('manual','staffing')),
      status TEXT NOT NULL CHECK(status IN ('queued','cancelled')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS staffing_invites (
      voice_id INTEGER PRIMARY KEY REFERENCES voice_calls(id),
      request_id INTEGER NOT NULL UNIQUE REFERENCES call_requests(id),
      reply TEXT CHECK(reply IN ('yes','no')),
      eta_minutes INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_queued_call ON call_requests(staff_id) WHERE status='queued';
    CREATE TABLE IF NOT EXISTS staff_shifts (
      id INTEGER PRIMARY KEY, staff_id INTEGER NOT NULL REFERENCES staff(id),
      started_at TEXT NOT NULL, ended_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_shift ON staff_shifts(staff_id) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS staff_assignments (
      table_id INTEGER PRIMARY KEY REFERENCES tables(id) ON DELETE CASCADE,
      staff_id INTEGER NOT NULL REFERENCES staff(id)
    );
    CREATE TABLE IF NOT EXISTS staffing_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), guests_per_waiter INTEGER NOT NULL CHECK(guests_per_waiter BETWEEN 1 AND 500)
    );
    INSERT OR IGNORE INTO staffing_settings VALUES (1, 15);
    CREATE TABLE IF NOT EXISTS camera_calibrations (
      camera_key TEXT PRIMARY KEY, name TEXT NOT NULL, room TEXT NOT NULL, matrix TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chair_markers (
      id INTEGER PRIMARY KEY, camera_key TEXT NOT NULL,
      x REAL NOT NULL CHECK(x BETWEEN 0 AND 1), y REAL NOT NULL CHECK(y BETWEEN 0 AND 1)
    );
    CREATE INDEX IF NOT EXISTS chair_markers_camera ON chair_markers(camera_key);
    CREATE TABLE IF NOT EXISTS table_zones (
      table_id INTEGER PRIMARY KEY REFERENCES tables(id) ON DELETE CASCADE,
      camera_key TEXT NOT NULL, left REAL NOT NULL, top REAL NOT NULL,
      right REAL NOT NULL, bottom REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS table_zones_by_camera ON table_zones(camera_key);
    CREATE TABLE IF NOT EXISTS visits (
      id INTEGER PRIMARY KEY, table_id INTEGER NOT NULL REFERENCES tables(id),
      guests INTEGER NOT NULL CHECK(guests > 0), started_at TEXT NOT NULL, ended_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_visit ON visits(table_id) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY, visit_id INTEGER NOT NULL REFERENCES visits(id),
      confirmed_at TEXT NOT NULL, amount_minor INTEGER, corrected_at TEXT, reason TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_confirmation ON payments(visit_id) WHERE corrected_at IS NULL;
    CREATE TABLE IF NOT EXISTS mobile_devices (
      id TEXT PRIMARY KEY, staff_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('waiter','manager','admin','owner')),
      token_hash TEXT NOT NULL UNIQUE, revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mobile_payment_operations (
      device_id TEXT NOT NULL REFERENCES mobile_devices(id), operation_id TEXT NOT NULL,
      visit_id INTEGER NOT NULL REFERENCES visits(id), table_id INTEGER NOT NULL REFERENCES tables(id),
      payment_id INTEGER NOT NULL REFERENCES payments(id), PRIMARY KEY(device_id,operation_id)
    );
  `);
  return db;
}

export const now = () => new Date().toISOString();

export function rows(db) {
  const tables = db.prepare(`SELECT t.*,v.id AS visit_id,v.guests,v.started_at,p.id AS payment_id,s.name AS waiter_name,s.id AS waiter_id
    FROM tables t LEFT JOIN visits v ON v.table_id=t.id AND v.ended_at IS NULL
    LEFT JOIN payments p ON p.visit_id=v.id AND p.corrected_at IS NULL
    LEFT JOIN staff_assignments a ON a.table_id=t.id LEFT JOIN staff s ON s.id=a.staff_id
    ORDER BY t.hall,t.number COLLATE NOCASE`).all();
  const visits = db.prepare(`SELECT v.*,t.number,t.hall,p.id AS payment_id
    FROM visits v JOIN tables t ON t.id=v.table_id
    LEFT JOIN payments p ON p.visit_id=v.id AND p.corrected_at IS NULL
    ORDER BY v.id DESC LIMIT 100`).all();
  const payments = db.prepare(`SELECT p.*,v.table_id,t.number,t.hall,d.staff_id AS confirmed_by FROM payments p
    JOIN visits v ON v.id=p.visit_id JOIN tables t ON t.id=v.table_id
    LEFT JOIN mobile_payment_operations o ON o.payment_id=p.id LEFT JOIN mobile_devices d ON d.id=o.device_id
    ORDER BY p.id DESC LIMIT 100`).all();
  const summary = db.prepare(`SELECT
    (SELECT COUNT(*) FROM visits WHERE ended_at IS NOT NULL) AS completed,
    (SELECT COUNT(*) FROM visits v WHERE ended_at IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM payments p WHERE p.visit_id=v.id AND p.corrected_at IS NULL)) AS review,
    (SELECT COALESCE(SUM(amount_minor),0) FROM payments WHERE corrected_at IS NULL) AS revenue`).get();
  return {tables, visits, payments, summary};
}

export function visitReport(db, from, to, hall) {
  return db.prepare(`SELECT v.id,t.number,t.hall,v.guests,v.started_at,v.ended_at,
    p.confirmed_at,p.amount_minor
    FROM visits v JOIN tables t ON t.id=v.table_id
    LEFT JOIN payments p ON p.visit_id=v.id AND p.corrected_at IS NULL
    WHERE v.started_at>=? AND v.started_at<? AND (? IS NULL OR t.hall=?)
    ORDER BY v.started_at DESC,v.id DESC`).all(from,to,hall,hall);
}
