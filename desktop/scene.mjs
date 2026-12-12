import { randomUUID } from 'node:crypto';
import { modelSize } from './public/model.js';

export function overlap(a,b) {
  const intersection = Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left)) *
    Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
  const area = r=>(r.right-r.left)*(r.bottom-r.top);
  return intersection===0 ? 0 : intersection/(area(a)+area(b)-intersection);
}

const edges = ['left','top','right','bottom'];
const center = (box,first,second)=>(box[first]+box[second])/2;

function normalized(detection) {
  const box = Object.fromEntries(edges.map(edge=>[edge,Math.min(1,Math.max(0,detection[edge]/modelSize))]));
  return edges.every(edge=>Number.isFinite(box[edge])) && box.right>box.left && box.bottom>box.top ? box : null;
}

export function createFurnitureScene() {
  let tracks = [];
  let frame = 0;
  return {
    reset() { tracks = []; frame = 0; },
    observe(detections) {
      frame++;
      const tables = detections.filter(item=>item.category==='Стол' && item.score>=0.35)
        .sort((a,b)=>b.score-a.score).map(normalized).filter(Boolean);
      const seats = detections.filter(item=>item.category==='Стул' && item.score>=0.4)
        .map(normalized).filter(Boolean);
      const claimed = new Set();
      for (const table of tables) {
        const match = tracks.filter(track=>!claimed.has(track) && overlap(track,table)>=0.45)
          .sort((a,b)=>overlap(b,table)-overlap(a,table))[0];
        if (match) {
          for (const edge of edges) match[edge] = match[edge]*0.65 + table[edge]*0.35;
          match.hits = match.last===frame-1 ? match.hits+1 : 1;
          match.last = frame;
          claimed.add(match);
        } else {
          const track = {...table,id:randomUUID(),hits:1,last:frame};
          tracks.push(track);
          claimed.add(track);
        }
      }
      tracks = tracks.filter(track=>frame-track.last<=3);
      const current = [...claimed];
      const counts = new Map();
      for (const seat of seats) {
        const x = center(seat,'left','right');
        const y = center(seat,'top','bottom');
        const nearest = current.map(track=>{
          const distance = Math.hypot(
            (x-center(track,'left','right'))/Math.max(0.04,track.right-track.left),
            (y-center(track,'top','bottom'))/Math.max(0.04,track.bottom-track.top),
          );
          return {track,distance};
        }).sort((a,b)=>a.distance-b.distance)[0];
        if (nearest?.distance<=1.25) counts.set(nearest.track,(counts.get(nearest.track) ?? 0)+1);
      }
      return current.filter(track=>track.hits>=3).map(track=>({
        id:track.id, ...Object.fromEntries(edges.map(edge=>[edge,track[edge]])),
        estimatedSeats:counts.get(track) ?? 0,
      })).sort((a,b)=>a.top-b.top || a.left-b.left);
    },
  };
}
