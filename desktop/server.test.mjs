import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './server.mjs';

async function listen(server,t) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

const post = (url,data)=>fetch(url,{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
});

test('visit lifecycle and payment correction survive a database reopen',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'resto-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path = join(dir,'resto.sqlite');
  const server = createApp(path);
  const url = await listen(server,t);
  let res = await post(url+'/api/tables',{number:'12',hall:'Зал',capacity:4});
  assert.equal(res.status,200);
  const tableId = (await res.json()).tables[0].id;
  res = await post(url+'/api/visits/start',{tableId,guests:2});
  const visitId = (await res.json()).visits[0].id;
  assert.equal((await post(url+'/api/visits/start',{tableId,guests:2})).status,409);
  res = await post(url+'/api/payments',{visitId,amountMinor:15000});
  assert.equal(res.status,200);
  const payment = (await res.json()).payments[0];
  assert.equal((await post(url+'/api/visits/end',{visitId})).status,200);
  res = await post(url+'/api/payments/correct',{paymentId:payment.id,reason:'Ошибка'});
  assert.equal(res.status,200);
  const reopened = await listen(createApp(path),t);
  const state = await (await fetch(reopened+'/api/state')).json();
  assert.deepEqual(state.summary,{completed:1,review:1,revenue:0});
  assert.equal(state.payments[0].reason,'Ошибка');
  const from = new Date(Date.now()-86400000).toISOString();
  const to = new Date(Date.now()+86400000).toISOString();
  const query = new URLSearchParams({from,to,hall:'Зал'});
  const report = await (await fetch(reopened+'/api/reports/visits?'+query)).json();
  assert.equal(report.length,1);
  assert.equal(report[0].guests,2);
  assert.equal(report[0].amount_minor,null);
  query.set('hall','Другой зал');
  assert.deepEqual(await (await fetch(reopened+'/api/reports/visits?'+query)).json(),[]);
  assert.equal((await fetch(url+'/api/state',{headers:{Origin:'https://example.org'}})).status,403);
});

test('HTTP capture returns readable H.264 MP4 without the input audio',async t=>{
  const run = promisify(execFile);
  const directory = await mkdtemp(join(tmpdir(),'resto-test-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const input = join(directory,'source.mp4');
  const output = join(directory,'clip.mp4');
  await run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=15',
    '-f','lavfi','-i','sine=frequency=440','-t','2','-c:v','libx264','-c:a','aac','-movflags','+faststart',input]);
  const fixture = await readFile(input);
  const source = await listen(createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':fixture.length}).end(fixture);
  }),t);
  const url = await listen(createApp(':memory:'),t);
  const response = await post(url+'/api/camera/record',{kind:'url',source,seconds:1});
  assert.equal(response.status,200,await response.clone().text().then(text=>text.slice(0,200)));
  await writeFile(output,Buffer.from(await response.arrayBuffer()));
  const {stdout} = await run('ffprobe',['-v','error','-show_streams','-of','json',output]);
  const [stream,...others] = JSON.parse(stdout).streams;
  assert.equal(stream.codec_name,'h264');
  assert.equal(others.length,0);
  assert.equal(Number(stream.duration),1);
});

test('staff assignments, shift history and a configurable workload use active visits',async t=>{
  const url = await listen(createApp(':memory:'),t);
  const send = async(path,data)=>{
    const response = await post(url+'/api/'+path,data);
    assert.equal(response.status,200);
    return response.json();
  };
  const table = (await send('tables',{number:'7',hall:'Зал',capacity:20})).tables[0];
  await send('visits/start',{tableId:table.id,guests:17});
  await send('staff',{name:'Алексей',phone:'+998 71 200-00-00',role:'waiter',available:true});
  const readStaff = async()=> (await fetch(url+'/api/staff')).json();
  const {staff:[waiter]} = await readStaff();
  await send('staff/workload',{ratio:10});
  await send('staff/shift/start',{staffId:waiter.id});
  const assigned = await send('staff/assign',{tableId:table.id,staffId:waiter.id});
  assert.equal(assigned.tables[0].waiter_name,'Алексей');
  let state = await readStaff();
  assert.equal(state.workload.shortage,1);
  assert.equal(state.staff[0].assigned,1);
  assert.equal(state.workload.available.length,0);
  await send('staff/shift/end',{staffId:waiter.id});
  state = await readStaff();
  assert.ok(state.history[0].ended_at);
  assert.equal(state.workload.shortage,2);
  assert.equal(state.workload.available.length,1);
});

test('staffing requests wait for sustained shortage and avoid duplicate or excessive requests',async ()=>{
  const {openStore}=await import('./store.mjs');
  const {createStaffingPlanner,callState}=await import('./call-queue.mjs');
  const db=openStore(':memory:');
  try {
    db.exec(`UPDATE call_policy SET automatic=1;
      INSERT INTO tables(id,number,hall,capacity) VALUES (1,'1','Зал',20);
      INSERT INTO visits(table_id,guests,started_at) VALUES (1,17,'2026-12-01T00:00:00Z');
      INSERT INTO staff(name,phone,role,available) VALUES ('А','', 'waiter',1),('Б','', 'waiter',1),('В','', 'waiter',1);
      INSERT INTO mobile_devices(id,staff_id,role,token_hash) VALUES
      ('a','1','waiter','hash1'),('b','2','waiter','hash2'),('c','3','waiter','hash3');`);
    const tick=createStaffingPlanner(db);
    tick(100);
    tick(119000);
    assert.equal(callState(db).requests.length,0);
    tick(120100);
    tick(130100);
    assert.equal(callState(db).requests.filter(request=>request.status==='queued').length,2);
    db.prepare("UPDATE visits SET ended_at='2026-12-01T01:00:00Z'").run();
    tick(140100);
    assert.ok(callState(db).requests.every(request=>request.status==='cancelled'));
  } finally { db.close(); }
});
