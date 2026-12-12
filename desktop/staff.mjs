import { now } from './store.mjs';

const roles = ['waiter','manager','admin','owner'];

function required(value,max) {
  const text = typeof value==='string' ? value.trim() : '';
  if (!text || text.length>max) throw new Error('Проверьте заполнение полей сотрудника.');
  return text;
}

export function staffState(db) {
  const staff = db.prepare(`SELECT s.*,shift.id AS shift_id,shift.started_at,x.suspended_at,
    (SELECT COUNT(*) FROM staff_assignments a WHERE a.staff_id=s.id) AS assigned,
    (SELECT COUNT(*) FROM mobile_devices d JOIN mobile_payment_operations op ON op.device_id=d.id
      JOIN payments p ON p.id=op.payment_id WHERE d.staff_id=CAST(s.id AS TEXT) AND p.corrected_at IS NULL) AS payments
    FROM staff s LEFT JOIN staff_shifts shift ON shift.staff_id=s.id AND shift.ended_at IS NULL
    LEFT JOIN staff_suspensions x ON x.staff_id=s.id
    ORDER BY s.name COLLATE NOCASE`).all();
  const history = db.prepare(`SELECT shift.*,s.name FROM staff_shifts shift
    JOIN staff s ON s.id=shift.staff_id ORDER BY shift.id DESC LIMIT 50`).all();
  const guests = db.prepare('SELECT COALESCE(SUM(guests),0) AS n FROM visits WHERE ended_at IS NULL').get().n;
  const ratio = db.prepare('SELECT guests_per_waiter FROM staffing_settings WHERE id=1').get().guests_per_waiter;
  const onShift = staff.filter(person=>person.role==='waiter' && person.shift_id).length;
  const recommended = Math.ceil(guests/ratio);
  const available = staff.filter(person=>person.role==='waiter' && person.available && !person.shift_id && !person.suspended_at);
  return {staff,history,workload:{guests,ratio,onShift,recommended,shortage:Math.max(0,recommended-onShift),available}};
}

export function staffAction(db,path,data) {
  if (path==='/api/staff') {
    const name = required(data.name,80);
    const phone = typeof data.phone==='string' ? data.phone.trim() : '';
    if (phone && !/^\+?[0-9 ()-]{5,24}$/.test(phone)) throw new Error('Проверьте номер телефона.');
    if (!roles.includes(data.role)) throw new Error('Выберите роль.');
    if (data.id===undefined) {
      db.prepare('INSERT INTO staff(name,phone,role,available) VALUES (?,?,?,?)').run(name,phone,data.role,data.available?1:0);
    } else if (data.role!=='waiter' && db.prepare('SELECT table_id FROM staff_assignments WHERE staff_id=?').get(data.id)) {
      throw new Error('Сначала снимите назначения со столиков.');
    } else if (!db.prepare('UPDATE staff SET name=?,phone=?,role=?,available=? WHERE id=?')
      .run(name,phone,data.role,data.available?1:0,data.id).changes) {
      throw new Error('Сотрудник не найден.');
    }
  } else if (path==='/api/staff/suspend') {
    if (typeof data.suspended!=='boolean') throw new Error('Укажите статус доступа.');
    if (data.suspended) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const time = now();
        db.prepare('INSERT OR IGNORE INTO staff_suspensions(staff_id,suspended_at) VALUES (?,?)').run(data.staffId,time);
        db.prepare('UPDATE staff_shifts SET ended_at=? WHERE staff_id=? AND ended_at IS NULL').run(time,data.staffId);
        db.prepare("UPDATE call_requests SET status='cancelled' WHERE staff_id=? AND status='queued'").run(data.staffId);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    } else {
      db.prepare('DELETE FROM staff_suspensions WHERE staff_id=?').run(data.staffId);
    }
  } else if (path==='/api/staff/shift/start') {
    if (db.prepare('SELECT staff_id FROM staff_suspensions WHERE staff_id=?').get(data.staffId)) throw new Error('Сотрудник отстранён.');
    db.prepare('INSERT INTO staff_shifts(staff_id,started_at) VALUES (?,?)').run(data.staffId,now());
  } else if (path==='/api/staff/shift/end') {
    if (!db.prepare('UPDATE staff_shifts SET ended_at=? WHERE staff_id=? AND ended_at IS NULL')
      .run(now(),data.staffId).changes) throw new Error('Активная смена не найдена.');
  } else if (path==='/api/staff/assign') {
    if (data.staffId===null) {
      db.prepare('DELETE FROM staff_assignments WHERE table_id=?').run(data.tableId);
    } else {
      if (!db.prepare("SELECT id FROM staff WHERE id=? AND role='waiter' AND NOT EXISTS (SELECT 1 FROM staff_suspensions WHERE staff_id=staff.id)").get(data.staffId)) {
        throw new Error('Выберите официанта.');
      }
      db.prepare(`INSERT INTO staff_assignments(table_id,staff_id) VALUES (?,?)
        ON CONFLICT(table_id) DO UPDATE SET staff_id=excluded.staff_id`).run(data.tableId,data.staffId);
    }
  } else if (path==='/api/staff/workload') {
    if (!Number.isInteger(data.ratio) || data.ratio<1 || data.ratio>500) throw new Error('Введите норматив от 1 до 500.');
    db.prepare('UPDATE staffing_settings SET guests_per_waiter=? WHERE id=1').run(data.ratio);
  } else {
    return false;
  }
  return true;
}

export function staffPayments(db,staffId) {
  if (!Number.isSafeInteger(staffId) || staffId<1) throw new Error('Выберите сотрудника.');
  return db.prepare(`SELECT p.id,p.confirmed_at,p.amount_minor,p.corrected_at,
    t.number,t.hall,op.visit_id
    FROM mobile_payment_operations op JOIN mobile_devices d ON d.id=op.device_id
    JOIN payments p ON p.id=op.payment_id JOIN tables t ON t.id=op.table_id
    WHERE d.staff_id=? ORDER BY p.id DESC LIMIT 100`).all(String(staffId));
}
