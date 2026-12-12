import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createMobileGateway, openMobileStore, tokenHash, validRole } from './mobile.mjs';
import { now } from './store.mjs';

const data = resolve(process.env.RESTO_DATA ?? 'data');
const [command, staffOrDevice, role] = process.argv.slice(2);
mkdirSync(data,{recursive:true});
const path = resolve(data,'resto.sqlite');
if (command==='serve') {
  if (!process.env.RESTO_TLS_CERT || !process.env.RESTO_TLS_KEY || !process.env.RESTO_MOBILE_HOST) {
    throw new Error('Set RESTO_TLS_CERT, RESTO_TLS_KEY and RESTO_MOBILE_HOST before starting the HTTPS gateway.');
  }
  const tls = {
    cert:readFileSync(process.env.RESTO_TLS_CERT), key:readFileSync(process.env.RESTO_TLS_KEY),
    minVersion:'TLSv1.2',
  };
  const port = Number(process.env.RESTO_MOBILE_PORT ?? 3443);
  createMobileGateway(tls,path).listen(port,process.env.RESTO_MOBILE_HOST,()=>{
    console.log(`RESTO Mobile HTTPS listening on port ${port}.`);
  });
} else if (command==='issue' && staffOrDevice && staffOrDevice.length<=80 && validRole(role)) {
  const db = openMobileStore(path);
  const deviceId = randomUUID();
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO mobile_devices(id,staff_id,role,token_hash) VALUES (?,?,?,?)')
    .run(deviceId,staffOrDevice,role,tokenHash(token));
  db.close();
  console.log(JSON.stringify({deviceId,token}));
} else if (command==='revoke' && staffOrDevice) {
  const db = openMobileStore(path);
  const {changes} = db.prepare('UPDATE mobile_devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
    .run(now(),staffOrDevice);
  db.close();
  console.log(changes ? 'Revoked.' : 'No active device matches that ID.');
} else {
  console.error('Usage: node desktop/mobile-cli.mjs serve | issue <staff-id> <waiter|manager|admin|owner> | revoke <device-id>');
  process.exitCode=1;
}
