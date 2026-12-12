import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rows } from './store.mjs';
import { createMobileGateway, openMobileStore, tokenHash } from './mobile.mjs';

test('HTTPS gateway authorizes devices and never carries a payment over to another visit',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'resto-mobile-'));
  const certPath = join(dir,'cert.pem');
  const keyPath = join(dir,'key.pem');
  const path = join(dir,'resto.sqlite');
  let db;
  let server;
  t.after(async ()=>{
    if (server?.listening) await new Promise(resolve=>server.close(resolve));
    db?.close();
    rmSync(dir,{recursive:true,force:true});
  });
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',keyPath,'-out',certPath],
    {stdio:'ignore'});
  const cert = readFileSync(certPath);
  db = openMobileStore(path);
  const token = 'a'.repeat(64);
  const ownerToken = 'b'.repeat(64);
  const device = db.prepare('INSERT INTO mobile_devices(id,staff_id,role,token_hash) VALUES (?,?,?,?)');
  device.run('device','staff','waiter',tokenHash(token));
  device.run('observer','owner','owner',tokenHash(ownerToken));
  db.exec(`INSERT INTO tables(id,number,hall,capacity) VALUES (1,'12','Зал',4);
           INSERT INTO visits(id,table_id,guests,started_at) VALUES (1,1,2,'2026-01-01T00:00:00Z');`);
  server = createMobileGateway({cert,key:readFileSync(keyPath)},path).listen(0,'127.0.0.1');
  await once(server,'listening');

  function call(route,credential,payload) {
    return new Promise((resolve,reject)=>{
      const req = request({
        hostname:'127.0.0.1',port:server.address().port,path:route,ca:cert,
        method:payload ? 'POST' : 'GET',
        headers:{Authorization:`Bearer ${credential}`,'Content-Type':'application/json'},
      },response=>{
        let text = '';
        response.setEncoding('utf8').on('data',chunk=>{ text+=chunk; });
        response.on('end',()=>resolve({status:response.statusCode,...JSON.parse(text)}));
      });
      req.on('error',reject);
      req.end(payload && JSON.stringify(payload));
    });
  }

  const initial = await call('/v1/tables',token);
  assert.equal(initial.tables[0].visitId,1);
  assert.equal(initial.tables[0].paid,0);
  assert.equal((await call('/v1/session',token)).staffId,'staff');
  const operation = {tableId:1,visitId:1,operationId:'00000000-0000-4000-8000-000000000001'};
  assert.equal((await call('/v1/payments',ownerToken,operation)).status,403);
  const paid = await call('/v1/payments',token,operation);
  assert.equal(paid.status,200);
  assert.deepEqual(await call('/v1/payments',token,operation),paid);
  assert.equal((await call('/v1/tables',token)).tables[0].paid,1);
  assert.equal(rows(db).payments[0].confirmed_by,'staff');

  db.exec(`UPDATE visits SET ended_at='2026-01-01T00:10:00Z' WHERE id=1;
           INSERT INTO visits(id,table_id,guests,started_at) VALUES (2,1,3,'2026-01-01T00:25:00Z');`);
  assert.equal((await call('/v1/payments',token,{...operation,visitId:2})).status,409);
  assert.equal((await call('/v1/payments',token,{
    ...operation,operationId:'00000000-0000-4000-8000-000000000002',
  })).status,409);
  assert.equal((await call('/v1/tables',token)).tables[0].paid,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM payments').get().count,1);
  db.exec("UPDATE mobile_devices SET revoked_at='2026-01-01T00:40:00Z' WHERE id='device';");
  assert.equal((await call('/v1/tables',token)).status,401);
});
