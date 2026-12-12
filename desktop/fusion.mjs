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

function project(box,matrix) {
  const x=(box.left+box.right)/2;
  const y=(box.top+box.bottom)/2;
  const d=matrix[6]*x+matrix[7]*y+1;
  return {x:(matrix[0]*x+matrix[1]*y+matrix[2])/d,y:(matrix[3]*x+matrix[4]*y+matrix[5])/d};
}

export function fuseTables(feeds,radius=0.035) {
  const clusters=[];
  const unmapped=[];
  let ambiguous=0;
  const observations=[];
  for (const feed of feeds) {
    if (!feed.matrix) { if (feed.status!=='stopped') unmapped.push(feed.name); continue; }
    for (const box of [...feed.zones,...feed.proposals]) {
      const position=project(box,feed.matrix);
      if (position.x<0 || position.x>1 || position.y<0 || position.y>1) { ambiguous++; continue; }
      observations.push({...position,cameraId:feed.id,camera:feed.name,room:feed.room,
        area:(box.right-box.left)*(box.bottom-box.top),tableId:box.table_id ?? null,
        number:box.number ?? null, live:feed.status==='live'});
    }
  }
  observations.sort((a,b)=>Number(Boolean(b.tableId))-Number(Boolean(a.tableId)) || b.area-a.area);
  for (const observation of observations) {
    const sameRoom=clusters.filter(group=>group.room===observation.room);
    const nearby=sameRoom.filter(group=>!group.anchors.some(item=>item.cameraId===observation.cameraId) &&
      group.anchors.every(item=>Math.hypot(item.x-observation.x,item.y-observation.y)<=radius));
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
      camera:priority.camera, seenBy:group.anchors.map(anchor=>anchor.camera), live:priority.live};
  });
  return {tables,unmapped,ambiguous};
}
