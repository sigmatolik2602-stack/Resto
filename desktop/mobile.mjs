import { createServer } from 'node:https';
import { acceptStaffingInvite, replyStaffingInvite, inbox, answerVoice, endVoice, voiceIce, VoiceError } from './voice.mjs';
import { createHash } from 'node:crypto';
import { now, openStore } from './store.mjs';

const roles = new Set(['waiter','manager','admin','owner']);
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export const validRole = role => roles.has(role);

export function openMobileStore(path) {
  return openStore(path);
}

function reply(res,status,payload) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(payload));
}

class Rejected extends Error {
  constructor(status,message) { super(message); this.status = status; }
}

async function readPayload(req,maxBytes) {
  if (req.headers['content-type'] !== 'application/json') throw new Rejected(415,'Expected JSON.');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > maxBytes) throw new Rejected(413,'Request too large.');
  }
  let parsed;
  try { parsed = JSON.parse(data); } catch { throw new Rejected(400,'Invalid JSON.'); }
  return parsed;
}

async function readPayment(req) {
  const parsed = await readPayload(req,1024);
  if (!parsed || !Number.isSafeInteger(parsed.visitId) || parsed.visitId < 1 ||
      !Number.isSafeInteger(parsed.tableId) || parsed.tableId < 1 ||
      typeof parsed.operationId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(parsed.operationId)) {
    throw new Rejected(400,'Invalid operation.');
  }
  if (parsed.amountMinor != null && (!Number.isSafeInteger(parsed.amountMinor) ||
      parsed.amountMinor<1 || parsed.amountMinor>1_000_000_000)) {
    throw new Rejected(400,'Invalid amount.');
  }
  return parsed;
}

function confirmPayment(db,device,operation) {
  const {operationId,visitId,tableId,amountMinor = null} = operation;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('SELECT id FROM mobile_devices WHERE id=? AND revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM staff_suspensions WHERE CAST(staff_id AS TEXT)=mobile_devices.staff_id)').get(device.id)) {
      throw new Rejected(401,'Device access revoked.');
    }
    const prior = db.prepare(`SELECT o.visit_id,o.table_id,o.payment_id,p.confirmed_at,p.corrected_at,p.amount_minor
      FROM mobile_payment_operations o JOIN payments p ON p.id=o.payment_id
      WHERE o.device_id=? AND o.operation_id=?`).get(device.id,operationId);
    if (prior) {
      if (prior.visit_id!==visitId || prior.table_id!==tableId || prior.amount_minor!==amountMinor) throw new Rejected(409,'Operation ID already used.');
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
    const {lastInsertRowid:paymentId} = db.prepare('INSERT INTO payments(visit_id,confirmed_at,amount_minor) VALUES (?,?,?)')
      .run(visitId,confirmedAt,amountMinor);
    db.prepare(`INSERT INTO mobile_payment_operations(device_id,operation_id,visit_id,table_id,payment_id)
      VALUES (?,?,?,?,?)`).run(device.id,operationId,visitId,tableId,paymentId);
    db.exec('COMMIT');
    return {paymentId,confirmedAt};
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function createMobileGateway(tls,databasePath,redeemPairing) {
  const db = openMobileStore(databasePath);
  const server = createServer(tls,async (req,res)=>{
    try {
      const auth = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '');
      if (redeemPairing && req.method==='POST' && req.url==='/v1/pair') {
        const token=auth && redeemPairing(auth[1],db);
        return token ? reply(res,200,{token}) : reply(res,401,{error:'Pairing code expired or already used.'});
      }
      const device = auth && db.prepare('SELECT id,staff_id,role FROM mobile_devices WHERE token_hash=? AND revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM staff_suspensions WHERE CAST(staff_id AS TEXT)=mobile_devices.staff_id)')
        .get(tokenHash(auth[1]));
      if (!device) return reply(res,401,{error:'Device token missing or revoked.'});
      const canPay = ['waiter','manager','admin'].includes(device.role);
      if (req.method==='GET' && req.url==='/v1/session') {
        return reply(res,200,{deviceId:device.id,staffId:device.staff_id,role:device.role,canPay});
      }
      if (req.method==='GET' && req.url==='/v1/tables') {
        const tables = db.prepare(`SELECT t.id,t.number,t.hall,t.capacity,COALESCE(v.guests,0) AS guests,
          v.id AS visitId,p.id IS NOT NULL AS paid,s.name AS waiterName
          FROM tables t LEFT JOIN visits v ON v.table_id=t.id AND v.ended_at IS NULL
          LEFT JOIN payments p ON p.visit_id=v.id AND p.corrected_at IS NULL
          LEFT JOIN staff_assignments a ON a.table_id=t.id LEFT JOIN staff s ON s.id=a.staff_id ORDER BY t.hall,t.number`).all();
        return reply(res,200,{tables,canPay});
      }
      if (req.method==='GET' && req.url==='/v1/voice/inbox') {
        const call=inbox(db,device);
        return reply(res,200,{call:call ? {...call,iceServers:voiceIce()} : null});
      }
      if (req.method==='POST' && ['/v1/voice/answer','/v1/voice/end','/v1/voice/invite/accept','/v1/voice/invite/reply'].includes(req.url)) {
        const data=await readPayload(req,16384);
        if (!Number.isSafeInteger(data?.id) || data.id<1) throw new Rejected(400,'Invalid call ID.');
        if (req.url.endsWith('/answer')) answerVoice(db,device,data.id,data.answer);
        else if (req.url.endsWith('/accept')) acceptStaffingInvite(db,device,data.id);
        else if (req.url.endsWith('/reply')) replyStaffingInvite(db,device,data);
        else endVoice(db,data.id,device);
        return reply(res,200,{ok:true});
      }
      if (req.method==='POST' && req.url==='/v1/payments') {
        if (!canPay) return reply(res,403,{error:'This role cannot confirm payments.'});
        return reply(res,200,confirmPayment(db,device,await readPayment(req)));
      }
      reply(res,404,{error:'Unknown route.'});
    } catch (error) {
      if (error instanceof Rejected || error instanceof VoiceError) reply(res,error.status,{error:error.message});
      else reply(res,500,{error:'Internal error.'});
    }
  });
  server.once('close',()=>db.close());
  return server;
}
