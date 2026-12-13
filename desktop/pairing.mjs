import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, mkdtemp, rename, rm } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createMobileGateway, tokenHash } from './mobile.mjs';

const run=promisify(execFile);

export function pairingAddresses() {
  return [...new Set(Object.values(networkInterfaces()).flat().filter(item=>
    item.family==='IPv4' && !item.internal &&
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(item.address))
    .map(item=>item.address))];
}

async function material(directory,address) {
  await mkdir(directory,{recursive:true,mode:0o700});
  const certPath=join(directory,`${address}.crt`);
  const keyPath=join(directory,`${address}.key`);
  try {
    const cert=await readFile(certPath);
    const key=await readFile(keyPath);
    if (Date.parse(new X509Certificate(cert).validTo)>Date.now()+86400000) return {cert,key};
  } catch(error) {
    if (error.code!=='ENOENT') throw error;
  }
  const scratch=await mkdtemp(join(directory,'.tls-'));
  try {
    const config=join(scratch,'openssl.cnf');
    await writeFile(config,`[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=RESTO LAN\n[ext]\nsubjectAltName=IP:${address}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`,{mode:0o600});
    const cert=join(scratch,'server.crt');
    const key=join(scratch,'server.key');
    await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','365',
      '-config',config,'-keyout',key,'-out',cert],{timeout:15000});
    await rename(key,keyPath);
    await rename(cert,certPath);
    return {cert:await readFile(certPath),key:await readFile(keyPath)};
  } catch(error) {
    if (error.code==='ENOENT') throw new Error('Установите OpenSSL: он нужен для подключения телефона.');
    throw error;
  } finally { await rm(scratch,{recursive:true,force:true}); }
}

export function createLanPairing(databasePath,db,{addresses=pairingAddresses,port=3443}={}) {
  const directory=join(dirname(databasePath),'.android-pairing');
  const configPath=join(directory,'lan.json');
  let live;
  let pending=Promise.resolve();
  let closed=false;
  const invitations=new Map();

  function redeem(code,gatewayDb) {
    const invite=invitations.get(tokenHash(code));
    if (!invite || invite.expires<=Date.now()) return null;
    invitations.delete(tokenHash(code));
    const person=activeStaff(gatewayDb,invite.staffId);
    if (!person) return null;
    const token=randomBytes(32).toString('hex');
    addDevice(gatewayDb,person,token);
    return token;
  }

  function activeStaff(store,staffId) {
    return store.prepare(`SELECT id,role FROM staff WHERE id=? AND
      NOT EXISTS(SELECT 1 FROM staff_suspensions WHERE staff_id=staff.id)`).get(staffId);
  }

  function addDevice(store,person,token) {
    store.prepare('INSERT INTO mobile_devices(id,staff_id,role,token_hash) VALUES (?,?,?,?)')
      .run(randomUUID(),String(person.id),person.role,tokenHash(token));
  }

  async function ensure(address) {
    if (closed || basename(databasePath)===':memory:') throw new Error('Подключение недоступно в этом режиме.');
    if (!addresses().includes(address)) throw new Error('Выберите действующий локальный IP-адрес компьютера.');
    if (live?.address===address) return live;
    if (live) await new Promise(resolve=>live.server.close(resolve));
    live=undefined;
    invitations.clear();
    const tls=await material(directory,address);
    const server=createMobileGateway({...tls,minVersion:'TLSv1.2'},databasePath,redeem);
    try {
      await new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(port,address,()=>{
          server.off('error',reject);
          resolve();
        });
      });
    } catch(error) {
      server.close();
      if(error.code==='EADDRINUSE') throw new Error('Порт 3443 занят. Остановите ранее запущенный шлюз RESTO.');
      throw error;
    }
    if (closed) { server.close(); throw new Error('Сервер закрывается.'); }
    live={address,server,pin:new X509Certificate(tls.cert).fingerprint256.replaceAll(':','').toLowerCase()};
    return live;
  }

  function serialized(action) {
    const result=pending.then(action);
    pending=result.catch(()=>{});
    return result;
  }

  return {
    async restore() {
      try {
        const {address}=JSON.parse(await readFile(configPath,'utf8'));
        if (addresses().includes(address)) await serialized(()=>ensure(address));
      } catch(error) {
        if (error.code!=='ENOENT') console.error('RESTO Android:',error.message);
      }
    },
    issue(address,staffId,{oneTime=false}={}) {
      return serialized(async()=>{
        const person=activeStaff(db,staffId);
        if (!person) throw new Error('Выберите действующего сотрудника.');
        const binding=await ensure(address);
        await writeFile(configPath,JSON.stringify({address}),{mode:0o600});
        const token=randomBytes(32).toString('hex');
        if (oneTime) {
          const time=Date.now();
          for (const [key,invite] of invitations) if (invite.expires<=time || invite.staffId===staffId) invitations.delete(key);
          invitations.set(tokenHash(token),{staffId,expires:time+5*60*1000});
        } else addDevice(db,person,token);
        const url=`https://${address}:${binding.server.address().port}`;
        return (oneTime?'RESTO2.':'RESTO1.')+Buffer.from(JSON.stringify({url,token,pin:binding.pin})).toString('base64url');
      });
    },
    close() { closed=true; live?.server.close(); },
  };
}
