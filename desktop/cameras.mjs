import { createLiveCamera, cameraIdentity } from './live.mjs';

export function createCameraCollection(detect) {
  const feeds = new Map();
  let pending = Promise.resolve();

  function analyze(frame) {
    const result = pending.then(()=>detect(frame));
    pending = result.catch(()=>{});
    return result;
  }

  function start(source) {
    const name = typeof source.name==='string' ? source.name.trim() : '';
    if (name.length>80) throw new Error('Имя камеры должно быть не длиннее 80 символов.');
    const key = cameraIdentity(source);
    const prior = feeds.get(key);
    if (prior && prior.live.snapshot(false).status!=='stopped') return key;
    if (!prior && feeds.size>=10) throw new Error('Можно добавить до 10 источников.');
    const live = prior?.live ?? createLiveCamera(analyze);
    live.start(source);
    feeds.set(key,{live,name:name || prior?.name || `Камера ${feeds.size+1}`});
    return key;
  }

  function list() {
    return [...feeds].map(([id,{name,live}])=>({id,name,status:live.snapshot(false).status}));
  }

  function get(id) {
    if (id) return feeds.get(id)?.live;
    return feeds.values().next().value?.live;
  }

  return {
    analyze,start,list,get,
    forget(id) {
      if (!id || !feeds.has(id)) return;
      feeds.get(id).live.stop();
      feeds.delete(id);
    },
    close() { for (const {live} of feeds.values()) live.stop(); },
  };
}
