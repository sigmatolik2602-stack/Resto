import assert from 'node:assert/strict';
import test from 'node:test';
import { cameraTransform, createCameraCoordinator, fuseTables } from './fusion.mjs';

const corners=[[0,0],[1,0],[1,1],[0,1]];
const identity=cameraTransform(corners.map(([x,y])=>[x,y,x,y]));
const shifted=cameraTransform(corners.map(([x,y])=>[x,y,x*.8+.12,y*.8+.1]));
const box=(x,y,span=.02)=>({left:x-span,top:y-span,right:x+span,bottom:y+span});
const feed=(id,matrix,zones,proposals)=>({id,name:id,matrix,zones,proposals,room:'Зал',status:'live'});

test('calibrated cameras fuse overlap and contribute tables missed in other views',()=>{
  const main=feed('A',identity,[{...box(.36,.5),table_id:4,number:'4'}],[box(.6,.66)]);
  const side=feed('B',shifted,[],[box(.3,.5,.08),box(.8,.7,.04)]);
  const plan=fuseTables([main,side,feed('C',null,[],[box(.2,.7)])]);
  assert.equal(plan.tables.length,3);
  assert.deepEqual(plan.unmapped,['C']);
  const shared=plan.tables.find(table=>table.tableId===4);
  assert.deepEqual(shared.seenBy,['A','B']);
  assert.equal(shared.camera,'B');
});

test('uncertain observations do not merge confirmed neighboring tables',()=>{
  const neighbors=feed('A',identity,[
    {...box(.29,.5),table_id:1,number:'1'},
    {...box(.32,.5),table_id:2,number:'2'},
  ],[]);
  const result=fuseTables([neighbors,feed('B',identity,[],[box(.305,.5)])]);
  assert.equal(result.tables.length,2);
  assert.equal(result.ambiguous,1);
  assert.throws(()=>cameraTransform(Array(4).fill([.5,.5,.5,.5])),/вырождены/);
});

test('central assignment retains a stable owner, divides similar views and fails over on lost evidence',()=>{
  const view=(cameraId,live=true)=>({cameraId,camera:cameraId,area:.04,live});
  const feeds=[{id:'A',name:'A',status:'live'},{id:'B',name:'B',status:'live'}];
  const make=(num,a=true,b=true)=>({tableId:num,number:String(num),room:'Зал',x:num/10,y:.5,
    views:[view('A',a),view('B',b)]});
  const assign=createCameraCoordinator();
  let plan=assign({tables:[make(1),make(2)]},feeds);
  assert.deepEqual(plan.tables.map(item=>item.ownerId),['A','B']);
  assert.equal(plan.assignments[0].tables.length,1);
  plan=assign({tables:[make(1,false),make(2)]},feeds);
  assert.deepEqual(plan.tables.map(item=>item.ownerId),['B','A']);
  plan=assign({tables:[make(1),make(2,false,false)]},feeds);
  assert.deepEqual(plan.tables.map(item=>item.ownerId),['B',null]);
  assert.deepEqual(plan.tables[0].backups,['A']);
});

test('a table clipped by the edge of one feed merges with the matching wider view',()=>{
  const a=feed('A',identity,[],[{left:.74,right:.98,top:.63,bottom:.77}]);
  const narrowed=cameraTransform(corners.map(([x,y])=>[x,y,x*.8,y]));
  const b=feed('B',narrowed,[],[{left:.925,right:1,top:.63,bottom:.77}]);
  const result=fuseTables([a,b]);
  assert.equal(result.tables.length,1);
  assert.deepEqual(result.tables[0].seenBy,['A','B']);
});

test('coordination waits for startup and rebalances all shared tasks even with unequal projected sizes',()=>{
  const assign=createCameraCoordinator();
  const tables=Array.from({length:100},(_,index)=>({
    room:'Зал',tableId:index+1,number:String(index+1),x:.1,y:.2,
    views:[{cameraId:'A',camera:'A',area:.1,live:true},{cameraId:'B',camera:'B',area:.02,live:true}],
  }));
  const early=assign({tables},[{id:'A',name:'A',status:'live',samples:5},{id:'B',name:'B',status:'connecting'}],100);
  assert.equal(early.collecting,true);
  assert.ok(early.tables.every(table=>table.ownerId===null));
  const ready=assign({tables},[{id:'A',name:'A',status:'live',samples:5},{id:'B',name:'B',status:'live',samples:3}],3200);
  assert.equal(ready.collecting,false);
  assert.deepEqual(ready.assignments.map(camera=>camera.tables.length),[50,50]);
});

test('a late useful camera can take over from existing assignments',()=>{
  const assign=createCameraCoordinator();
  const tables=Array.from({length:10},(_,i)=>({
    room:'Зал',tableId:i+1,x:.1,y:.2,views:[{cameraId:'A',camera:'A',area:.1,live:true}],
  }));
  const a={id:'A',name:'A',status:'live',samples:5};
  assert.equal(assign({tables},[a],1).assignments[0].tables.length,10);
  const shared=tables.map(table=>({...table,views:[...table.views,{cameraId:'B',camera:'B',area:.02,live:true}]}));
  const plan=assign({tables:shared},[a,{id:'B',name:'B',status:'live',samples:3}],100);
  assert.deepEqual(plan.assignments.map(camera=>camera.tables.length),[5,5]);
});
