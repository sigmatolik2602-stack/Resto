import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { createApp } from '../server.mjs';

const manifest = process.argv[2];
if (!manifest || manifest==='--help') {
  console.log('Usage: node desktop/tools/check-venue.mjs venue.json');
  process.exit(manifest ? 0 : 1);
}
const {room,cameras,expected} = JSON.parse(await readFile(manifest,'utf8'));
if (typeof room!=='string' || !room.trim() || !Array.isArray(cameras) ||
    cameras.length<2 || cameras.length>10 || !Array.isArray(expected) || !expected.length) {
  throw new Error('Provide one room, 2–10 video files and annotated table positions.');
}
function coord(value) { return Number.isFinite(value) && value>=0 && value<=1; }
if (expected.some(item=>!item || typeof item.id!=='string' || !item.id.trim() || !coord(item.x) || !coord(item.y)) ||
    new Set(expected.map(item=>item.id)).size!==expected.length) {
  throw new Error('Each expected table needs a unique ID and coordinates between 0 and 1.');
}
const files = await Promise.all(cameras.map(async camera=>{
  const path=resolve(dirname(manifest),camera.file);
  if (!(await stat(path)).isFile()) throw new Error('Expected a local video file.');
  return path;
}));
if (new Set(files).size!==files.length) throw new Error('Each camera needs its own video file.');

const feed = createServer((req,res)=>{
  const match=/^\/(\d+)$/.exec(req.url);
  const file=match && files[Number(match[1])];
  if (!file) { res.writeHead(404).end(); return; }
  const child=spawn('ffmpeg',['-nostdin','-v','error','-re','-stream_loop','-1','-i',file,
    '-map','0:v:0','-an','-c:v','copy','-f','mpegts','pipe:1'],{stdio:['ignore','pipe','ignore']});
  child.on('error',()=>res.destroy());
  res.on('close',()=>child.kill());
  res.writeHead(200,{'Content-Type':'video/mp2t'});
  child.stdout.pipe(res);
}).listen(0,'127.0.0.1');
const app = createApp(':memory:').listen(0,'127.0.0.1');
await Promise.all([once(feed,'listening'),once(app,'listening')]);
const base='http://127.0.0.1:'+app.address().port+'/api/';
async function api(path,data) {
  const result=await fetch(base+path,data===undefined ? {} : {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
  });
  const payload=await result.json();
  if (!result.ok) throw new Error(payload.error);
  return payload;
}

try {
  const cameraIds=[];
  for (let i=0;i<cameras.length;i++) {
    const camera=cameras[i];
    const source='http://127.0.0.1:'+feed.address().port+'/'+i;
    const {cameraKey}=await api('camera/live',{kind:'url',source,name:camera.name});
    cameraIds.push(cameraKey);
    await api('fusion/calibrate',{cameraId:cameraKey,room,points:camera.points});
  }
  let health=[];
  for (let i=0;i<60;i++) {
    health=await Promise.all(cameraIds.map(camera=>api('camera/live?metadata=1&camera='+camera)));
    if (health.every(camera=>camera.status==='live')) break;
    await setTimeout(250);
  }
  if (!health.every(camera=>camera.status==='live')) throw new Error('A camera did not deliver frames.');
  await setTimeout(5000);
  health=await Promise.all(cameraIds.map(camera=>api('camera/live?metadata=1&camera='+camera)));
  if (!health.every(camera=>camera.status==='live')) throw new Error('A camera disconnected during the check.');
  const plan=await api('fusion');
  const unmatched=new Set(plan.tables);
  const byTable=expected.map(table=>{
    const candidates=[...unmatched].map(item=>({item,distance:Math.hypot(table.x-item.x,table.y-item.y)}))
      .filter(item=>item.distance<=.035).sort((a,b)=>a.distance-b.distance);
    const match=candidates[0]?.item;
    if (!match) return {id:table.id,status:'missed'};
    unmatched.delete(match);
    return {id:table.id,status:'seen',primary:match.camera,seenBy:match.seenBy};
  });
  console.log(JSON.stringify({
    room,expected:expected.length,fused:plan.tables.length,ambiguous:plan.ambiguous,
    tables:byTable,unmatchedObservations:[...unmatched],
  },null,2));
  if (byTable.some(table=>table.status==='missed') || unmatched.size || plan.ambiguous) process.exitCode=2;
} finally {
  await new Promise(done=>app.close(done));
  feed.closeAllConnections();
  await new Promise(done=>feed.close(done));
}
