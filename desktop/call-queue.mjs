import { staffState } from './staff.mjs';
import { now } from './store.mjs';

const timerMinutes = 2;

export function callState(db) {
  return {
    automatic: Boolean(db.prepare('SELECT automatic FROM call_policy WHERE id=1').get().automatic),
    requests: db.prepare(`SELECT q.id,q.reason,q.created_at,q.status,s.name,i.reply,i.eta_minutes,c.state AS call_state
      FROM call_requests q JOIN staff s ON s.id=q.staff_id
      LEFT JOIN staffing_invites i ON i.request_id=q.id LEFT JOIN voice_calls c ON c.id=i.voice_id ORDER BY q.id DESC LIMIT 30`).all(),
  };
}

export function requestCall(db,staffId,reason='manual') {
  if (!Number.isSafeInteger(staffId) || !db.prepare('SELECT id FROM staff WHERE id=? AND NOT EXISTS (SELECT 1 FROM staff_suspensions WHERE staff_id=staff.id)').get(staffId)) {
    throw new Error('Сотрудник не найден.');
  }
  db.prepare("INSERT OR IGNORE INTO call_requests(staff_id,reason,status,created_at) VALUES (?,?,'queued',?)")
    .run(staffId,reason,now());
}

export function createStaffingPlanner(db) {
  let shortageSince;
  return function tick(at=Date.now()) {
    const enabled = db.prepare('SELECT automatic FROM call_policy WHERE id=1').get().automatic;
    if (!enabled) { shortageSince = undefined; return; }
    const {workload} = staffState(db);
    if (!workload.shortage) {
      shortageSince = undefined;
      db.prepare("UPDATE call_requests SET status='cancelled' WHERE reason='staffing' AND status='queued'").run();
      return;
    }
    shortageSince ??= at;
    if (at-shortageSince<timerMinutes*60_000) return;
    const registered = new Set(db.prepare('SELECT DISTINCT staff_id FROM mobile_devices WHERE revoked_at IS NULL')
      .all().map(device=>device.staff_id));
    const available = workload.available.filter(person=>registered.has(String(person.id)));
    const eligible = new Set(available.map(person=>person.id));
    const queued = db.prepare(`SELECT q.id,q.staff_id,q.reason,
      (i.reply='no' OR (c.state='ended' AND i.reply IS NULL)) AS exhausted FROM call_requests q
      LEFT JOIN staffing_invites i ON i.request_id=q.id LEFT JOIN voice_calls c ON c.id=i.voice_id
      WHERE q.status='queued' ORDER BY q.reason,q.id`).all();
    const cancellation = db.prepare("UPDATE call_requests SET status='cancelled' WHERE id=?");
    let slots = workload.shortage;
    const alreadyQueued = new Set();
    for (const item of queued) {
      if (item.reason==='manual') {
        alreadyQueued.add(item.staff_id);
        if (eligible.has(item.staff_id)) slots--;
      } else if (item.exhausted) {
        alreadyQueued.add(item.staff_id);
      } else if (slots>0 && eligible.has(item.staff_id)) {
        alreadyQueued.add(item.staff_id);
        slots--;
      } else {
        cancellation.run(item.id);
      }
    }
    const candidates = available.filter(person=>!alreadyQueued.has(person.id));
    for (const person of candidates) {
      if (slots--<=0) break;
      requestCall(db,person.id,'staffing');
    }
  };
}
