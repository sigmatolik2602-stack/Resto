const panel = document.getElementById('voice-panel');
const status = document.getElementById('voice-status');
const audio = document.getElementById('voice-audio');
const mute = document.getElementById('voice-mute');
const end = document.getElementById('voice-end');
let current;

async function api(path,payload) {
  const response=await fetch('/api/voice/'+path,payload===undefined?{}:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),
  });
  const data=await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

export function waitForIce(peer) {
  if (peer.iceGatheringState==='complete') return Promise.resolve();
  return new Promise(resolve=>{
    const listener=()=>{ if (peer.iceGatheringState==='complete') finish(); };
    const timer=setTimeout(finish,5000);
    function finish() {
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange',listener);
      resolve();
    }
    peer.addEventListener('icegatheringstatechange',listener);
  });
}

function close(call,message) {
  call.peer?.close();
  call.stream?.getTracks().forEach(track=>track.stop());
  clearTimeout(call.timer);
  if (current===call) {
    current=undefined;
    audio.srcObject=null;
    status.textContent=message;
    mute.disabled=end.disabled=true;
  }
}

async function watch(call) {
  if (current!==call) return;
  try {
    const incoming=await api('status?id='+call.id);
    if (current!==call) return;
    if (incoming.state==='ended') { close(call,'Звонок завершён или отклонён.'); return; }
    if (incoming.state==='connected' && !call.peer.remoteDescription) {
      await call.peer.setRemoteDescription({type:'answer',sdp:incoming.answer});
      if (current!==call) return;
      status.textContent='Сотрудник принял звонок. Подключаю звук…';
    }
    call.timer=setTimeout(()=>watch(call),900);
  } catch (error) { close(call,error.message); }
}

export async function startStaffCall(person) {
  if (current) { status.textContent='Сначала завершите текущий звонок.'; return; }
  panel.hidden=false;
  status.textContent='Подключаю микрофон…';
  const call={};
  current=call;
  end.disabled=false;
  mute.disabled=true;
  try {
    call.stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
    if (current!==call) { close(call,'Звонок отменён.'); return; }
    mute.disabled=false;
    mute.textContent='Выключить микрофон';
    const {iceServers}=await api('ice');
    if (current!==call) return;
    call.peer=new RTCPeerConnection({iceServers});
    call.peer.ontrack=event=>{
      if (current!==call) return;
      audio.srcObject=event.streams[0] ?? new MediaStream([event.track]);
      audio.play().catch(()=>{ status.textContent='Нажмите воспроизведение звука.'; });
    };
    call.peer.onconnectionstatechange=()=>{
      if (current!==call) return;
      if (call.peer.connectionState==='connected') status.textContent='Голосовая связь установлена.';
      if (call.peer.connectionState==='failed') {
        if (call.id) api('end',{id:call.id}).catch(()=>{});
        close(call,'Не удалось установить голосовую связь.');
      }
    };
    for(const track of call.stream.getTracks()) call.peer.addTrack(track,call.stream);
    await call.peer.setLocalDescription(await call.peer.createOffer());
    await waitForIce(call.peer);
    if (current!==call) return;
    const started=await api('start',{staffId:person.id,offer:call.peer.localDescription.sdp});
    call.id=started.id;
    if (current!==call) { await api('end',{id:call.id}); return; }
    status.textContent='Вызов · '+person.name;
    watch(call);
  } catch(error) { close(call,error.message); }
}

mute.onclick=()=>{
  const tracks=current?.stream?.getAudioTracks() ?? [];
  const enabled=!tracks[0]?.enabled;
  tracks.forEach(track=>{ track.enabled=enabled; });
  mute.textContent=enabled?'Выключить микрофон':'Включить микрофон';
};

end.onclick=async()=>{
  const call=current;
  if (!call) return;
  close(call,'Звонок завершён.');
  try { if (call.id) await api('end',{id:call.id}); }
  catch (error) { status.textContent=error.message; }
};

window.addEventListener('pagehide',()=>{
  if (current?.id) fetch('/api/voice/end',{method:'POST',keepalive:true,
    headers:{'Content-Type':'application/json'},body:JSON.stringify({id:current.id})}).catch(()=>{});
});
