import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import { createLiveCamera } from './live.mjs';
import { modelSize } from './public/model.js';

test('live camera analyzes HTTP frames, reconnects after a disconnect and stops',async t=>{
  const {stdout:fixture} = await promisify(execFile)('ffmpeg',[
    '-v','error','-f','lavfi','-i','testsrc2=size=160x120:rate=10','-t','1',
    '-c:v','mpeg2video','-threads','1','-f','mpegts','pipe:1',
  ],{encoding:'buffer'});
  let connections = 0;
  const server = createServer((req,res)=>{
    connections++;
    res.writeHead(200,{'Content-Type':'video/mp2t'});
    res.write(fixture);
    const writer = setInterval(()=>res.write(fixture),125);
    res.on('close',()=>clearInterval(writer));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const live = createLiveCamera(async frame=>{
    assert.equal(frame.length,modelSize*modelSize*4);
    return {detections:[],inferenceMs:0};
  },{retryMs:100,timeoutMs:4000});
  t.after(()=>{
    live.stop();
    server.closeAllConnections();
    return new Promise(resolve=>server.close(resolve));
  });
  const until = async predicate=>{
    for (let i=0;i<100;i++) {
      if (predicate()) return;
      await delay(50);
    }
    assert.fail('Camera state did not change in time.');
  };
  live.start({source:`http://127.0.0.1:${server.address().port}/feed`,kind:'url'});
  await until(()=>live.snapshot().status==='live');
  const frame = live.snapshot();
  assert.ok(frame.rgba);
  assert.equal(live.snapshot(String(frame.frameId)).rgba,undefined);
  server.closeAllConnections();
  await until(()=>connections>=2 && live.snapshot().frameId>frame.frameId);
  live.stop();
  assert.equal(live.snapshot().status,'stopped');
});

test('preview emits complete JPEGs across FFmpeg pipe chunks',async t=>{
  const {stdout:fixture}=await promisify(execFile)('ffmpeg',[
    '-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=10','-t','1',
    '-c:v','mpeg2video','-threads','1','-f','mpegts','pipe:1',
  ],{encoding:'buffer'});
  const live=createLiveCamera(async()=>({detections:[],inferenceMs:0}));
  const server=createServer((req,res)=>{
    if (req.url==='/preview') { live.subscribe(res); return; }
    res.writeHead(200,{'Content-Type':'video/mp2t'}).write(fixture);
    const timer=setInterval(()=>res.write(fixture),125);
    res.on('close',()=>clearInterval(timer));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{
    live.stop();
    server.closeAllConnections();
    return new Promise(resolve=>server.close(resolve));
  });
  const base=`http://127.0.0.1:${server.address().port}`;
  live.start({kind:'url',source:base+'/feed'});
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const response=await fetch(base+'/preview',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
  assert.match(response.headers.get('content-type'),/^multipart\/x-mixed-replace; boundary=resto-frame$/);
  const reader=response.body.getReader();
  const jpegEnd=Buffer.from([0xff,0xd9]);
  let buffer=Buffer.alloc(0);
  try {
    for (;;) {
      const {value,done}=await reader.read();
      assert.equal(done,false);
      buffer=Buffer.concat([buffer,value]);
      const firstEnd=buffer.indexOf(jpegEnd);
      if (firstEnd>=0 && buffer.indexOf(jpegEnd,firstEnd+2)>=0) break;
    }
    assert.ok(buffer.includes(Buffer.from([0xff,0xd8])));
  } finally { await reader.cancel(); }
});
