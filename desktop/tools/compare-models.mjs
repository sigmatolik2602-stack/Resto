import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createVision } from '../vision.mjs';

const [nano, small, ...videos] = process.argv.slice(2);
if (!nano || !small || !videos.length) {
  console.error('Usage: node desktop/tools/compare-models.mjs nano.onnx small.onnx video.mp4 ...');
  process.exit(1);
}
const run = promisify(execFile);
const models = [[416,createVision(nano,416),'Nano'],[640,createVision(small,640),'S']];
const observations = [];
for (const video of videos) {
  for (const second of [1,4,7]) {
    for (const [size,detect,model] of models) {
      const {stdout} = await run('ffmpeg',['-v','error','-ss',String(second),'-i',video,
        '-frames:v','1','-filter_threads','1','-vf',
        `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:0:0:color=0x727272`,
        '-pix_fmt','rgba','-threads','1','-f','rawvideo','pipe:1'],
        {encoding:'buffer',maxBuffer:2*1024*1024});
      const {detections,inferenceMs} = await detect(stdout);
      const counts = Object.fromEntries(['Стол','Стул','Человек'].map(category=>
        [category,detections.filter(d=>d.category===category).length]));
      observations.push({video,second,model,...counts,inferenceMs,detections});
    }
  }
}
console.log(JSON.stringify(observations,null,2));
