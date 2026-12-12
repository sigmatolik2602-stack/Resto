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
  $('fields').replaceChildren(...fields.map(({name,label,value,type,min,max,step,optional})=>{
    const wrapper = el('label',label);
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
  const actions = [button('Изменить',()=>editTable(table))];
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
  return row(`Столик ${table.number}`,`${table.hall} · мест: ${table.capacity} · ${status}`,actions);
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
    return row(`${payment.hall} · столик ${payment.number}`,`${time(payment.confirmed_at)} · ${detail}`,
      payment.corrected_at ? [] : [button('Исправить',()=>{
        openEditor('Отменить подтверждение', [{name:'reason',label:'Причина исправления'}],
          data=>api('payments/correct',{paymentId:payment.id,reason:data.reason}));
      })]);
  });
}

function showMedia(blob, title, downloadable) {
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  mediaUrl = URL.createObjectURL(blob);
  $('player').src = mediaUrl;
  $('player').hidden = false;
  $('video-empty').hidden = true;
  $('media-title').textContent = title;
  $('media-state').textContent = 'Загрузка';
  $('save-clip').hidden = !downloadable;
  $('save-clip').href = mediaUrl;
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
    drawing.strokeRect(x,y,right-x,bottom-y);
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
    const response = await fetch('/api/vision/frame',{
      method:'POST',headers:{'Content-Type':'application/octet-stream'},
      body:context.getImageData(0,0,size,size).data,
    });
    const {detections,inferenceMs,error} = await response.json();
    if (!response.ok) throw new Error(error);
    if (generation !== frameGeneration) {
      $('capture-status').textContent = 'Кадр изменился. Запустите анализ снова.';
      return;
    }
    currentAnalysis = {detections,width,height};
    layers.hidden = false;
    drawAnalysis();
    $('capture-status').textContent = `${modelName} · объектов: ${detections.length} · инференс: ${inferenceMs} мс.`;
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
