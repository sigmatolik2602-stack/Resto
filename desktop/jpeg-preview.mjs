const opening = Buffer.from([0xff,0xd8]);
const closing = Buffer.from([0xff,0xd9]);
const boundary = 'resto-frame';
const maxFrameBytes = 2 * 1024 * 1024;

export function createJpegPreview() {
  const viewers = new Set();
  let buffer = Buffer.alloc(0);
  let latest;

  function send(viewer,frame) {
    if (viewer.destroyed || viewer.writableEnded || viewer.writableNeedDrain) return;
    viewer.cork();
    viewer.write(`--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
    viewer.write(frame);
    viewer.write('\r\n');
    viewer.uncork();
  }

  function write(chunk) {
    buffer = Buffer.concat([buffer,chunk]);
    while (buffer.length>1) {
      const start = buffer.indexOf(opening);
      if (start<0) {
        buffer = buffer.subarray(-1);
        return;
      }
      if (start>0) buffer = buffer.subarray(start);
      const end = buffer.indexOf(closing,2);
      if (end<0) {
        if (buffer.length>maxFrameBytes) buffer = Buffer.alloc(0);
        return;
      }
      if (end<maxFrameBytes) {
        latest = buffer.subarray(0,end+2);
        for (const viewer of viewers) send(viewer,latest);
      }
      buffer = buffer.subarray(end+2);
    }
  }

  function subscribe(response) {
    if (viewers.size>=12) return false;
    response.writeHead(200,{'Content-Type':`multipart/x-mixed-replace; boundary=${boundary}`});
    response.flushHeaders();
    viewers.add(response);
    // Bound the lifetime of an open preview, including during server shutdown.
    const timer = setTimeout(()=>response.end(),30000);
    response.once('close',()=>{
      clearTimeout(timer);
      viewers.delete(response);
    });
    if (latest) send(response,latest);
    return true;
  }

  function clear() {
    buffer = Buffer.alloc(0);
    latest = undefined;
    for (const viewer of viewers) viewer.end();
    viewers.clear();
  }

  return {write,subscribe,clear};
}
