import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { modelSize } from './public/model.js';

export function createContourEngine(python = process.env.RESTO_CONTOUR_PYTHON ?? 'python3') {
  let busy = false;
  return function contours(frame,detections) {
    if (busy) throw new Error('Контуры другого кадра ещё вычисляются.');
    busy = true;
    // Bound work per selected frame, including in busy scenes.
    const candidates = detections.slice(0,30);
    return new Promise((resolve,reject)=>{
      const script = fileURLToPath(new URL('./contours.py',import.meta.url));
      const child = spawn(python,[script],{stdio:['pipe','pipe','ignore'],windowsHide:true});
      const timer = setTimeout(()=>child.kill('SIGKILL'),15000);
      let output = '';
      child.stdout.setEncoding('utf8').on('data',chunk=>{
        output += chunk;
        if (output.length>256_000) child.kill('SIGKILL');
      });
      child.stdin.on('error',()=>{});
      child.on('error',()=>{});
      child.once('close',code=>{
        clearTimeout(timer);
        busy = false;
        if (code!==0) {
          reject(new Error('Контуры недоступны. Проверьте Python и пакет OpenCV.'));
          return;
        }
        try {
          const polygons = JSON.parse(output);
          resolve(candidates.map((box,index)=>({...box,contour:polygons[index]})));
        } catch (error) { reject(error); }
      });
      child.stdin.write(JSON.stringify({size:modelSize,detections:candidates})+'\n');
      child.stdin.end(frame);
    });
  };
}
