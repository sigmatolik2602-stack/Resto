import { createServer } from 'node:https';
import { createHash } from 'node:crypto';
import { now, openStore } from './store.mjs';

const roles = new Set(['waiter','manager','admin','owner']);
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export const validRole = role => roles.has(role);

export function openMobileStore(path) {
  const db = openStore(path);
  db.exec(`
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

function reply(res,status,payload) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(payload));
}

class Rejected extends Error {
  constructor(status,message) { super(message); this.status = status; }
}

async function readPayment(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Rejected(415,'Expected JSON.');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1024) throw new Rejected(413,'Request too large.');
  }
  let parsed;
  try { parsed = JSON.parse(data); } catch { throw new Rejected(400,'Invalid JSON.'); }
  if (!parsed || !Number.isSafeInteger(parsed.visitId) || parsed.visitId < 1 ||
      !Number.isSafeInteger(parsed.tableId) || parsed.tableId < 1 ||
      typeof parsed.operationId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(parsed.operationId)) {
    throw new Rejected(400,'Invalid operation.');
  }
  return parsed;
}

function confirmPayment(db,device,operation) {
  const {operationId,visitId,tableId} = operation;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('SELECT id FROM mobile_devices WHERE id=? AND revoked_at IS NULL').get(device.id)) {
      throw new Rejected(401,'Device access revoked.');
    }
    const prior = db.prepare(`SELECT o.visit_id,o.table_id,o.payment_id,p.confirmed_at,p.corrected_at
      FROM mobile_payment_operations o JOIN payments p ON p.id=o.payment_id
      WHERE o.device_id=? AND o.operation_id=?`).get(device.id,operationId);
    if (prior) {
      if (prior.visit_id!==visitId || prior.table_id!==tableId) throw new Rejected(409,'Operation ID already used.');
      if (prior.corrected_at) throw new Rejected(409,'Payment confirmation was corrected.');
      db.exec('COMMIT');
      return {paymentId:prior.payment_id, confirmedAt:prior.confirmed_at};
    }
    if (!db.prepare('SELECT id FROM visits WHERE id=? AND table_id=? AND ended_at IS NULL').get(visitId,tableId)) {
      throw new Rejected(409,'Visit is no longer active.');
    }
    const existing = db.prepare('SELECT id,confirmed_at FROM payments WHERE visit_id=? AND corrected_at IS NULL').get(visitId);
    if (existing) throw new Rejected(409,'Visit already has a payment confirmation.');
    const confirmedAt = now();
    const {lastInsertRowid:paymentId} = db.prepare('INSERT INTO payments(visit_id,confirmed_at) VALUES (?,?)')
      .run(visitId,confirmedAt);
    db.prepare(`INSERT INTO mobile_payment_operations(device_id,operation_id,visit_id,table_id,payment_id)
      VALUES (?,?,?,?,?)`).run(device.id,operationId,visitId,tableId,paymentId);
    db.exec('COMMIT');
    return {paymentId,confirmedAt};
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function createMobileGateway(tls,databasePath) {
  const db = openMobileStore(databasePath);
  const server = createServer(tls,async (req,res)=>{
    try {
      const auth = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '');
      const device = auth && db.prepare('SELECT id,staff_id,role FROM mobile_devices WHERE token_hash=? AND revoked_at IS NULL')
        .get(tokenHash(auth[1]));
      if (!device) return reply(res,401,{error:'Device token missing or revoked.'});
      const canPay = ['waiter','manager','admin'].includes(device.role);
      if (req.method==='GET' && req.url==='/v1/session') {
        return reply(res,200,{deviceId:device.id,staffId:device.staff_id,role:device.role,canPay});
      }
      if (req.method==='GET' && req.url==='/v1/tables') {
        const tables = db.prepare(`SELECT t.id,t.number,t.hall,t.capacity,COALESCE(v.guests,0) AS guests,
          v.id AS visitId,p.id IS NOT NULL AS paid
          FROM tables t LEFT JOIN visits v ON v.table_id=t.id AND v.ended_at IS NULL
          LEFT JOIN payments p ON p.visit_id=v.id AND p.corrected_at IS NULL ORDER BY t.hall,t.number`).all();
        return reply(res,200,{tables,canPay});
      }
      if (req.method==='POST' && req.url==='/v1/payments') {
        if (!canPay) return reply(res,403,{error:'This role cannot confirm payments.'});
        return reply(res,200,confirmPayment(db,device,await readPayment(req)));
      }
      reply(res,404,{error:'Unknown route.'});
    } catch (error) {
      if (error instanceof Rejected) reply(res,error.status,{error:error.message});
      else reply(res,500,{error:'Internal error.'});
    }
  });
  server.once('close',()=>db.close());
  return server;
}
