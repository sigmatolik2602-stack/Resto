import { createHash } from 'node:crypto';
import { createFurnitureScene } from './scene.mjs';
import { spawn } from 'node:child_process';
import { cameraInput } from './camera.mjs';
import { modelSize } from './public/model.js';

const frameBytes = modelSize * modelSize * 4;

export function cameraIdentity(source) {
  cameraInput(source);
  let identity = source.source;
  if (source.kind==='url') {
    const url = new URL(identity);
    url.username = '';
    url.password = '';
    url.hash = '';
    identity = url.href;
  }
  return createHash('sha256').update(source.kind+'\u0000'+identity).digest('hex');
}

export function createLiveCamera(detect, {retryMs = 3000, timeoutMs = 15000} = {}) {
  let current;
  let state = {status:'stopped'};
  let serial = 0;

  function stop() {
    if (current) {
      clearTimeout(current.retry);
      clearTimeout(current.watchdog);
      current.child?.kill('SIGKILL');
      current = undefined;
    }
    state = {status:'stopped'};
  }

  function connect(run) {
    let buffer = Buffer.allocUnsafe(frameBytes);
    let position = 0;
    let closed = false;
    const child = spawn('ffmpeg',[
      '-nostdin','-hide_banner','-loglevel','error', ...run.input,
      '-map','0:v:0','-an','-sn','-dn','-filter_threads','1','-vf',
      `fps=1,scale=${modelSize}:${modelSize}:force_original_aspect_ratio=decrease,pad=${modelSize}:${modelSize}:0:0:color=0x727272`,
      '-pix_fmt','rgba','-threads','1','-f','rawvideo','pipe:1',
    ],{stdio:['ignore','pipe','ignore'],windowsHide:true});
    run.child = child;

    const watchdog = ()=>{
      clearTimeout(run.watchdog);
      run.watchdog = setTimeout(()=>child.kill('SIGKILL'),timeoutMs);
    };
    watchdog();
    child.on('error',()=>{});
    child.stdout.on('error',()=>child.kill('SIGKILL'));
    child.on('close',()=>{
      closed = true;
      if (current!==run) return;
      clearTimeout(run.watchdog);
      run.scene.reset();
      state = {status:'reconnecting',cameraKey:run.cameraKey};
      run.retry = setTimeout(()=>connect(run),retryMs);
    });

    child.stdout.on('data',chunk=>{
      if (current!==run) return;
      for (let offset=0;offset<chunk.length;) {
        const count = Math.min(frameBytes-position,chunk.length-offset);
        chunk.copy(buffer,position,offset,offset+count);
        offset += count;
        position += count;
        if (position!==frameBytes) continue;
        position = 0;
        watchdog();
        if (run.analyzing) continue;
        const frame = buffer;
        buffer = Buffer.allocUnsafe(frameBytes);
        const capturedAt = new Date().toISOString();
        run.analyzing = true;
        Promise.resolve().then(()=>detect(frame)).then(({detections,inferenceMs})=>{
          if (current!==run || closed) return;
          state = {status:'live',cameraKey:run.cameraKey,proposals:run.scene.observe(detections),frameId:++serial,capturedAt,inferenceMs,detections,rgba:frame.toString('base64')};
        }).catch(()=>{
          if (current===run && !closed) state = {status:'analysis-error',cameraKey:run.cameraKey};
        }).finally(()=>{run.analyzing=false;});
      }
    });
  }

  function start(source) {
    const input = cameraInput(source);
    stop();
    const cameraKey = cameraIdentity(source);
    current = {input,cameraKey,scene:createFurnitureScene(),analyzing:false};
    state = {status:'connecting',cameraKey};
    connect(current);
  }

  return {start,stop,snapshot(lastId) {
    if (lastId!==false && state.frameId && String(state.frameId)!==lastId) return state;
    const {rgba,...metadata} = state;
    return metadata;
  }};
}
