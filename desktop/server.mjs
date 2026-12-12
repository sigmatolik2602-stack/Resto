import { createServer } from 'node:http';
import { existsSync, mkdirSync, createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openStore, now, rows, visitReport } from './store.mjs';
import { record } from './camera.mjs';
import { createVision, size } from './vision.mjs';
import { modelFile } from './public/model.js';

const assets = {'/':['index.html','text/html'], '/app.js':['app.js','text/javascript'], '/model.js':['model.js','text/javascript'], '/style.css':['style.css','text/css']};

function json(res, status, payload) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(payload));
}

async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new Error('Ожидается JSON.');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 8192) throw new Error('Слишком большой запрос.');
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

export function createApp(databasePath) {
  const db = openStore(databasePath);
  let recording = false;
  const localModel = resolve(dirname(databasePath),modelFile);
  const bundledModel = new URL(`../models/${modelFile}`,import.meta.url);
  const detect = createVision(existsSync(localModel) ? localModel : fileURLToPath(bundledModel));
  const server = createServer(async (req,res) => {
    const allowed = /^127\.0\.0\.1(?::\d+)?$/;
    if (!allowed.test(req.headers.host ?? '') ||
        (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return json(res,403,{error:'Доступен только локальный интерфейс.'});
    }

    const queryIndex = req.url.indexOf('?');
    const path = queryIndex < 0 ? req.url : req.url.slice(0,queryIndex);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
    try {
      if (req.method === 'GET' && Object.hasOwn(assets,path)) {
        const [name,type] = assets[path];
        const content = await readFile(new URL(`./public/${name}`,import.meta.url));
        res.writeHead(200,{'Content-Type':`${type}; charset=utf-8`}).end(content);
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
        json(res,200,await detect(frame));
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
      if (error.errcode === 2067) return json(res,409,{error:'Такая запись уже существует.'});
      if (error.errcode === 787) return json(res,400,{error:'Связанная запись не найдена.'});
      json(res,400,{error:error.code || error instanceof SyntaxError ? 'Не удалось обработать запрос.' : error.message});
    }
  });
  server.once('close',()=>db.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = resolve(process.env.RESTO_DATA ?? 'data');
  mkdirSync(directory,{recursive:true});
  createApp(resolve(directory,'resto.sqlite')).listen(Number(process.env.PORT ?? 3000),'127.0.0.1',function () {
    console.log(`RESTO Desktop: http://127.0.0.1:${this.address().port}`);
  });
}
