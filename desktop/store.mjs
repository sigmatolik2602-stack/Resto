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
  `);
  return db;
}

export const now = () => new Date().toISOString();

export function rows(db) {
  const tables = db.prepare(`SELECT t.*,v.id AS visit_id,v.guests,v.started_at,p.id AS payment_id
    FROM tables t LEFT JOIN visits v ON v.table_id=t.id AND v.ended_at IS NULL
    LEFT JOIN payments p ON p.visit_id=v.id AND p.corrected_at IS NULL
    ORDER BY t.hall,t.number COLLATE NOCASE`).all();
  const visits = db.prepare(`SELECT v.*,t.number,t.hall,p.id AS payment_id
    FROM visits v JOIN tables t ON t.id=v.table_id
    LEFT JOIN payments p ON p.visit_id=v.id AND p.corrected_at IS NULL
    ORDER BY v.id DESC LIMIT 100`).all();
  const payments = db.prepare(`SELECT p.*,v.table_id,t.number,t.hall FROM payments p
    JOIN visits v ON v.id=p.visit_id JOIN tables t ON t.id=v.table_id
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
