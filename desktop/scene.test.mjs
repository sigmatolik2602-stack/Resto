import assert from 'node:assert/strict';
import test from 'node:test';
import { createFurnitureScene } from './scene.mjs';

test('furniture scene requires consecutive sightings and counts each nearby chair once',()=>{
  const scene = createFurnitureScene();
  const table = {category:'Стол',score:0.7,left:100,top:90,right:200,bottom:170};
  const second = {...table,left:205,right:290};
  const chair = {category:'Стул',score:0.7,left:192,top:130,right:220,bottom:180};
  assert.deepEqual(scene.observe([table,second,chair]),[]);
  assert.deepEqual(scene.observe([table,second,chair]),[]);
  const result = scene.observe([{...table,left:104},second,chair]);
  assert.equal(result.length,2);
  assert.equal(result.reduce((sum,box)=>sum+box.estimatedSeats,0),1);
  assert.ok(result.every(box=>box.left>=0 && box.right<=1));
  assert.deepEqual(scene.observe([]),[]);
  assert.deepEqual(scene.observe([table,second,chair]),[]);
  scene.reset();
  assert.deepEqual(scene.observe([table]),[]);
});
