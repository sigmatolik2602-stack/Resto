import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLanPairing } from './pairing.mjs';
import { openStore } from './store.mjs';

test('a QR invite can be exchanged once and only for its selected employee',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'resto-qr-'));
  const path=join(dir,'resto.sqlite');
  const db=openStore(path);
  const address='127.0.0.1';
  const pairing=createLanPairing(path,db,{addresses:()=>[address],port:0});
  t.after(async()=>{
    pairing.close();
    db.close();
    await rm(dir,{recursive:true,force:true});
  });
  db.exec("INSERT INTO staff VALUES (1,'Staff','','waiter',1),(2,'Manager','','manager',1)");
  const issue=()=>pairing.issue(address,1,{oneTime:true});
  const decode=code=>JSON.parse(Buffer.from(code.slice(7),'base64url'));
  const prior=decode(await issue());
  const code=await issue();
  assert.ok(code.startsWith('RESTO2.'));
  const {url,pin,token}=decode(code);
  const cert=await readFile(join(dir,'.android-pairing','127.0.0.1.crt'));
  assert.equal(new X509Certificate(cert).fingerprint256.replaceAll(':','').toLowerCase(),pin);

  function call(route,credential=token,method='GET') {
    return new Promise((resolve,reject)=>{
      const req=request(url+route,{ca:cert,method,agent:false,headers:{Authorization:`Bearer ${credential}`}},res=>{
        let raw='';
        res.setEncoding('utf8');
        res.on('data',chunk=>{raw+=chunk;});
        res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(raw)}));
      });
      req.on('error',reject);
      req.end();
    });
  }
  assert.equal((await call('/v1/session')).status,401);
  assert.equal((await call('/v1/pair',prior.token,'POST')).status,401);
  const results=await Promise.all([call('/v1/pair',token,'POST'),call('/v1/pair',token,'POST')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,401]);
  const device=results.find(r=>r.status===200);
  assert.equal((await call('/v1/session',device.token)).staffId,'1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM mobile_devices').get().n,1);

  const suspended=decode(await issue());
  db.exec("INSERT INTO staff_suspensions VALUES (1,'2026-01-01')");
  assert.equal((await call('/v1/pair',suspended.token,'POST')).status,401);
  assert.equal((await call('/v1/session',device.token)).status,401);
});
