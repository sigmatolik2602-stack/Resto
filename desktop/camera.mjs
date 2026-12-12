import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function cameraInput({source, kind}) {
  if (typeof source !== 'string' || !source.trim() || source.length > 2048 || source.includes('\0')) {
    throw new Error('Укажите адрес потока или имя устройства.');
  }
  let input;
  if (kind === 'usb') {
    if (process.platform === 'win32') input = ['-f','dshow','-i',`video=${source}`];
    else if (process.platform === 'linux' && /^\/dev\/video\d+$/.test(source)) input = ['-f','v4l2','-i',source];
    else throw new Error('Для Linux укажите устройство вида /dev/video0.');
  } else if (kind === 'url') {
    let parsed;
    try { parsed = new URL(source); } catch { throw new Error('Введите полный адрес камеры.'); }
    if (!['rtsp:','rtsps:','http:','https:'].includes(parsed.protocol) || !parsed.hostname) {
      throw new Error('Поддерживаются RTSP, RTSPS, HTTP и HTTPS.');
    }
    const rtsp = ['rtsp:','rtsps:'].includes(parsed.protocol);
    input = [
      '-protocol_whitelist','http,https,tcp,tls,rtp,udp,crypto,rtsp',
      ...(rtsp ? ['-rtsp_transport','tcp'] : []), '-i', source,
    ];
  } else {
    throw new Error('Неизвестный тип источника.');
  }

  return input;
}

export async function record({source, kind, seconds}, signal) {
  const input = cameraInput({source, kind});
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
    throw new Error('Длительность должна быть от 1 до 60 секунд.');
  }

  const directory = await mkdtemp(join(tmpdir(), 'resto-'));
  const file = join(directory, 'clip.mp4');
  const cleanup = () => rm(directory, {recursive:true, force:true});
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', [
        '-nostdin','-hide_banner','-loglevel','error', ...input,
        '-map','0:v:0','-an','-sn','-dn','-t',String(seconds),
        '-vf',"scale='min(1280,iw)':-2:force_divisible_by=2,pad=ceil(iw/2)*2:ceil(ih/2)*2",
        '-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p',
        '-movflags','+faststart','-abort_on','empty_output',file,
      ], {stdio:'ignore', windowsHide:true});
      let timeExceeded = false;
      const timer = setTimeout(() => { timeExceeded = true; child.kill('SIGKILL'); }, (seconds + 15) * 1000);
      const cancel = () => child.kill('SIGKILL');
      signal?.addEventListener('abort', cancel, {once:true});
      if (signal?.aborted) cancel();
      let unavailable = false;
      child.on('error', () => { unavailable = true; });
      child.once('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (code === 0 && !signal?.aborted && !timeExceeded) resolve();
        else reject(new Error(unavailable ? 'Не удалось запустить FFmpeg.' : timeExceeded ?
          'Истекло время захвата видео.' : 'Клип не получен. Проверьте источник и доступ к нему.'));
      });
    });
    return {file, size:(await stat(file)).size, cleanup};
  } catch (error) {
    await cleanup();
    throw error;
  }
}
