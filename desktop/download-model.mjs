import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';

const data = resolve(process.env.RESTO_DATA ?? 'data');
const url = 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.onnx';
const checksum = 'c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d';
await mkdir(data,{recursive:true});
const directory = await mkdtemp(join(data,'.model-'));
try {
  const partial = join(directory,'yolox.onnx');
  await promisify(execFile)('curl',['--fail','--location','--max-time','60','--output',partial,url]);
  if (createHash('sha256').update(await readFile(partial)).digest('hex') !== checksum) {
    throw new Error('YOLOX Nano checksum mismatch.');
  }
  await rename(partial,join(data,'yolox_nano.onnx'));
  console.log('YOLOX Nano installed.');
} finally {
  await rm(directory,{recursive:true,force:true});
}
