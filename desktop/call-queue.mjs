import { staffState } from './staff.mjs';
import { now } from './store.mjs';

const timerMinutes = 2;

export function callState(db) {
  return {
    automatic: Boolean(db.prepare('SELECT automatic FROM call_policy WHERE id=1').get().automatic),
    requests: db.prepare(`SELECT q.id,q.reason,q.created_at,q.status,s.name
      FROM call_requests q JOIN staff s ON s.id=q.staff_id ORDER BY q.id DESC LIMIT 30`).all(),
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
    const eligible = new Set(workload.available.map(person=>person.id));
    const queued = db.prepare("SELECT id,staff_id,reason FROM call_requests WHERE status='queued' ORDER BY reason,id").all();
    const cancellation = db.prepare("UPDATE call_requests SET status='cancelled' WHERE id=?");
    let slots = workload.shortage;
    const alreadyQueued = new Set();
    for (const item of queued) {
      if (item.reason==='manual') {
        alreadyQueued.add(item.staff_id);
        if (eligible.has(item.staff_id)) slots--;
      } else if (slots>0 && eligible.has(item.staff_id)) {
        alreadyQueued.add(item.staff_id);
        slots--;
      } else {
        cancellation.run(item.id);
      }
    }
    const candidates = workload.available.filter(person=>!alreadyQueued.has(person.id));
    for (const person of candidates) {
      if (slots--<=0) break;
      requestCall(db,person.id,'staffing');
    }
  };
}
