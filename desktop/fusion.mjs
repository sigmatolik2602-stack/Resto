export function cameraTransform(points) {
  if (!Array.isArray(points) || points.length!==4 || points.some(row=>
    !Array.isArray(row) || row.length!==4 || row.some(value=>!Number.isFinite(value) || value<0 || value>1))) {
    throw new Error('Укажите четыре пары точек в координатах от 0 до 1.');
  }
  const system=[];
  for (const [x,y,u,v] of points) {
    system.push([x,y,1,0,0,0,-u*x,-u*y,u],[0,0,0,x,y,1,-v*x,-v*y,v]);
  }
  for (let col=0;col<8;col++) {
    let pivot=col;
    for (let row=col+1;row<8;row++) {
      if (Math.abs(system[row][col])>Math.abs(system[pivot][col])) pivot=row;
    }
    if (Math.abs(system[pivot][col])<1e-7) throw new Error('Точки вырождены. Выберите четыре разнесённые точки.');
    [system[col],system[pivot]]=[system[pivot],system[col]];
    const factor=system[col][col];
    system[col]=system[col].map(value=>value/factor);
    for (let row=0;row<8;row++) {
      if (row===col) continue;
      const multiplier=system[row][col];
      system[row]=system[row].map((value,index)=>value-multiplier*system[col][index]);
    }
  }
  const matrix=system.map(row=>row[8]);
  // A horizon through the input plane makes small errors explode in the map.
  const divisors=[[0,0],[1,0],[0,1],[1,1]].map(([x,y])=>matrix[6]*x+matrix[7]*y+1);
  if (divisors.some(value=>value<0.01)) throw new Error('Калибровка пересекает линию горизонта.');
  return matrix;
}

function project(x,y,matrix) {
  const d=matrix[6]*x+matrix[7]*y+1;
  return {x:(matrix[0]*x+matrix[1]*y+matrix[2])/d,y:(matrix[3]*x+matrix[4]*y+matrix[5])/d};
}

function projectedRegion(box,matrix) {
  const corners=[[box.left,box.top],[box.right,box.top],[box.right,box.bottom],[box.left,box.bottom]]
    .map(([x,y])=>project(x,y,matrix));
  return {left:Math.min(...corners.map(point=>point.x)),right:Math.max(...corners.map(point=>point.x)),
    top:Math.min(...corners.map(point=>point.y)),bottom:Math.max(...corners.map(point=>point.y))};
}

function samePosition(a,b,radius) {
  const distance=Math.hypot(a.x-b.x,a.y-b.y);
  if (distance<=radius) return true;
  if (distance>radius*2.8 || !(a.clipped || b.clipped)) return false;
  const first=a.projected,second=b.projected;
  const intersection=Math.max(0,Math.min(first.right,second.right)-Math.max(first.left,second.left)) *
    Math.max(0,Math.min(first.bottom,second.bottom)-Math.max(first.top,second.top));
  const area=box=>(box.right-box.left)*(box.bottom-box.top);
  // A view cut off at the image edge can shift its centre while retaining
  // most of its visible footprint in the larger observation.
  return intersection>=Math.min(area(first),area(second))*.7;
}

export function fuseTables(feeds,radius=0.035) {
  const clusters=[];
  const unmapped=[];
  let ambiguous=0;
  const observations=[];
  for (const feed of feeds) {
    if (!feed.matrix) { if (feed.status!=='stopped') unmapped.push(feed.name); continue; }
    for (const box of [...feed.zones,...feed.proposals]) {
      const position=project((box.left+box.right)/2,(box.top+box.bottom)/2,feed.matrix);
      if (position.x<0 || position.x>1 || position.y<0 || position.y>1) { ambiguous++; continue; }
      observations.push({...position,projected:projectedRegion(box,feed.matrix),
        clipped:box.left<=.02 || box.right>=.98 || box.top<=.02 || box.bottom>=.98,cameraId:feed.id,camera:feed.name,room:feed.room,
        area:(box.right-box.left)*(box.bottom-box.top),tableId:box.table_id ?? null,
        number:box.number ?? null, region:{left:box.left,top:box.top,right:box.right,bottom:box.bottom}, live:feed.status==='live' && box.observed!==false});
    }
  }
  observations.sort((a,b)=>Number(Boolean(b.tableId))-Number(Boolean(a.tableId)) || b.area-a.area);
  for (const observation of observations) {
    const sameRoom=clusters.filter(group=>group.room===observation.room);
    const nearby=sameRoom.filter(group=>!group.anchors.some(item=>item.cameraId===observation.cameraId) &&
      group.anchors.every(item=>samePosition(item,observation,radius)));
    const compatible=nearby.filter(group=>!(group.tableId && observation.tableId && group.tableId!==observation.tableId));
    if (nearby.length>1 || nearby.some(group=>!compatible.includes(group))) {
      ambiguous++;
      // Distinct confirmed records must remain visible.
      if (!observation.tableId) continue;
    }
    const group=nearby.length===1 && compatible.length===1 ? compatible[0] : null;
    if (group) group.anchors.push(observation);
    else clusters.push({room:observation.room,tableId:observation.tableId,number:observation.number,anchors:[observation]});
  }
  const tables=clusters.map(group=>{
    const priority=[...group.anchors].sort((a,b)=>Number(b.live)-Number(a.live) || b.area-a.area)[0];
    return {room:group.room,tableId:group.tableId,number:group.number,
      x:group.anchors.reduce((total,anchor)=>total+anchor.x,0)/group.anchors.length,
      y:group.anchors.reduce((total,anchor)=>total+anchor.y,0)/group.anchors.length,
      camera:priority.camera, seenBy:group.anchors.map(anchor=>anchor.camera), live:priority.live,
      views:group.anchors.map(({cameraId,camera,area,live,region})=>({cameraId,camera,area,live,region}))};
  });
  return {tables,unmapped,ambiguous};
}

// Every transfer path reduces the squared camera loads. Intermediate cameras
// can exchange tables, so a one-way greedy assignment cannot strand capacity.
function balanceOwnership(entries,loads) {
  for (;;) {
    let move;
    const busiest=[...loads.keys()].sort((a,b)=>loads.get(b)-loads.get(a));
    for (const source of busiest) {
      const paths=new Map([[source,[]]]);
      const queue=[source];
      for (const camera of queue) {
        for (const entry of entries.filter(item=>item.owner?.cameraId===camera)) {
          for (const target of entry.live) {
            if (paths.has(target.cameraId)) continue;
            const path=[...paths.get(camera),{entry,target}];
            paths.set(target.cameraId,path);
            queue.push(target.cameraId);
            if (loads.get(source)-loads.get(target.cameraId)>1 &&
                (!move || loads.get(source)-loads.get(target.cameraId)>move.gap)) {
              move={path,source,target:target.cameraId,gap:loads.get(source)-loads.get(target.cameraId)};
            }
          }
        }
      }
    }
    if (!move) return;
    for (const {entry,target} of move.path.reverse()) entry.owner=target;
    loads.set(move.source,loads.get(move.source)-1);
    loads.set(move.target,loads.get(move.target)+1);
  }
}

export function createCameraCoordinator(radius=0.035) {
  let previous=[];
  let sequence=0;
  let topology='';
  let gatheringSince=0;
  return function assign(plan,feeds,at=Date.now()) {
    const active=feeds.filter(feed=>feed.status!=='stopped');
    const signature=active.map(feed=>feed.id).sort().join(',');
    if (signature!==topology) { topology=signature; gatheringSince=at; }
    const waiting=active.filter(feed=>feed.status==='connecting' ||
      (feed.status==='live' && Number.isFinite(feed.samples) && feed.samples<3));
    const collecting=waiting.length>0 && at-gatheringSince<12000;
    const loads=new Map(feeds.map(feed=>[feed.id,0]));
    const used=new Set();
    const entries=plan.tables.map(table=>{
      const nearby=previous.filter(candidate=>!used.has(candidate.key) && candidate.room===table.room &&
        candidate.tableId===table.tableId && (table.tableId!==null ||
          Math.hypot(candidate.x-table.x,candidate.y-table.y)<=radius));
      const prior=nearby.length===1 ? nearby[0] : undefined;
      const key=prior?.key ?? (table.tableId===null ? 'observation-'+(++sequence) : 'table-'+table.tableId);
      used.add(key);
      const live=collecting ? [] : table.views.filter(view=>view.live);
      const owner=live.find(view=>view.cameraId===prior?.ownerId);
      if (owner) loads.set(owner.cameraId,loads.get(owner.cameraId)+1);
      return {table,key,live,owner};
    });
    for (const entry of [...entries].sort((a,b)=>a.live.length-b.live.length)) {
      if (entry.owner || !entry.live.length) continue;
      entry.owner=[...entry.live].sort((a,b)=>loads.get(a.cameraId)-loads.get(b.cameraId) ||
        b.area-a.area || a.cameraId.localeCompare(b.cameraId))[0];
      loads.set(entry.owner.cameraId,loads.get(entry.owner.cameraId)+1);
    }
    balanceOwnership(entries,loads);
    const tables=entries.map(({table,key,live,owner})=>({...table,key,ownerId:owner?.cameraId ?? null,
      camera:owner?.camera ?? null,live:Boolean(owner),region:owner?.region ?? null,
      backups:live.filter(view=>view.cameraId!==owner?.cameraId).map(view=>view.camera)}));
    if (!collecting) previous=tables;
    return {...plan,tables,collecting,waiting:waiting.map(feed=>feed.name),assignments:feeds.map(feed=>({
      cameraId:feed.id,name:feed.name,status:feed.status,observed:feed.observed ?? 0,
      tables:tables.filter(table=>table.ownerId===feed.id).map(({key,number,room,region})=>({key,number,room,region})),
    }))};
  };
}
