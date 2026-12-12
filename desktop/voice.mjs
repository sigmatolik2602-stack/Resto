import { now } from './store.mjs';

export class VoiceError extends Error {
  constructor(message,status=409) { super(message); this.status=status; }
}

export function expireCalls(db) {
  const cutoff = new Date(Date.now()-45000).toISOString();
  const connectedCutoff = new Date(Date.now()-2*60*60*1000).toISOString();
  db.prepare(`UPDATE voice_calls SET state='ended',offer=NULL,answer=NULL,ended_at=?
    WHERE (state='ringing' AND created_at<?) OR (state='connected' AND answered_at<?)
      OR (state!='ended' AND EXISTS(SELECT 1 FROM staff_suspensions x WHERE x.staff_id=voice_calls.staff_id))
      OR (state='connected' AND NOT EXISTS(SELECT 1 FROM mobile_devices d
        WHERE d.id=voice_calls.answered_device AND d.revoked_at IS NULL))`)
    .run(now(),cutoff,connectedCutoff);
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
  const row=db.prepare(`SELECT id,state,created_at,offer FROM voice_calls
    WHERE CAST(staff_id AS TEXT)=? AND (state='ringing' OR (state='connected' AND answered_device=?))
    ORDER BY id DESC LIMIT 1`).get(device.staff_id,device.id);
  return row ? {...row,caller:'Администратор RESTO'} : null;
}

export function answerVoice(db,device,id,answer) {
  expireCalls(db);
  const valid = sdp(answer);
  const result=db.prepare(`UPDATE voice_calls SET state='connected',answer=?,answered_at=?,answered_device=?
    WHERE id=? AND CAST(staff_id AS TEXT)=? AND state='ringing'`).run(valid,now(),device.id,id,device.staff_id);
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
