import { now } from './store.mjs';

export class VoiceError extends Error {
  constructor(message,status=409) { super(message); this.status=status; }
}

export function expireCalls(db) {
  const cutoff = new Date(Date.now()-45000).toISOString();
  const inviteCutoff = new Date(Date.now()-120000).toISOString();
  const connectedCutoff = new Date(Date.now()-2*60*60*1000).toISOString();
  db.prepare(`UPDATE voice_calls SET state='ended',offer=NULL,answer=NULL,ended_at=?
    WHERE (state='ringing' AND created_at<?) OR (state='connected' AND answered_at<?)
      OR (state='connected' AND answered_at<? AND EXISTS(SELECT 1 FROM staffing_invites WHERE voice_id=voice_calls.id))
      OR (state!='ended' AND EXISTS(SELECT 1 FROM staffing_invites i JOIN call_requests q ON q.id=i.request_id
        WHERE i.voice_id=voice_calls.id AND q.status='cancelled'))
      OR (state!='ended' AND EXISTS(SELECT 1 FROM staff_suspensions x WHERE x.staff_id=voice_calls.staff_id))
      OR (state='connected' AND NOT EXISTS(SELECT 1 FROM mobile_devices d
        WHERE d.id=voice_calls.answered_device AND d.revoked_at IS NULL))`)
    .run(now(),cutoff,connectedCutoff,inviteCutoff);
}

function sdp(value) {
  if (typeof value!=='string' || !value.startsWith('v=0') || value.length>12000 || !/^m=audio /m.test(value)
      || /^m=(?!audio )/m.test(value)) {
    throw new VoiceError('Ожидается SDP для голосового вызова.',400);
  }
  return value;
}

export function startVoice(db,staffId,offer) {
  expireCalls(db);
  if (!Number.isSafeInteger(staffId) || !db.prepare(`SELECT s.id FROM staff s
      JOIN mobile_devices d ON d.staff_id=CAST(s.id AS TEXT) AND d.revoked_at IS NULL
      WHERE s.id=? AND NOT EXISTS(SELECT 1 FROM staff_suspensions x WHERE x.staff_id=s.id)`).get(staffId)) {
    throw new VoiceError('У сотрудника нет подключённого устройства.',404);
  }
  const description=sdp(offer);
  if (db.prepare("SELECT id FROM voice_calls WHERE state IN ('ringing','connected')").get()) {
    throw new VoiceError('Уже есть активный звонок.');
  }
  const result=db.prepare("INSERT INTO voice_calls(staff_id,offer,state,created_at) VALUES (?,?,'ringing',?)")
    .run(staffId,description,now());
  return voiceStatus(db,result.lastInsertRowid);
}

export function voiceStatus(db,id) {
  expireCalls(db);
  const row=db.prepare(`SELECT c.id,c.state,c.answer,c.created_at,s.name FROM voice_calls c
    JOIN staff s ON s.id=c.staff_id WHERE c.id=?`).get(id);
  if (!row) throw new VoiceError('Звонок не найден.',404);
  return row;
}

export function inbox(db,device) {
  expireCalls(db);
  const row=db.prepare(`SELECT c.id,c.state,c.created_at,c.offer,si.voice_id IS NOT NULL AS staffing FROM voice_calls c
    LEFT JOIN staffing_invites si ON si.voice_id=c.id
    WHERE CAST(c.staff_id AS TEXT)=? AND (state='ringing' OR (state='connected' AND answered_device=?))
    ORDER BY id DESC LIMIT 1`).get(device.staff_id,device.id);
  return row ? {...row,caller:row.staffing?'RESTO · дополнительная смена':'Администратор RESTO'} : null;
}

export function answerVoice(db,device,id,answer) {
  expireCalls(db);
  const valid = sdp(answer);
  const result=db.prepare(`UPDATE voice_calls SET state='connected',answer=?,answered_at=?,answered_device=?
    WHERE id=? AND CAST(staff_id AS TEXT)=? AND state='ringing' AND offer IS NOT NULL`).run(valid,now(),device.id,id,device.staff_id);
  if (!result.changes) throw new VoiceError('Вызов завершён или принят другим устройством.');
}

export function endVoice(db,id,device=null) {
  const result=db.prepare(`UPDATE voice_calls SET state='ended',offer=NULL,answer=NULL,ended_at=?
    WHERE id=? AND state IN ('ringing','connected') AND (
      ? IS NULL OR (CAST(staff_id AS TEXT)=? AND (answered_device IS NULL OR answered_device=?))
    )`).run(now(),id,device?.staff_id ?? null,device?.staff_id ?? null,device?.id ?? null);
  return Boolean(result.changes);
}

export function voiceIce(config=process.env) {
  const urls=(config.RESTO_VOICE_ICE_URLS ?? '').split(',').map(value=>value.trim()).filter(Boolean);
  return urls.map(url=>{
    if (/^stuns?:/.test(url)) return {urls:url};
    if (/^turns?:/.test(url) && config.RESTO_VOICE_TURN_USER && config.RESTO_VOICE_TURN_PASSWORD) {
      return {urls:url,username:config.RESTO_VOICE_TURN_USER,credential:config.RESTO_VOICE_TURN_PASSWORD};
    }
    throw new VoiceError('Проверьте настройки STUN/TURN.',500);
  });
}

export function dispatchStaffingInvite(db) {
  expireCalls(db);
  if (!db.prepare('SELECT automatic FROM call_policy WHERE id=1').get().automatic ||
      db.prepare("SELECT id FROM voice_calls WHERE state IN ('ringing','connected')").get()) return;
  const request=db.prepare(`SELECT q.id,q.staff_id FROM call_requests q
    JOIN staff s ON s.id=q.staff_id
    WHERE q.reason='staffing' AND q.status='queued' AND s.available=1
    AND NOT EXISTS (SELECT 1 FROM staff_shifts sh WHERE sh.staff_id=s.id AND sh.ended_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM staff_suspensions x WHERE x.staff_id=s.id)
    AND NOT EXISTS (SELECT 1 FROM staffing_invites v WHERE v.request_id=q.id)
    AND EXISTS (SELECT 1 FROM mobile_devices d WHERE d.staff_id=CAST(s.id AS TEXT) AND d.revoked_at IS NULL)
    ORDER BY q.id LIMIT 1`).get();
  if (!request) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const {lastInsertRowid}=db.prepare("INSERT INTO voice_calls(staff_id,state,created_at) VALUES (?,'ringing',?)")
      .run(request.staff_id,now());
    db.prepare('INSERT INTO staffing_invites(voice_id,request_id) VALUES (?,?)').run(lastInsertRowid,request.id);
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}

export function acceptStaffingInvite(db,device,id) {
  expireCalls(db);
  const result=db.prepare(`UPDATE voice_calls SET state='connected',answered_at=?,answered_device=?
    WHERE id=? AND CAST(staff_id AS TEXT)=? AND state='ringing'
    AND EXISTS(SELECT 1 FROM staffing_invites WHERE voice_id=voice_calls.id)`)
    .run(now(),device.id,id,device.staff_id);
  if (!result.changes) throw new VoiceError('Приглашение больше не доступно.');
}

export function replyStaffingInvite(db,device,{id,reply,etaMinutes=null}) {
  if (!['yes','no'].includes(reply) || (etaMinutes!==null &&
      (reply!=='yes' || !Number.isInteger(etaMinutes) || etaMinutes<0 || etaMinutes>240))) {
    throw new VoiceError('Укажите ответ и время прибытия от 0 до 240 минут.',400);
  }
  expireCalls(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=db.prepare(`UPDATE staffing_invites SET reply=?,eta_minutes=?
      WHERE voice_id=? AND EXISTS(SELECT 1 FROM voice_calls c WHERE c.id=voice_id AND
        c.answered_device=? AND CAST(c.staff_id AS TEXT)=? AND c.state='connected')`)
      .run(reply,etaMinutes,id,device.id,device.staff_id);
    if (!result.changes) throw new VoiceError('Приглашение больше не доступно.');
    endVoice(db,id,device);
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
