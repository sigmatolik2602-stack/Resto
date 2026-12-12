import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run=promisify(execFile);
export const demoPath=fileURLToPath(new URL('../sample-videos/restaurant-test-177s.mp4',import.meta.url));
let pending;

async function download() {
  if ((await stat(demoPath).catch(()=>null))?.size>0) return demoPath;
  const parent=dirname(demoPath);
  await mkdir(parent,{recursive:true});
  const scratch=await mkdtemp(join(parent,'.download-'));
  try {
    const input=join(scratch,'source.mp4');
    const output=join(scratch,'test.mp4');
    await run('curl',['--fail','--location','--max-time','60','--output',input,
      'https://raw.githubusercontent.com/anuj1611/ai-restaurant-cctv-monitoring/HEAD/sample%20video.mp4']);
    await run('ffmpeg',['-nostdin','-v','error','-stream_loop','2','-i',input,'-map','0:v:0','-an',
      '-c','copy','-movflags','+faststart',output],{timeout:30000});
    await rename(output,demoPath);
    return demoPath;
  } catch(error) {
    if (error.code==='ENOENT') throw new Error('Для подготовки ролика нужны curl и FFmpeg.');
    throw new Error('Не удалось подготовить тестовое видео. Проверьте доступ к GitHub и FFmpeg.');
  } finally { await rm(scratch,{recursive:true,force:true}); }
}

export function prepareDemoVideo() {
  pending ??= download().finally(()=>{pending=undefined;});
  return pending;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log(await prepareDemoVideo());
}
