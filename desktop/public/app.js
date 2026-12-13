import { startStaffCall } from './voice.js';
import { modelName, modelSize } from './model.js';

const $ = id => document.getElementById(id);
const editor = $('editor');
let submitEdit;
let mediaUrl;
let captureRequest;

function el(tag, content, className) {
  const element = document.createElement(tag);
  if (content !== undefined) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function button(title, onClick) {
  const element = el('button',title);
  element.addEventListener('click',onClick);
  return element;
}

function errorText(id, message) {
  $(id).textContent = message ?? '';
  $(id).hidden = !message;
}

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error);
  return value;
}

function navigate() {
  const requested = location.hash.slice(1);
  const pages = [...document.querySelectorAll('.page')];
  const page = pages.some(section=>section.id===requested) ? requested : 'overview';
  for (const section of pages) section.hidden = section.id !== page;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + page) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
}

function openEditor(title, fields, submit) {
  $('editor-title').textContent = title;
  $('fields').replaceChildren(...fields.map(({name,label,value,type,min,max,step,optional,options})=>{
    const wrapper = el('label',label);
    if (options) {
      const select = el('select');
      select.name = name;
      select.setAttribute('aria-label',label);
      for (const [key,title] of options) {
        const option = el('option',title);
        option.value = key;
        select.append(option);
      }
      select.value = value ?? options[0][0];
      wrapper.append(select);
      return wrapper;
    }
    const input = el('input');
    Object.assign(input,{name,type:type ?? 'text',value:value ?? '',required:!optional});
    if (type === 'number') Object.assign(input,{min,max,step:step ?? 1});
    else input.maxLength = 80;
    wrapper.append(input);
    return wrapper;
  }));
  errorText('editor-error');
  submitEdit = submit;
  editor.showModal();
}

$('close-editor').onclick = ()=>editor.close();
$('editor-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const controls = [...event.currentTarget.querySelectorAll('button')];
  controls.forEach(control=>control.disabled=true);
  try {
    const state = await submitEdit(Object.fromEntries(new FormData(event.currentTarget)));
    render(state);
    editor.close();
  } catch (error) {
    errorText('editor-error',error.message);
  } finally {
    controls.forEach(control=>control.disabled=false);
  }
});

function editTable(table) {
  openEditor(table ? 'Изменить столик' : 'Добавить столик', [
    {name:'number',label:'Номер',value:table?.number},
    {name:'hall',label:'Зал',value:table?.hall},
    {name:'capacity',label:'Мест',type:'number',min:1,max:200,value:table?.capacity ?? 4},
  ], data=>api('tables',{...data,id:table?.id,capacity:Number(data.capacity)}));
}
$('add-table').onclick = ()=>editTable();

function list(id, items, empty, format) {
  $(id).replaceChildren(...(items.length ? items.map(format) : [el('p',empty,'empty')]));
}

function row(title, detail, actions=[]) {
  const element = el('div',undefined,'record');
  const info = el('div');
  info.append(el('strong',title),el('small',detail));
  const controls = el('div',undefined,'actions');
  controls.append(...actions);
  element.append(info,controls);
  return element;
}

function pay(visitId) {
  openEditor('Подтвердить оплату',[
    {name:'amount',label:'Сумма (необязательно)',type:'number',min:0.01,max:10000000,step:0.01,optional:true},
  ], data=>api('payments',{visitId,amountMinor:data.amount ? Math.round(Number(data.amount)*100) : null}));
}

function tableRow(table) {
  const actions = [button('Изменить',()=>editTable(table)),button('Назначить официанта',()=>assignWaiter(table))];
  if (table.visit_id) {
    if (!table.payment_id) actions.push(button('Оплатили',()=>pay(table.visit_id)));
    actions.push(button('Завершить',()=>{
      openEditor('Завершить посещение',[],()=>api('visits/end',{visitId:table.visit_id}));
    }));
  } else {
    actions.push(button('Посадить гостей',()=>{
      openEditor('Начать посещение',[
        {name:'guests',label:'Количество гостей',type:'number',min:1,max:200,value:1},
      ], data=>api('visits/start',{tableId:table.id,guests:Number(data.guests)}));
    }));
  }
  const paid = table.payment_id ? 'оплата подтверждена' : 'оплата не подтверждена';
  const status = table.visit_id ? `гостей: ${table.guests} · ${paid}` : 'свободен';
  return row(`Столик ${table.number}`,`${table.hall} · мест: ${table.capacity} · ${status}${table.waiter_name ? ' · '+table.waiter_name : ''}`,actions);
}

const time = value=>new Date(value).toLocaleString('ru-RU');
const money = amount=>(amount/100).toLocaleString('ru-RU',{maximumFractionDigits:2});

function render({tables,visits,payments,summary}) {
  $('occupied').textContent = `${tables.filter(t=>t.visit_id).length} / ${tables.length}`;
  $('guests').textContent = tables.reduce((sum,t)=>sum+(t.guests ?? 0),0);
  $('completed').textContent = summary.completed;
  $('review').textContent = summary.review;
  $('revenue').textContent = `Сумма действующих подтверждений: ${money(summary.revenue)}`;

  const halls = new Map();
  for (const table of tables) {
    if (!halls.has(table.hall)) halls.set(table.hall,[]);
    halls.get(table.hall).push(table);
  }
  const hallFilter = $('report-form').elements.hall;
  const selectedHall = hallFilter.value;
  const allHalls = el('option','Все залы');
  allHalls.value = '';
  hallFilter.replaceChildren(allHalls,...[...halls.keys()].map(hall=>{
    const option = el('option',hall);
    option.value = hall;
    return option;
  }));
  hallFilter.value = halls.has(selectedHall) ? selectedHall : '';
  list('halls',[...halls],'Добавьте столики, чтобы увидеть загрузку залов.',([hall,items])=>{
    const section = el('section',undefined,'hall');
    const tiles = el('div',undefined,'tiles');
    for (const item of items) {
      const tile = el('a',`${item.number} · ${item.guests ?? 0}/${item.capacity}`,item.visit_id?'tile active':'tile');
      tile.href = '#tables';
      tiles.append(tile);
    }
    section.append(el('h2',hall),tiles);
    return section;
  });

  list('table-list',tables,'Столиков пока нет.',tableRow);
  list('visit-list',visits,'Посещений пока нет.',visit=>{
    const status = visit.payment_id ? 'Оплата подтверждена' :
      visit.ended_at ? 'Требуется проверка расчёта' : 'Оплата не подтверждена';
    return row(`${visit.hall} · столик ${visit.number}`,
      `Гостей: ${visit.guests} · ${time(visit.started_at)} → ${visit.ended_at ? time(visit.ended_at) : 'идёт'} · ${status}`,
      visit.payment_id ? [] : [button('Оплатили',()=>pay(visit.id))]);
  });
  list('payment-list',payments,'Подтверждений пока нет.',payment=>{
    const detail = payment.corrected_at ? `Отменено ${time(payment.corrected_at)} · ${payment.reason}` :
      payment.amount_minor === null ? 'Сумма не указана' : money(payment.amount_minor);
    return row(`${payment.hall} · столик ${payment.number}`,`${time(payment.confirmed_at)} · ${detail}${payment.confirmed_by ? ' · сотрудник ' + payment.confirmed_by : ' · Desktop'}`,
      payment.corrected_at ? [] : [button('Исправить',()=>{
        openEditor('Отменить подтверждение', [{name:'reason',label:'Причина исправления'}],
          data=>api('payments/correct',{paymentId:payment.id,reason:data.reason}));
      })]);
  });
}

function showMedia(blob, title, downloadable) {
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  mediaUrl = typeof blob==='string' ? null : URL.createObjectURL(blob);
  $('player').src = mediaUrl ?? blob;
  $('player').hidden = false;
  $('video-empty').hidden = true;
  $('media-title').textContent = title;
  $('media-state').textContent = 'Загрузка';
  $('save-clip').hidden = !downloadable;
  $('save-clip').href = mediaUrl ?? blob;
}

$('player').addEventListener('loadeddata',()=>{
  $('media-state').textContent = 'Готово';
});
$('player').addEventListener('error',()=>{
  $('media-state').textContent = 'Ошибка видео';
  $('capture-status').textContent = 'Браузер не смог декодировать видео.';
});
$('video-file').addEventListener('change',event=>{
  const [file] = event.currentTarget.files;
  if (file) {
    $('capture-status').textContent = '';
    showMedia(file,file.name,false);
  }
  event.currentTarget.value = '';
});
$('capture').elements.kind.addEventListener('change',event=>{
  $('capture').elements.source.placeholder = event.target.value === 'usb' ? '/dev/video0 или имя устройства Windows' : 'rtsp://camera.local/stream';
});
$('capture').addEventListener('submit',async event=>{
  event.preventDefault();
  if (captureRequest) return;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  const submit = event.currentTarget.querySelector('[type=submit]');
  const cancel = $('cancel-capture');
  captureRequest = new AbortController();
  submit.disabled = true;
  cancel.hidden = false;
  $('capture-status').textContent = 'Запись тестового клипа…';
  try {
    const response = await fetch('/api/camera/record',{
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...data,seconds:Number(data.seconds)}), signal:captureRequest.signal,
    });
    if (!response.ok) throw new Error((await response.json()).error);
    showMedia(await response.blob(),'Тестовый клип камеры',true);
    $('capture-status').textContent = 'Клип получен.';
  } catch (error) {
    $('capture-status').textContent = error.name === 'AbortError' ? 'Запись отменена.' : error.message;
  } finally {
    captureRequest = undefined;
    submit.disabled = false;
    cancel.hidden = true;
  }
});

$('cancel-capture').onclick = ()=>captureRequest?.abort();
$('fullscreen').onclick = async ()=>{
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (error) { errorText('alert',error.message); }
};
document.addEventListener('fullscreenchange',()=>{
  $('fullscreen').textContent = document.fullscreenElement ? 'Свернуть экран' : 'На весь экран';
});
window.addEventListener('hashchange',navigate);
navigate();
api('state').then(render).catch(error=>errorText('alert',error.message));

const video = $('player');
const overlay = $('overlay');
const layers = $('vision-layers');
let currentAnalysis;
let frameGeneration = 0;
function clearOverlay() {
  frameGeneration++;
  overlay.hidden = true;
  currentAnalysis = undefined;
  layers.hidden = true;
}
for (const event of ['play','seeking','emptied']) video.addEventListener(event,clearOverlay);
video.addEventListener('loadeddata',()=> { $('analyze').disabled = false; });
for (const event of ['emptied','error']) video.addEventListener(event,()=> { $('analyze').disabled = true; });
new ResizeObserver(clearOverlay).observe(video);

function outline(context,polygon,transform) {
  if (!polygon || polygon.length<3) return false;
  context.beginPath();
  for (const [index,point] of polygon.entries()) {
    const [x,y] = transform(point);
    if (index===0) context.moveTo(x,y);
    else context.lineTo(x,y);
  }
  context.closePath();
  context.stroke();
  return true;
}

function drawAnalysis() {
  if (!currentAnalysis) return;
  const {detections,width,height} = currentAnalysis;
  overlay.width = video.clientWidth;
  overlay.height = video.clientHeight;
  const scale = Math.min(overlay.width/width,overlay.height/height);
  const left = (overlay.width-width*scale)/2;
  const top = (overlay.height-height*scale)/2;
  const drawing = overlay.getContext('2d');
  const colors = {Человек:'#f4c878',Стол:'#82bdff'};
  const visible = new Set([...layers.querySelectorAll('input:checked')].map(input=>input.dataset.layer));
  drawing.font = '13px system-ui';
  drawing.lineWidth = 2;
  for (const box of detections) {
    const layer = {Человек:'people',Стол:'tables'}[box.category] ?? 'seats';
    if (!visible.has(layer)) continue;
    const x = left+Math.max(0,box.left)*scale;
    const y = top+Math.max(0,box.top)*scale;
    const right = left+Math.min(width,box.right)*scale;
    const bottom = top+Math.min(height,box.bottom)*scale;
    if (right<=x || bottom<=y) continue;
    const title = `${box.category} ${Math.round(box.score*100)}%`;
    const color = colors[box.category] ?? '#78e0b3';
    drawing.strokeStyle = color;
    const outlined = outline(drawing,box.contour,([px,py])=>[left+px*scale,top+py*scale]);
    const boxes = $('clip-boxes').checked;
    if (boxes) drawing.strokeRect(x,y,right-x,bottom-y);
    if (!boxes && !outlined) continue;
    drawing.fillStyle = color;
    drawing.fillRect(x,y,drawing.measureText(title).width+8,19);
    drawing.fillStyle = '#111b20';
    drawing.fillText(title,x+4,y+14);
  }
  overlay.hidden = false;
}
layers.addEventListener('change',drawAnalysis);

$('analyze').addEventListener('click',async ()=>{
  if (video.readyState < 2) return;
  video.pause();
  clearOverlay();
  const generation = frameGeneration;
  const size = modelSize;
  const ratio = size/Math.max(video.videoWidth,video.videoHeight);
  const width = Math.floor(video.videoWidth*ratio);
  const height = Math.floor(video.videoHeight*ratio);
  const frame = document.createElement('canvas');
  frame.width = frame.height = size;
  const context = frame.getContext('2d');
  context.fillStyle = '#727272';
  context.fillRect(0,0,size,size);
  context.drawImage(video,0,0,width,height);
  $('analyze').disabled = true;
  $('capture-status').textContent = 'Анализ кадра…';
  try {
    const response = await fetch('/api/vision/frame?contours='+Number($('clip-contours').checked),{
      method:'POST',headers:{'Content-Type':'application/octet-stream'},
      body:context.getImageData(0,0,size,size).data,
    });
    const {detections,inferenceMs,error,contourWarning} = await response.json();
    if (!response.ok) throw new Error(error);
    if (generation !== frameGeneration) {
      $('capture-status').textContent = 'Кадр изменился. Запустите анализ снова.';
      return;
    }
    currentAnalysis = {detections,width,height};
    layers.hidden = false;
    drawAnalysis();
    $('capture-status').textContent = `${modelName} · объектов: ${detections.length} · контуров: ${detections.filter(box=>box.contour?.length).length} · инференс: ${inferenceMs} мс.` +
      (contourWarning ? ` ${contourWarning} Можно включить прямоугольники.` : '');
  } catch (error) {
    $('capture-status').textContent = error.message;
  } finally {
    $('analyze').disabled = video.readyState < 2;
  }
});

const reportForm = $('report-form');
let exportRows = [];
const today = new Date();
const dateInput = date=>[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
reportForm.elements.from.value = dateInput(new Date(today.getFullYear(),today.getMonth(),1));
reportForm.elements.to.value = dateInput(today);
reportForm.addEventListener('input',()=>{
  exportRows = [];
  $('report-download').disabled = true;
  $('report-results').hidden = true;
  $('report-summary').textContent = '';
});

reportForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const values = new FormData(reportForm);
  const from = new Date(values.get('from')+'T00:00:00');
  const to = new Date(values.get('to')+'T00:00:00');
  to.setDate(to.getDate()+1);
  const submit = reportForm.querySelector('[type=submit]');
  const controls = [...reportForm.elements].filter(control=>control!==$('report-download'));
  controls.forEach(control=>control.disabled=true);
  $('report-download').disabled = true;
  $('report-results').hidden = true;
  $('report-summary').textContent = 'Загрузка отчёта…';
  try {
    const params = new URLSearchParams({from:from.toISOString(),to:to.toISOString(),hall:values.get('hall')});
    exportRows = await api('reports/visits?'+params);
    const total = exportRows.reduce((sum,visit)=>sum+(visit.amount_minor ?? 0),0);
    $('report-summary').textContent = `Посещений: ${exportRows.length} · подтверждённая сумма: ${money(total)}`;
    list('report-list',exportRows,'За выбранный период посещений нет.',visit=>{
      const duration = visit.ended_at ? Math.round((Date.parse(visit.ended_at)-Date.parse(visit.started_at))/60000) : null;
      return row(`${visit.hall} · столик ${visit.number}`,
        `${time(visit.started_at)} · гостей: ${visit.guests} · ${duration===null?'идёт':duration+' мин.'}`);
    });
    $('report-results').hidden = false;
    $('report-download').disabled = !exportRows.length;
  } catch (error) {
    $('report-summary').textContent = error.message;
  } finally {
    controls.forEach(control=>control.disabled=false);
    submit.disabled = false;
  }
});

$('report-download').onclick = ()=>{
  const quote = value=>{
    const text = String(value ?? '');
    const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'"+text : text;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  const fields = ['id','hall','number','guests','started_at','ended_at','confirmed_at','amount_minor'];
  const csv = [fields.join(';'),...exportRows.map(item=>fields.map(field=>quote(item[field])).join(';'))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
  const download = el('a');
  download.href = url;
  download.download = 'resto-visits.csv';
  download.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
};

const liveCanvas = $('live-frame');
let liveSnapshot;
let liveResponsibility=[];
let frozen = false;

function drawLive() {
  if (!liveSnapshot) return;
  const {rgba,detections} = liveSnapshot;
  const context = liveCanvas.getContext('2d');
  const pixels = Uint8ClampedArray.from(atob(rgba),char=>char.charCodeAt(0));
  context.putImageData(new ImageData(pixels,modelSize,modelSize),0,0);
  const boxes = $('live-overlay').checked;
  context.font = '13px system-ui';
  context.lineWidth = 2;
  for (const box of detections) {
    if ($('live-owned').checked && (box.category!=='Стол' || !liveResponsibility.some(task=>{
      if (!task.region) return false;
      const {left,right,top,bottom}=task.region;
      const x=(box.left+box.right)/(2*modelSize);
      const y=(box.top+box.bottom)/(2*modelSize);
      return x>=left && x<=right && y>=top && y<=bottom;
    }))) continue;
    context.strokeStyle = box.category==='Человек' ? '#f4c878' : '#78e0b3';
    const outlined = outline(context,box.contour,point=>point);
    if (boxes) context.strokeRect(box.left,box.top,box.right-box.left,box.bottom-box.top);
    if (!boxes && !outlined) continue;
    context.fillStyle = context.strokeStyle;
    context.fillText(box.category,Math.max(0,box.left),Math.max(14,box.top));
  }
}

function updateCameras(select,cameras,desired=select.value) {
  const signature = JSON.stringify(cameras);
  if (select.dataset.signature!==signature) {
    const options = cameras.map(camera=>{
      const item = el('option',camera.name);
      item.value = camera.id;
      return item;
    });
    if (!options.length) options.push(el('option','Камеры не добавлены'));
    select.replaceChildren(...options);
    select.dataset.signature = signature;
  }
  if (cameras.some(camera=>camera.id===desired)) select.value = desired;
}

function showLive(snapshot,selectNew=false) {
  updateCameras($('live-select'),snapshot.cameras ?? [],selectNew ? snapshot.cameraKey : undefined);
  if (frozen) return;
  liveResponsibility=snapshot.responsibility ?? [];
  $('live-responsibility').textContent = liveResponsibility.length ?
    `Назначено столиков: ${liveResponsibility.length}` : 'Нет назначенных столиков. Проверьте общую карту и калибровку.';
  const names = {stopped:'Остановлен',connecting:'Подключение…',reconnecting:'Камера недоступна. Переподключение…',
    'analysis-error':'Ошибка анализа кадра',live:'Анализ идёт'};
  $('live-status').textContent = snapshot.status==='live' ?
    `${names.live} · ${new Date(snapshot.capturedAt).toLocaleTimeString('ru-RU')}` : names[snapshot.status];
  if (snapshot.status!=='live') {
    liveSnapshot = undefined;
    liveCanvas.hidden = true;
  } else if (snapshot.rgba) {
    liveSnapshot = snapshot;
    liveCanvas.hidden = false;
    drawLive();
  }
}

liveCanvas.width = liveCanvas.height = modelSize;
$('live-overlay').onchange = drawLive;
$('live-owned').onchange = drawLive;
let liveCommand = false;
let liveRevision = 0;

function resumeLive() {
  frozen = false;
  liveRevision++;
  liveSnapshot = undefined;
  liveCanvas.hidden = true;
  $('live-contour').textContent = 'Контуры текущего кадра';
  $('live-contour-status').textContent = '';
}

$('live-contour').onclick = async ()=>{
  if (frozen) { resumeLive(); return; }
  if (!liveSnapshot) return;
  const frame = liveSnapshot;
  const revision = ++liveRevision;
  frozen = true;
  $('live-contour').textContent = 'Продолжить просмотр';
  $('live-contour-status').textContent = 'Вычисляю контуры для выбранного кадра…';
  try {
    const query = new URLSearchParams({camera:$('live-select').value,frame:frame.frameId});
    const {detections} = await api('camera/contours?'+query);
    if (revision!==liveRevision) return;
    liveSnapshot = {...frame,detections};
    drawLive();
    $('live-contour-status').textContent = `Кадр остановлен · контуров: ${detections.filter(box=>box.contour?.length).length}`;
  } catch (error) {
    if (revision!==liveRevision) return;
    resumeLive();
    $('live-contour-status').textContent = error.message;
  }
};

async function controlLive(method,data,remove=false) {
  if (liveCommand) return;
  liveCommand = true;
  resumeLive();
  errorText('alert');
  try {
    const query = new URLSearchParams({camera:$('live-select').value});
    const response = await fetch(`/api/camera/${remove?'source':'live'}?${query}`,{
      method, headers:data ? {'Content-Type':'application/json'} : {}, body:JSON.stringify(data),
    });
    const snapshot = await response.json();
    if (!response.ok) throw new Error(snapshot.error);
    if (method==='POST') liveSnapshot = undefined;
    showLive(snapshot,method==='POST');
  } catch (error) {
    errorText('alert',error.message);
  } finally {
    liveCommand = false;
  }
}

$('live-start').onclick = ()=>{
  const form = $('capture');
  if (!form.elements.source.reportValidity()) return;
  controlLive('POST',{source:form.elements.source.value,kind:form.elements.kind.value,name:$('live-name').value});
};
$('live-stop').onclick = ()=>controlLive('DELETE');
$('live-forget').onclick = ()=>controlLive('DELETE',undefined,true);
$('live-select').onchange = ()=>{
  resumeLive();
};

async function pollLive() {
  if (!liveCommand && !frozen && !$('camera').hidden && !document.hidden) {
    const revision = liveRevision;
    try {
      const query = new URLSearchParams({camera:$('live-select').value,after:liveSnapshot?.frameId ?? ''});
      const snapshot = await api('camera/live?'+query);
      if (revision===liveRevision) showLive(snapshot);
    } catch {
      if (revision!==liveRevision) { setTimeout(pollLive,1100); return; }
      $('live-status').textContent = 'Связь с RESTO потеряна';
      liveSnapshot = undefined;
      liveCanvas.hidden = true;
    }
  }
  setTimeout(pollLive,1100);
}
pollLive();

const floorCanvas = $('floor-canvas');
let floorRevision = 0;

function drawFloor({proposals,zones,status,cameras}) {
  updateCameras($('floor-camera'),cameras ?? []);
  const cameraId = $('floor-camera').value;
  const context = floorCanvas.getContext('2d');
  const size = floorCanvas.width;
  context.clearRect(0,0,size,size);
  context.strokeStyle = '#293646';
  context.lineWidth = 1;
  for (let point=0;point<size;point+=40) {
    context.beginPath();
    context.moveTo(point,0);
    context.lineTo(point,size);
    context.moveTo(0,point);
    context.lineTo(size,point);
    context.stroke();
  }
  context.font = 'bold 16px system-ui';
  for (const [boxes,pending] of [[zones,false],[proposals,true]]) {
    for (const [index,box] of boxes.entries()) {
      const x = box.left*size;
      const y = box.top*size;
      const width = (box.right-box.left)*size;
      const height = (box.bottom-box.top)*size;
      context.fillStyle = pending ? '#263b55' : '#235246';
      context.fillRect(x,y,width,height);
      context.strokeStyle = pending ? '#82bdff' : '#78e0b3';
      context.lineWidth = 2;
      context.setLineDash(pending ? [5,4] : []);
      context.strokeRect(x,y,width,height);
      context.fillStyle = '#eff4f7';
      context.fillText(pending ? `+${index+1}` : box.number,x+4,y+17,Math.max(1,width-8));
    }
  }
  context.setLineDash([]);
  $('floor-state').textContent = status==='live' ? `Найдено новых зон: ${proposals.length}` : 'Нет свежих наблюдений';
  const target = $('floor-list');
  target.replaceChildren();
  for (const zone of zones) {
    target.append(row(`${zone.hall} · столик ${zone.number}`,`Мест: ${zone.capacity}`,[
      button('Отвязать',async ()=>{
        try {
          await api('floor/unlink',{tableId:zone.table_id});
          floorRevision++;
          await refreshFloor();
        } catch (error) { errorText('alert',error.message); }
      }),
    ]));
  }
  for (const [index,box] of proposals.entries()) {
    target.append(row(`Зона +${index+1}`,box.estimatedSeats ?
      `Замечено стульев рядом: ${box.estimatedSeats}` : 'Число мест не определено',[
      button('Подтвердить',()=>openEditor('Подтвердить зону столика',[
        {name:'number',label:'Номер столика'},
        {name:'hall',label:'Зал'},
        {name:'capacity',label:'Вместимость нового столика',type:'number',min:1,max:200,value:box.estimatedSeats || undefined},
      ],async data=>{
        const result = await api('floor',{...data,cameraId,proposalId:box.id,capacity:Number(data.capacity)});
        floorRevision++;
        await refreshFloor();
        return result;
      })),
    ]));
  }
  if (!target.children.length) target.append(el('p','Зоны появятся, когда камера несколько раз увидит одни и те же столики.','empty'));
}

async function refreshFloor() {
  const revision = floorRevision;
  try {
    const data = await api('floor?'+new URLSearchParams({camera:$('floor-camera').value}));
    if (revision===floorRevision) drawFloor(data);
  } catch (error) { errorText('alert',error.message); }
}

async function pollFloor() {
  if (!$('floor').hidden && !document.hidden && !editor.open) await refreshFloor();
  setTimeout(pollFloor,1500);
}
$('floor-camera').onchange = ()=>{ floorRevision++; refreshFloor(); };
pollFloor();

const staffRoles = [['waiter','Официант'],['manager','Менеджер'],['admin','Администратор'],['owner','Владелец']];

async function staffUpdate(path,data) {
  const state = await api(path,data);
  if (!$('staff').hidden) await refreshStaff();
  return state;
}

function editStaff(person) {
  openEditor(person ? 'Изменить сотрудника' : 'Добавить сотрудника',[
    {name:'name',label:'Имя',value:person?.name},
    {name:'phone',label:'Телефон',type:'tel',value:person?.phone,optional:true},
    {name:'role',label:'Роль',options:staffRoles,value:person?.role},
    {name:'available',label:'Доступность для дополнительной смены',options:[['0','Недоступен'],['1','Доступен']],
      value:String(person?.available ?? 0)},
  ],data=>staffUpdate('staff',{...data,id:person?.id,available:data.available==='1'}));
}

$('add-staff').onclick = ()=>editStaff();

async function assignWaiter(table) {
  try {
    const {staff} = await api('staff');
    const options = [['','Без назначения'],...staff.filter(person=>person.role==='waiter' && !person.suspended_at)
      .map(person=>[String(person.id),person.name])];
    openEditor(`Назначение на столик ${table.number}`,[{name:'staffId',label:'Официант',options,
      value:table.waiter_id ? String(table.waiter_id) : ''}],
      data=>staffUpdate('staff/assign',{tableId:table.id,staffId:data.staffId ? Number(data.staffId) : null}));
  } catch (error) { errorText('alert',error.message); }
}

async function refreshStaff() {
  try {
    const {staff,history,workload} = await api('staff');
    const metrics = [['Гостей за столиками',workload.guests],['Официантов на смене',workload.onShift],
      ['Нужно официантов',workload.recommended],['Дополнительная потребность',workload.shortage]];
    $('staff-metrics').replaceChildren(...metrics.map(([title,value])=>{
      const card = el('article');
      card.append(el('span',title),el('strong',value));
      return card;
    }));
    $('staff-available').textContent = `Норматив: ${workload.ratio} гостей на официанта. `+
      `Доступны вне смены: ${workload.available.map(person=>person.name).join(', ') || 'никого'}.`;
    $('staff-policy').onclick = ()=>openEditor('Норматив нагрузки',[
      {name:'ratio',label:'Максимум гостей на официанта',type:'number',min:1,max:500,value:workload.ratio},
    ],data=>staffUpdate('staff/workload',{ratio:Number(data.ratio)}));
    list('staff-list',staff,'Сотрудников пока нет.',person=>{
      const role = staffRoles.find(([code])=>code===person.role)[1];
      const status = person.suspended_at ? 'отстранён' : person.shift_id ? 'на смене' : person.available ? 'доступен для смены' : 'вне смены';
      return row(person.name,`${role} · ID ${person.id} · ${status} · столиков: ${person.assigned} · оплат: ${person.payments}${person.phone?' · '+person.phone:''}`,[
        ...(!person.suspended_at ? [button('Позвонить',()=>startStaffCall(person))] : []),
        button('В очередь звонков',async ()=>{
          try {
            await api('calls/request',{staffId:person.id});
            location.hash = 'calls';
          } catch (error) { errorText('alert',error.message); }
        }),
        button('Изменить',()=>editStaff(person)),
        button('История оплат',async ()=>{
          try {
            const payments = await api('staff/payments?staff='+person.id);
            $('staff-payment-title').textContent = 'История оплат · '+person.name;
            list('staff-payment-list',payments,'Подтверждений через приложение пока нет.',payment=>row(
              `${payment.hall} · столик ${payment.number}`,
              `${time(payment.confirmed_at)} · ${payment.amount_minor==null?'Сумма не указана':money(payment.amount_minor)}${payment.corrected_at?' · Подтверждение отменено':''}`,
            ));
            $('staff-payment-panel').hidden = false;
          } catch (error) { errorText('alert',error.message); }
        }),
        button(person.suspended_at?'Восстановить доступ':'Отстранить',()=>{
          openEditor(person.suspended_at?'Восстановить доступ?':'Отстранить и закрыть активную смену?',[],
            ()=>staffUpdate('staff/suspend',{staffId:person.id,suspended:!person.suspended_at}));
        }),
        ...(!person.suspended_at ? [button(person.shift_id?'Завершить смену':'Начать смену',()=>{
          openEditor(person.shift_id?'Завершить смену?':'Начать смену?',[],
            ()=>staffUpdate('staff/shift/'+(person.shift_id?'end':'start'),{staffId:person.id}));
        })] : []),
      ]);
    });
    list('staff-shifts',history,'Смен пока нет.',shift=>row(shift.name,
      `${time(shift.started_at)} → ${shift.ended_at ? time(shift.ended_at) : 'идёт'}`));
  } catch (error) { errorText('alert',error.message); }
}

window.addEventListener('hashchange',()=>{ if (location.hash==='#staff') refreshStaff(); });
if (location.hash==='#staff') refreshStaff();

function renderCalls({automatic,requests}) {
  $('calls-auto').checked = automatic;
  list('calls-list',requests,'Заявок пока нет.',request=>row(request.name,
    `${time(request.created_at)} · ${request.reason==='staffing'?'нехватка персонала':'заявка менеджера'} · ${request.reply==='yes'?`согласился · через ${request.eta_minutes ?? 0} мин.`:request.reply==='no'?'отказался':
      request.status==='cancelled'?'отменена':request.call_state==='ended'?'без ответа':
      request.call_state==='connected'?'ждём ответа':request.call_state==='ringing'?'вызов идёт':'в очереди'}`,
    request.status==='queued' && request.call_state!=='ended' ? [button('Отменить',()=>loadCalls('calls/cancel',{id:request.id}))] : []));
}

async function loadCalls(path='calls',data) {
  try { renderCalls(await api(path,data)); }
  catch (error) { errorText('alert',error.message); }
}

$('calls-auto').onchange = event=>loadCalls('calls/settings',{automatic:event.target.checked});
window.addEventListener('hashchange',()=>{ if (location.hash==='#calls') loadCalls(); });
if (location.hash==='#calls') loadCalls();

const calibrationForm = $('calibration-form');
let fusedTables = [];
const fusionRoom = $('fusion-room');
const fusionCanvas = $('fusion-canvas');
const calibrationCanvas = $('calibration-canvas');

function drawFusionMap() {
  const context = fusionCanvas.getContext('2d');
  const size = fusionCanvas.width;
  context.clearRect(0,0,size,size);
  context.strokeStyle = '#293646';
  context.beginPath();
  for (let point=0;point<size;point+=40) {
    context.moveTo(point,0);
    context.lineTo(point,size);
    context.moveTo(0,point);
    context.lineTo(size,point);
  }
  context.stroke();
  context.font = 'bold 15px system-ui';
  context.textAlign = 'center';
  for (const [index,table] of fusedTables.filter(item=>item.room===fusionRoom.value).entries()) {
    const x = table.x*(size-32)+16;
    const y = table.y*(size-32)+16;
    context.beginPath();
    context.arc(x,y,table.seenBy.length>1 ? 14 : 11,0,Math.PI*2);
    context.fillStyle = table.seenBy.length>1 ? '#276452' : '#253c53';
    context.fill();
    context.strokeStyle = table.live ? '#78e0b3' : '#8796a8';
    context.stroke();
    context.fillStyle = '#eff4f7';
    context.fillText(table.number ?? String(index+1),x,y+5,24);
  }
}
fusionRoom.onchange = drawFusionMap;

calibrationForm.elements.camera.onchange = ()=>{ calibrationCanvas.hidden = true; };
$('calibration-image').onclick = async ()=>{
  try {
    const query = new URLSearchParams({camera:calibrationForm.elements.camera.value});
    const snapshot = await api('camera/live?'+query);
    if (!snapshot.rgba) throw new Error('Дождитесь кадра с выбранной камеры.');
    const pixels = Uint8ClampedArray.from(atob(snapshot.rgba),char=>char.charCodeAt(0));
    calibrationCanvas.getContext('2d').putImageData(new ImageData(pixels,modelSize,modelSize),0,0);
    calibrationCanvas.hidden = false;
    $('calibration-status').textContent = '';
  } catch (error) { $('calibration-status').textContent = error.message; }
};
calibrationCanvas.onclick = event=>{
  const rect = calibrationCanvas.getBoundingClientRect();
  const x = Math.min(1,Math.max(0,(event.clientX-rect.left)/rect.width));
  const y = Math.min(1,Math.max(0,(event.clientY-rect.top)/rect.height));
  const field = calibrationForm.elements.points;
  const lines = field.value.trim().split(/\n/).filter(Boolean);
  if (lines.length>=4 || (lines.length && lines.at(-1).trim().split(/\s+/).length!==4)) {
    $('calibration-status').textContent = 'Допишите координаты карты или исправьте уже введённые точки.';
    return;
  }
  lines.push(`${x.toFixed(4)} ${y.toFixed(4)} `);
  field.value = lines.join('\n');
  field.focus();
  field.setSelectionRange(field.value.length,field.value.length);
};
async function refreshFusion() {
  try {
    const {tables,unmapped,ambiguous,cameras,assignments} = await api('fusion');
    updateCameras(calibrationForm.elements.camera,cameras);
    fusedTables = tables;
    const rooms = [...new Set(tables.map(table=>table.room))];
    updateCameras(fusionRoom,rooms.map(room=>({id:room,name:room})));
    if (!rooms.length) fusionRoom.firstElementChild.textContent = 'Нет откалиброванных зон';
    drawFusionMap();
    $('fusion-summary').textContent = `Сопоставлено столиков: ${tables.length} · неопределённых наблюдений: ${ambiguous}`+
      (unmapped.length ? ` · нужна калибровка: ${unmapped.join(', ')}` : '');
    list('fusion-assignments',assignments,'Для распределения запустите и откалибруйте камеры.',item=>row(
      item.name,`Назначено столиков: ${item.tables.length}`,
    ));
    list('fusion-list',tables,'Чтобы объединять ракурсы, откалибруйте камеры на одной карте зала.',table=>row(
      `${table.room} · ${table.number ? 'столик '+table.number : 'наблюдение'}`,
      table.camera ? `Ответственная камера: ${table.camera}${table.backups.length?' · резерв: '+table.backups.join(', '):''}` :
        'Нет свежего наблюдения. Зона сохранена.',
    ));
  } catch (error) { errorText('alert',error.message); }
}

calibrationForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const form = new FormData(calibrationForm);
  const points = form.get('points').trim().split(/\n/).map(line=>line.trim().split(/\s+/).map(Number));
  try {
    await api('fusion/calibrate',{cameraId:form.get('camera'),room:form.get('room'),points});
    $('calibration-status').textContent = 'Калибровка сохранена.';
    await refreshFusion();
  } catch (error) { $('calibration-status').textContent = error.message; }
});

async function pollFusion() {
  if (!$('fusion').hidden && !document.hidden) await refreshFusion();
  setTimeout(pollFusion,1800);
}
pollFusion();

async function pollCalls() {
  if (!$('calls').hidden && !document.hidden && document.activeElement!==$('calls-auto')) await loadCalls();
  setTimeout(pollCalls,3000);
}
pollCalls();

const wallGrid=$('camera-wall-grid');
const wallTiles=new Map();
const wallPageSize=4;
let wallPage=0;
let wallPlan;

function createWallTile(cameraId) {
  const card=el('article',undefined,'camera-wall-tile');
  const header=el('div',undefined,'camera-wall-title');
  const name=el('strong');
  const state=el('span');
  header.append(name,state);
  const body=el('div',undefined,'camera-wall-image');
  const placeholder=el('span','Ожидание изображения');
  const image=el('img');
  image.alt='';
  image.hidden=true;
  const overlay=el('canvas');
  overlay.width=overlay.height=modelSize;
  overlay.hidden=true;
  image.addEventListener('load',()=>{
    if (!image.hasAttribute('src')) return;
    if (image.naturalWidth && image.naturalHeight &&
        (overlay.width!==image.naturalWidth || overlay.height!==image.naturalHeight)) {
      overlay.width=image.naturalWidth;
      overlay.height=image.naturalHeight;
      body.style.aspectRatio=`${overlay.width}/${overlay.height}`;
    }
    image.hidden=false;
    overlay.hidden=false;
    placeholder.hidden=true;
  });
  image.addEventListener('error',()=>{
    image.hidden=true;
    overlay.hidden=true;
    placeholder.hidden=false;
  });
  body.append(placeholder,image,overlay);
  card.append(header,body);
  const tile={id:cameraId,card,name,state,image,overlay,placeholder,expires:0};
  overlay.addEventListener('click',event=>markChair(tile,event));
  wallTiles.set(cameraId,tile);
  return tile;
}

function removeWallTile(id) {
  const tile=wallTiles.get(id);
  tile?.image.removeAttribute('src');
  tile?.card.remove();
  wallTiles.delete(id);
}

async function markChair(tile,event) {
  if (!$('camera-wall-chairs').checked || tile.image.hidden || tile.savingMarker) return;
  const bounds=tile.overlay.getBoundingClientRect();
  const x=(event.clientX-bounds.left)/bounds.width*tile.overlay.width/modelSize;
  const y=(event.clientY-bounds.top)/bounds.height*tile.overlay.height/modelSize;
  if (x<0 || x>1 || y<0 || y>1) return;
  const points=wallPlan?.markers?.[tile.id] ?? [];
  const match=points.map(point=>({point,distance:Math.hypot(point.x-x,point.y-y)}))
    .filter(item=>item.distance<=.025).sort((a,b)=>a.distance-b.distance)[0];
  tile.savingMarker=true;
  try {
    const markers=await api('camera/chairs?camera='+encodeURIComponent(tile.id),match ? {removeId:match.point.id} : {x,y});
    if (wallPlan?.markers) wallPlan.markers[tile.id]=markers;
    drawCameraWall();
  } catch(error) { errorText('alert',error.message); }
  finally { tile.savingMarker=false; }
}

function drawWallLabels(tile,tasks,markers) {
  const context=tile.overlay.getContext('2d');
  context.clearRect(0,0,tile.overlay.width,tile.overlay.height);
  context.strokeStyle='#76e5b7';
  context.font='bold 17px system-ui';
  context.lineWidth=2;
  for (const task of tasks) {
    if (!task.region) continue;
    const {left,top,right,bottom}=task.region;
    const text=`Столик ${task.number ?? task.key.replace('observation-','#')}`;
    const width=context.measureText(text).width+15;
    const x=Math.max(0,Math.min(tile.overlay.width-width,Math.max(0,left*modelSize)));
    const y=Math.max(0,top*modelSize-26);
    if ($('camera-wall-boxes').checked) {
      context.strokeRect(left*modelSize,top*modelSize,(right-left)*modelSize,(bottom-top)*modelSize);
    }
    context.fillStyle='#102a23';
    context.fillRect(x,y,width,24);
    context.fillStyle='#8cf2c5';
    context.fillText(text,x+7,y+17);
  }
  for (const marker of markers) {
    context.beginPath();
    context.arc(marker.x*modelSize,marker.y*modelSize,7,0,Math.PI*2);
    context.fillStyle=marker.personNearby?'#76e5b7':'#fbc96e';
    context.fill();
    context.strokeStyle='#17202a';
    context.stroke();
  }
}

function drawCameraWall() {
  const feeds=wallPlan?.cameras ?? [];
  const lastPage=Math.max(0,Math.ceil(feeds.length/wallPageSize)-1);
  wallPage=Math.min(lastPage,wallPage);
  const shown=feeds.slice(wallPage*wallPageSize,(wallPage+1)*wallPageSize);
  $('camera-wall').hidden=feeds.length===0;
  $('camera-wall-prev').hidden=wallPage===0;
  $('camera-wall-next').hidden=wallPage>=lastPage;
  const responsible=wallPlan?.tables.filter(table=>table.ownerId).length ?? 0;
  $('camera-wall-summary').textContent=wallPlan?.collecting ?
    `Собираем наблюдения. Ожидаем: ${wallPlan.waiting.join(', ')}` :
    `${responsible} столиков распределено · показано камер: ${shown.length} из ${feeds.length}`;
  const marking=$('camera-wall-chairs').checked;
  $('camera-chair-help').hidden=!marking;
  wallGrid.classList.toggle('editing-chairs',marking);
  const visible=new Set(shown.map(feed=>feed.id));
  for (const id of wallTiles.keys()) if (!visible.has(id)) removeWallTile(id);
  for (const camera of shown) {
    const tile=wallTiles.get(camera.id) ?? createWallTile(camera.id);
    if (!tile.card.isConnected) wallGrid.append(tile.card);
    const tasks=wallPlan.assignments.find(item=>item.cameraId===camera.id)?.tables ?? [];
    tile.name.textContent=camera.name;
    const available=camera.status==='live' || camera.status==='analysis-error';
    const readable={live:`Найдено: ${wallPlan.assignments.find(item=>item.cameraId===camera.id)?.observed ?? 0} · назн.: ${tasks.length}`,'analysis-error':'Ошибка анализа',connecting:'Подключение',
      reconnecting:'Камера недоступна',stopped:'Остановлена'};
    tile.state.textContent=readable[camera.status] ?? 'Ожидание';
    tile.placeholder.textContent=available?'Ожидание изображения':readable[camera.status] ?? 'Ожидание';
    if (!available) {
      tile.image.removeAttribute('src');
      tile.image.hidden=tile.overlay.hidden=true;
      tile.placeholder.hidden=false;
      tile.expires=0;
    } else if (Date.now()>=tile.expires) {
      tile.image.src='/api/camera/preview?'+new URLSearchParams({camera:camera.id,t:String(Date.now())});
      tile.expires=Date.now()+28000;
    }
    drawWallLabels(tile,tasks,wallPlan.markers?.[camera.id] ?? []);
  }
}

$('camera-wall-prev').onclick=()=>{ wallPage--; drawCameraWall(); };
$('camera-wall-next').onclick=()=>{ wallPage++; drawCameraWall(); };
$('camera-wall-boxes').onchange=drawCameraWall;
$('camera-wall-chairs').onchange=drawCameraWall;

function clearCameraWall() {
  for (const id of wallTiles.keys()) removeWallTile(id);
}
window.addEventListener('hashchange',()=>{ if (location.hash!=='#camera') clearCameraWall(); });
document.addEventListener('visibilitychange',()=>{ if (document.hidden) clearCameraWall(); });
async function pollCameraWall() {
  if (!$('camera').hidden && !document.hidden) {
    try {
      wallPlan=await api('fusion');
      if (!$('camera').hidden && !document.hidden) drawCameraWall();
    } catch {
      $('camera-wall-summary').textContent='Связь с RESTO потеряна.';
      clearCameraWall();
    }
  }
  setTimeout(pollCameraWall,1000);
}
pollCameraWall();

const pairDialog=$('pair-dialog');
const pairForm=$('pair-form');
let pairBusy=false;
let qrUrl;
function clearPairImage() {
  if (qrUrl) URL.revokeObjectURL(qrUrl);
  qrUrl=undefined;
  $('pair-qr').removeAttribute('src');
  $('pair-qr').hidden=true;
}

function pairOptions(select,items) {
  select.replaceChildren(...items.map(([value,label])=>{
    const option=el('option',label);
    option.value=value;
    return option;
  }));
}

async function loadPairOptions() {
  const {addresses,staff}=await api('mobile/pair');
  pairOptions(pairForm.elements.address,addresses.map(address=>[address,address]));
  pairOptions(pairForm.elements.staff,staff.map(person=>[person.id,person.name]));
  $('pair-test-staff').hidden=staff.length!==0;
  $('pair-submit').disabled=!staff.length || !addresses.length;
  $('pair-status').textContent=!addresses.length?'Компьютер не получил локальный IP. Подключите его к Wi‑Fi.':
    !staff.length?'Вы можете создать тестового сотрудника для проверки.':'';
}

$('pair-android').onclick=async()=>{
  clearPairImage();
  $('pair-code').value='';
  $('pair-code-label').hidden=$('pair-copy').hidden=true;
  $('pair-submit').disabled=true;
  $('pair-status').textContent='Проверяю локальное подключение…';
  pairDialog.showModal();
  try { await loadPairOptions(); }
  catch(error) { $('pair-status').textContent=error.message; }
};
$('pair-close').onclick=()=>pairDialog.close();
pairDialog.addEventListener('close',()=>{ clearPairImage(); $('pair-code').value=''; });
$('pair-test-staff').onclick=async()=>{
  const add=$('pair-test-staff');
  if (pairBusy) return;
  pairBusy=true;
  add.disabled=true;
  try {
    await api('staff',{name:'Тестовый официант',role:'waiter',phone:'',available:false});
    await loadPairOptions();
  } catch(error) { $('pair-status').textContent=error.message; }
  finally { pairBusy=false; add.disabled=false; }
};
pairForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if (pairBusy) return;
  pairBusy=true;
  $('pair-submit').disabled=true;
  $('pair-status').textContent='Запускаю защищённое подключение…';
  try {
    const {code,qr}=await api('mobile/pair',{address:pairForm.elements.address.value,staffId:Number(pairForm.elements.staff.value),qr:true});
    if (!pairDialog.open) return;
    clearPairImage();
    qrUrl=URL.createObjectURL(new Blob([Uint8Array.from(atob(qr),c=>c.charCodeAt(0))],{type:'image/png'}));
    $('pair-qr').src=qrUrl;
    $('pair-qr').hidden=false;
    $('pair-code').value=code;
    $('pair-copy').hidden=false;
    $('pair-status').textContent='На телефоне нажмите «Сканировать QR». Код для одного телефона, действует 5 минут.';
  } catch(error) { $('pair-status').textContent=error.message; }
  finally { pairBusy=false; $('pair-submit').disabled=false; }
});
$('pair-copy').onclick=async()=>{
  try {
    await navigator.clipboard.writeText($('pair-code').value);
    $('pair-status').textContent='Код скопирован.';
  } catch {
    $('pair-code-label').hidden=false;
    $('pair-code').select();
    $('pair-status').textContent='Скопируйте выделенный код.';
  }
};

$('demo-play').onclick=()=>{
  showMedia('/demo-play.mp4','Тестовое видео ресторана · 2:57',false);
  $('player').play().catch(()=>{});
};

async function demoCameras(action,options) {
  for (const id of ['demo-cameras','demo-failover','demo-stop']) $(id).disabled=true;
  try {
    wallPlan=await api(action,options);
    drawCameraWall();
    const running=!action.endsWith('/stop');
    $('demo-stop').hidden=!running;
    $('demo-failover').hidden=!running || action.endsWith('pause-left');
    $('demo-video-status').textContent=running ?
      'Два перекрывающихся участка одного ролика. Метки на кадрах показывают, какой поток отвечает за столик.' : '';
  } catch(error) { $('demo-video-status').textContent=error.message; }
  finally { for (const id of ['demo-cameras','demo-failover','demo-stop']) $(id).disabled=false; }
}

$('demo-cameras').onclick=()=>demoCameras('demo-cameras',{});
$('demo-failover').onclick=()=>demoCameras('demo-cameras/pause-left',{});
$('demo-stop').onclick=()=>demoCameras('demo-cameras/stop',{});
