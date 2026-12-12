import { InferenceSession, Tensor } from 'onnxruntime-node';

import { modelName, modelSize } from './public/model.js';

export const size = modelSize;
const labels = new Map([[0,'Человек'],[13,'Скамья'],[56,'Стул'],[57,'Диван'],[60,'Стол']]);
const confidence = 0.30;

function overlap(a,b) {
  const intersection = Math.max(0, Math.min(a.right,b.right)-Math.max(a.left,b.left)) *
    Math.max(0, Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
  const area = box => (box.right-box.left)*(box.bottom-box.top);
  return intersection / (area(a)+area(b)-intersection);
}

function decode(output, size) {
  const candidates = [];
  let offset = 0;
  for (const stride of [8,16,32]) {
    for (let y=0;y<size/stride;y++) {
      for (let x=0;x<size/stride;x++,offset+=85) {
        const probabilities = output.subarray(offset+5,offset+85);
        const best = probabilities.indexOf(Math.max(...probabilities));
        const score = output[offset+4]*probabilities[best];
        if (score < confidence || !labels.has(best)) continue;
        const centerX = (output[offset]+x)*stride;
        const centerY = (output[offset+1]+y)*stride;
        const halfW = Math.exp(output[offset+2])*stride/2;
        const halfH = Math.exp(output[offset+3])*stride/2;
        candidates.push({category: labels.get(best), score,
          left:centerX-halfW, top:centerY-halfH, right:centerX+halfW, bottom:centerY+halfH});
      }
    }
  }
  if (offset !== output.length) throw new Error('Неожиданная структура выхода YOLOX.');
  candidates.sort((a,b)=>b.score-a.score);
  const detections = [];
  for (const item of candidates) {
    if (!detections.some(other=>other.category===item.category && overlap(other,item)>0.45)) detections.push(item);
  }
  return detections;
}

export function createVision(model, inputSize = size) {
  const pixels = inputSize * inputSize;
  let session;
  let busy = false;
  return async function detect(frame) {
    if (frame.length !== pixels * 4) throw new Error('Некорректный размер кадра.');
    if (busy) throw new Error('Анализ уже выполняется.');
    busy = true;
    try {
      if (!session) {
        try {
          session = await InferenceSession.create(model,{intraOpNumThreads:2,executionProviders:['cpu']});
        } catch {
          throw new Error(`Модель ${modelName} недоступна. Выполните npm run model:download.`);
        }
      }
      const bgr = new Float32Array(pixels*3);
      for (let i=0;i<pixels;i++) {
        bgr[i]=frame[4*i+2];
        bgr[pixels+i]=frame[4*i+1];
        bgr[pixels*2+i]=frame[4*i];
      }
      const tensor = new Tensor('float32',bgr,[1,3,inputSize,inputSize]);
      const started = performance.now();
      const output = await session.run({images:tensor});
      return {detections:decode(output.output.data,inputSize), inferenceMs:Math.round(performance.now()-started)};
    } finally {
      busy = false;
    }
  };
}
