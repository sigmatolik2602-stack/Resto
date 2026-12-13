import QRCode from 'qrcode';
import { demoPath, prepareDemoVideo } from './demo-video.mjs';
import { createLanPairing, pairingAddresses } from './pairing.mjs';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openStore, now, rows, visitReport } from './store.mjs';
import { record } from './camera.mjs';
import { createVision, size } from './vision.mjs';
import { staffAction, staffPayments, staffState } from './staff.mjs';
import { callState, createStaffingPlanner, requestCall } from './call-queue.mjs';
import { cameraTransform, createCameraCoordinator, fuseTables } from './fusion.mjs';
import { createContourEngine } from './contours.mjs';
import { dispatchStaffingInvite, endVoice, startVoice, voiceStatus, voiceIce, VoiceError } from './voice.mjs';
import { overlap } from './scene.mjs';
import { createCameraCollection } from './cameras.mjs';
import { demoInput } from './live.mjs';
import { modelFile } from './public/model.js';

const assets = {'/':['index.html','text/html'], '/app.js':['app.js','text/javascript'], '/voice.js':['voice.js','text/javascript'], '/model.js':['model.js','text/javascript'], '/style.css':['style.css','text/css']};

function json(res, status, payload) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(payload));
}

async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new Error('Ожидается JSON.');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 16384) throw new Error('Слишком большой запрос.');
  }
  const value = JSON.parse(data);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Ожидается объект JSON.');
  return value;
}

function label(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 80) throw new Error('Заполните текстовые поля (до 80 символов).');
  return text;
}

function positive(value, limit) {
  if (!Number.isSafeInteger(value) || value < 1 || value > limit) throw new Error('Недопустимое число.');
  return value;
}

function mutate(db, path, data) {
  if (path === '/api/tables') {
    const values = [label(data.number), label(data.hall), positive(data.capacity, 200)];
    if (data.id === undefined) db.prepare('INSERT INTO tables(number,hall,capacity) VALUES (?,?,?)').run(...values);
    else if (!db.prepare('UPDATE tables SET number=?,hall=?,capacity=? WHERE id=?').run(...values,data.id).changes) {
      throw new Error('Столик не найден.');
    }
  } else if (path === '/api/visits/start') {
    db.prepare('INSERT INTO visits(table_id,guests,started_at) VALUES (?,?,?)')
      .run(data.tableId, positive(data.guests, 200), now());
  } else if (path === '/api/visits/end') {
    if (!db.prepare('UPDATE visits SET ended_at=? WHERE id=? AND ended_at IS NULL').run(now(),data.visitId).changes) {
      throw new Error('Активное посещение не найдено.');
    }
  } else if (path === '/api/payments') {
    const amount = data.amountMinor == null ? null : positive(data.amountMinor, 1_000_000_000);
    if (!db.prepare(`INSERT INTO payments(visit_id,confirmed_at,amount_minor)
      SELECT id,?,? FROM visits WHERE id=?`).run(now(),amount,data.visitId).changes) {
      throw new Error('Посещение не найдено.');
    }
  } else if (path === '/api/payments/correct') {
    if (!db.prepare('UPDATE payments SET corrected_at=?,reason=? WHERE id=? AND corrected_at IS NULL')
      .run(now(),label(data.reason),data.paymentId).changes) throw new Error('Подтверждение не найдено.');
  } else {
    return false;
  }
  return true;
}

function floorPlan(db,live,requestedCamera) {
  const {status='stopped',cameraKey,proposals = [],samples=0} = live?.snapshot(false) ?? {};
  const selected = cameraKey ?? requestedCamera ?? db.prepare('SELECT camera_key FROM table_zones ORDER BY rowid DESC LIMIT 1').get()?.camera_key;
  const zones = db.prepare(`SELECT z.table_id,z.left,z.top,z.right,z.bottom,t.number,t.hall,t.capacity
    FROM table_zones z JOIN tables t ON t.id=z.table_id
    WHERE z.camera_key=? ORDER BY t.hall,t.number`).all(selected ?? '');
  return {status,samples,observed:proposals.length,zones:zones.map(zone=>({...zone,observed:proposals.some(box=>overlap(box,zone)>=0.55)})),proposals:proposals.filter(box=>!zones.some(zone=>overlap(box,zone)>=0.55))};
}

function bindZone(db,live,data) {
  const {cameraKey} = live?.snapshot(false) ?? {};
  const proposal = floorPlan(db,live).proposals.find(box=>box.id===data.proposalId);
  if (!cameraKey || !proposal) throw new Error('Зона больше не доступна. Обновите схему.');
  const number = label(data.number);
  const hall = label(data.hall);
  const capacity = positive(data.capacity,200);
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior = db.prepare('SELECT id FROM tables WHERE hall=? AND number=?').get(hall,number);
    if (prior && db.prepare('SELECT table_id FROM table_zones WHERE table_id=?').get(prior.id)) {
      throw new Error('Этот столик уже привязан к зоне.');
    }
    const id = prior?.id ?? db.prepare('INSERT INTO tables(number,hall,capacity) VALUES (?,?,?)')
      .run(number,hall,capacity).lastInsertRowid;
    db.prepare('INSERT INTO table_zones(table_id,camera_key,left,top,right,bottom) VALUES (?,?,?,?,?,?)')
      .run(id,cameraKey,proposal.left,proposal.top,proposal.right,proposal.bottom);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function cameraChairs(db,id,live) {
  const snapshot=live?.snapshot(false);
  const people=snapshot?.status==='live' ? snapshot.detections.filter(item=>item.category==='Человек') : [];
  return db.prepare('SELECT id,x,y FROM chair_markers WHERE camera_key=? ORDER BY id').all(id)
    .map(marker=>({...marker,personNearby:people.some(box=>
      marker.x*size>=box.left-8 && marker.x*size<=box.right+8 &&
      marker.y*size>=(box.top+box.bottom)/2 && marker.y*size<=box.bottom+12)}));
}

export function createApp(databasePath,{camera} = {}) {
  const db = openStore(databasePath);
  const pairing=createLanPairing(databasePath,db);
  let recording = false;
  const localModel = resolve(dirname(databasePath),modelFile);
  const bundledModel = new URL(`../models/${modelFile}`,import.meta.url);
  const detect = createVision(existsSync(localModel) ? localModel : fileURLToPath(bundledModel));
  const cameras = createCameraCollection(detect);
  const demoIds=new Set();
  const demoMatrices=new Map();
  const contours = createContourEngine();
  if (camera) cameras.start(camera);
  const planner = createStaffingPlanner(db);
  const plannerTimer = setInterval(()=>{
    try { planner(); dispatchStaffingInvite(db); }
    catch (error) { console.error('RESTO staffing dispatch:',error.code ?? error.name); }
  },15000);
  plannerTimer.unref();
  const coordinate=createCameraCoordinator();
  function coordination() {
    const calibration = new Map(db.prepare('SELECT * FROM camera_calibrations').all().map(item=>[item.camera_key,item]));
    const active = new Map(cameras.list().map(item=>[item.id,item]));
    for (const [id,item] of calibration) {
      if (!active.has(id)) active.set(id,{id,name:item.name,status:'stopped'});
    }
    const feeds = [...active.values()].map(item=>{
      const saved = demoMatrices.get(item.id) ?? calibration.get(item.id);
      return {...item,...floorPlan(db,cameras.get(item.id),item.id),
        room:saved?.room,matrix:saved ? JSON.parse(saved.matrix) : null};
    });
    const plan=coordinate(fuseTables(feeds),feeds);
    const markers=Object.fromEntries(feeds.map(feed=>[feed.id,cameraChairs(db,feed.id,cameras.get(feed.id))]));
    return {...plan,cameras:cameras.list(),markers};
  }
  const coordinationTimer=setInterval(coordination,1500);
  coordinationTimer.unref();
  const server = createServer(async (req,res) => {
    const allowed = /^127\.0\.0\.1(?::\d+)?$/;
    if (!allowed.test(req.headers.host ?? '') ||
        (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return json(res,403,{error:'Доступен только локальный интерфейс.'});
    }

    const queryIndex = req.url.indexOf('?');
    const path = queryIndex < 0 ? req.url : req.url.slice(0,queryIndex);
    const query = new URLSearchParams(queryIndex<0?'':req.url.slice(queryIndex+1));
    const cameraId = query.get('camera');
    const live = cameras.get(cameraId);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
    try {
      if (req.method === 'GET' && Object.hasOwn(assets,path)) {
        const [name,type] = assets[path];
        const content = await readFile(new URL(`./public/${name}`,import.meta.url));
        res.writeHead(200,{'Content-Type':`${type}; charset=utf-8`}).end(content);
      } else if (req.method === 'POST' && path === '/api/demo-cameras') {
        if (!(await stat(demoPath).catch(()=>null))?.isFile()) {
          return json(res,404,{error:'В этой копии нет ролика. Откройте архив RESTO с видео.'});
        }
        if (cameras.list().filter(item=>!demoIds.has(item.id)).length>8) {
          return json(res,409,{error:'Освободите два места для тестовых потоков.'});
        }
        for (const right of [false,true]) {
          const name=right ? 'Демо · правая зона' : 'Демо · левая зона';
          const id=cameras.start({name,kind:'demo',source:name,[demoInput]:{path:demoPath,right}});
          demoIds.add(id);
          demoMatrices.set(id,{room:'Тестовое видео',matrix:JSON.stringify([.875,0,right ? .125 : 0,0,.875,0,0,0])});
        }
        json(res,200,coordination());
      } else if (req.method === 'POST' && path === '/api/demo-cameras/pause-left') {
        const left=cameras.list().find(item=>demoIds.has(item.id) && item.name==='Демо · левая зона');
        if (left) cameras.get(left.id).stop();
        json(res,200,coordination());
      } else if (req.method === 'POST' && path === '/api/demo-cameras/stop') {
        for (const id of demoIds) cameras.forget(id);
        demoIds.clear();
        demoMatrices.clear();
        json(res,200,coordination());
      } else if (req.method === 'POST' && path === '/api/demo-video') {
        await body(req);
        await prepareDemoVideo();
        json(res,200,{url:'/demo-video.mp4'});
      } else if (req.method === 'GET' && ['/demo-video.mp4','/demo-play.mp4'].includes(path)) {
        const info=await stat(demoPath).catch(()=>null);
        if (!info?.isFile()) return json(res,404,{error:'Тестовый ролик ещё не загружен.'});
        res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':info.size,
          ...(path==='/demo-video.mp4' ? {'Content-Disposition':'attachment; filename="restaurant-test-177s.mp4"'} : {})});
        await pipeline(createReadStream(demoPath),res);
      } else if (req.method === 'GET' && path === '/api/mobile/pair') {
        json(res,200,{addresses:pairingAddresses(),staff:staffState(db).staff.filter(person=>!person.suspended_at)
          .map(({id,name})=>({id,name}))});
      } else if (req.method === 'POST' && path === '/api/mobile/pair') {
        const data=await body(req);
        const code=await pairing.issue(data.address,positive(data.staffId,Number.MAX_SAFE_INTEGER),{oneTime:data.qr===true});
        json(res,200,data.qr===true ? {code,qr:(await QRCode.toBuffer(code,{width:420,errorCorrectionLevel:'M'})).toString('base64')} : {code});
      } else if (req.method === 'GET' && path === '/api/state') {
        json(res,200,rows(db));
      } else if (req.method === 'GET' && path === '/api/reports/visits') {
        const params = new URLSearchParams(queryIndex < 0 ? '' : req.url.slice(queryIndex+1));
        const from = new Date(params.get('from') ?? '');
        const to = new Date(params.get('to') ?? '');
        const hall = params.get('hall') || null;
        if (!Number.isFinite(+from) || !Number.isFinite(+to) || !(from < to) ||
            to-from > 367*86400000 || (hall && hall.length>80)) {
          return json(res,400,{error:'Укажите корректный период до одного года.'});
        }
        json(res,200,visitReport(db,from.toISOString(),to.toISOString(),hall));
      } else if (req.method === 'POST' && path === '/api/vision/frame') {
        const length = size * size * 4;
        if (req.headers['content-type'] !== 'application/octet-stream' ||
            Number(req.headers['content-length']) !== length) {
          return json(res,400,{error:'Некорректный формат кадра.'});
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const frame = Buffer.concat(chunks);
        if (frame.length !== length) return json(res,400,{error:'Неполный кадр.'});
        const result = await cameras.analyze(frame);
        if (query.get('contours')==='1') {
          try {
            const outlined = await contours(frame,result.detections);
            json(res,200,{...result,detections:result.detections.map((box,index)=>outlined[index] ?? box)});
          } catch (error) {
            json(res,200,{...result,contourWarning:error.message});
          }
        } else json(res,200,result);
      } else if (req.method === 'GET' && path === '/api/voice/ice') {
        json(res,200,{iceServers:voiceIce()});
      } else if (req.method === 'POST' && path === '/api/voice/start') {
        const {staffId,offer} = await body(req);
        json(res,200,startVoice(db,staffId,offer));
      } else if (req.method === 'GET' && path === '/api/voice/status') {
        json(res,200,voiceStatus(db,positive(Number(query.get('id')),Number.MAX_SAFE_INTEGER)));
      } else if (req.method === 'POST' && path === '/api/voice/end') {
        const {id} = await body(req);
        json(res,200,{ended:endVoice(db,positive(id,Number.MAX_SAFE_INTEGER))});
      } else if (req.method === 'GET' && path === '/api/calls') {
        json(res,200,callState(db));
      } else if (req.method === 'POST' && path === '/api/calls/request') {
        requestCall(db,(await body(req)).staffId);
        json(res,202,callState(db));
      } else if (req.method === 'POST' && path === '/api/calls/settings') {
        const {automatic} = await body(req);
        if (typeof automatic!=='boolean') throw new Error('Укажите режим очереди.');
        db.prepare('UPDATE call_policy SET automatic=? WHERE id=1').run(automatic?1:0);
        if (!automatic) db.prepare("UPDATE call_requests SET status='cancelled' WHERE reason='staffing' AND status='queued'").run();
        planner();
        json(res,200,callState(db));
      } else if (req.method === 'POST' && path === '/api/calls/cancel') {
        const {id} = await body(req);
        db.prepare("UPDATE call_requests SET status='cancelled' WHERE id=? AND status='queued'")
          .run(positive(id,Number.MAX_SAFE_INTEGER));
        json(res,200,callState(db));
      } else if (req.method === 'GET' && path === '/api/staff') {
        json(res,200,staffState(db));
      } else if (req.method === 'GET' && path === '/api/staff/payments') {
        json(res,200,staffPayments(db,Number(query.get('staff'))));
      } else if (req.method === 'POST' && (path==='/api/staff' || path.startsWith('/api/staff/'))) {
        if (staffAction(db,path,await body(req))) json(res,200,rows(db));
        else json(res,404,{error:'Маршрут не найден.'});
      } else if (req.method === 'GET' && path === '/api/fusion') {
        json(res,200,coordination());
      } else if (req.method === 'POST' && path === '/api/fusion/calibrate') {
        const data = await body(req);
        const source = cameras.list().find(item=>item.id===data.cameraId);
        if (!source) throw new Error('Сначала запустите камеру.');
        const matrix = cameraTransform(data.points);
        db.prepare(`INSERT INTO camera_calibrations(camera_key,name,room,matrix) VALUES (?,?,?,?)
          ON CONFLICT(camera_key) DO UPDATE SET name=excluded.name,room=excluded.room,matrix=excluded.matrix`)
          .run(source.id,source.name,label(data.room),JSON.stringify(matrix));
        json(res,200,{ok:true});
      } else if (req.method === 'GET' && path === '/api/camera/contours') {
        const snapshot = live?.snapshot();
        if (snapshot?.status!=='live' || !snapshot.rgba || String(snapshot.frameId)!==query.get('frame')) {
          return json(res,409,{error:'Кадр уже обновился.'});
        }
        const detections = await contours(Buffer.from(snapshot.rgba,'base64'),snapshot.detections);
        json(res,200,{frameId:snapshot.frameId,detections});
      } else if (req.method === 'GET' && path === '/api/floor') {
        json(res,200,{...floorPlan(db,live,cameraId),cameras:cameras.list()});
      } else if (req.method === 'POST' && path === '/api/floor') {
        const data = await body(req);
        bindZone(db,cameras.get(data.cameraId),data);
        json(res,201,rows(db));
      } else if (req.method === 'POST' && path === '/api/floor/unlink') {
        const {tableId} = await body(req);
        db.prepare('DELETE FROM table_zones WHERE table_id=?').run(positive(tableId,Number.MAX_SAFE_INTEGER));
        json(res,200,rows(db));
      } else if (req.method === 'POST' && path === '/api/camera/chairs') {
        if (!cameraId || !live || live.snapshot(false).status!=='live') {
          return json(res,409,{error:'Для разметки нужен текущий кадр камеры.'});
        }
        const {x,y,removeId}=await body(req);
        if (removeId!==undefined) {
          db.prepare('DELETE FROM chair_markers WHERE id=? AND camera_key=?')
            .run(positive(removeId,Number.MAX_SAFE_INTEGER),cameraId);
        } else {
          if (![x,y].every(value=>Number.isFinite(value) && value>=0 && value<=1)) {
            return json(res,400,{error:'Точка должна находиться на кадре.'});
          }
          const {n}=db.prepare('SELECT COUNT(*) AS n FROM chair_markers WHERE camera_key=?').get(cameraId);
          if (n>=250) return json(res,409,{error:'Достигнут предел точек на камере.'});
          db.prepare('INSERT INTO chair_markers(camera_key,x,y) VALUES (?,?,?)').run(cameraId,x,y);
        }
        json(res,200,cameraChairs(db,cameraId,live));
      } else if (req.method === 'GET' && path === '/api/camera/preview') {
        if (!cameraId || !live || live.snapshot(false).status==='stopped') {
          return json(res,404,{error:'Камера не запущена.'});
        }
        if (!live.subscribe(res)) return json(res,429,{error:'Слишком много просмотров.'});
      } else if (req.method === 'GET' && path === '/api/camera/live') {
        const since = query.get('metadata')==='1' ? false : query.get('after');
        const snapshot=live?.snapshot(since) ?? {status:'stopped'};
        const responsibility=coordination().assignments.find(item=>item.cameraId===(cameraId || snapshot.cameraKey));
        json(res,200,{...snapshot,cameras:cameras.list(),responsibility:responsibility?.tables ?? []});
      } else if (req.method === 'POST' && path === '/api/camera/live') {
        const id = cameras.start(await body(req));
        json(res,202,{...cameras.get(id).snapshot(false),cameraKey:id,cameras:cameras.list()});
      } else if (req.method === 'DELETE' && path === '/api/camera/live') {
        live?.stop();
        json(res,200,{status:'stopped',cameras:cameras.list()});
      } else if (req.method === 'DELETE' && path === '/api/camera/source') {
        cameras.forget(cameraId);
        json(res,200,{status:'stopped',cameras:cameras.list()});
      } else if (req.method === 'POST' && path === '/api/camera/record') {
        const data = await body(req);
        if (recording) return json(res,409,{error:'Запись уже выполняется.'});
        recording = true;
        const controller = new AbortController();
        const disconnect = () => controller.abort();
        res.once('close',disconnect);
        try {
          const clip = await record(data, controller.signal);
          try {
            res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':clip.size});
            await pipeline(createReadStream(clip.file),res);
          } finally { await clip.cleanup(); }
        } finally {
          recording = false;
          res.off('close',disconnect);
        }
      } else if (req.method === 'POST' && mutate(db,path,await body(req))) {
        json(res,200,rows(db));
      } else {
        json(res,404,{error:'Маршрут не найден.'});
      }
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof VoiceError) return json(res,error.status,{error:error.message});
      if (error.errcode === 2067) return json(res,409,{error:'Такая запись уже существует.'});
      if (error.errcode === 787) return json(res,400,{error:'Связанная запись не найдена.'});
      json(res,400,{error:error.code || error instanceof SyntaxError ? 'Не удалось обработать запрос.' : error.message});
    }
  });
  server.once('listening',()=>{ pairing.restore(); });
  server.once('close',()=>{ pairing.close(); clearInterval(plannerTimer); clearInterval(coordinationTimer); cameras.close(); db.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = resolve(process.env.RESTO_DATA ?? 'data');
  mkdirSync(directory,{recursive:true});
  const camera = process.env.RESTO_CAMERA_URL ? {kind:'url',source:process.env.RESTO_CAMERA_URL} :
    process.env.RESTO_CAMERA_DEVICE ? {kind:'usb',source:process.env.RESTO_CAMERA_DEVICE} : undefined;
  createApp(resolve(directory,'resto.sqlite'),{camera}).listen(Number(process.env.PORT ?? 3000),'127.0.0.1',function () {
    console.log(`RESTO Desktop: http://127.0.0.1:${this.address().port}`);
  });
}
