import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';

import { modelFile, modelName } from './public/model.js';

const data = resolve(process.env.RESTO_DATA ?? 'data');
const url = `https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/${modelFile}`;
const checksum = 'c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063';
await mkdir(data,{recursive:true});
const directory = await mkdtemp(join(data,'.model-'));
try {
  const partial = join(directory,'yolox.onnx');
  await promisify(execFile)('curl',['--fail','--location','--max-time','60','--output',partial,url]);
  if (createHash('sha256').update(await readFile(partial)).digest('hex') !== checksum) {
    throw new Error('YOLOX-S checksum mismatch.');
  }
  await rename(partial,join(data,modelFile));
  console.log(`${modelName} installed.`);
} finally {
  await rm(directory,{recursive:true,force:true});
}
