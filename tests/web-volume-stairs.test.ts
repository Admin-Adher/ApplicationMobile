import { describe, expect, it } from 'vitest';
import { traceStairs } from '../vercel-app/app/web/plan-reserve-workspace/volume-stairs';
import type { Point } from '../lib/copilot/plan-intelligence';
import type { WallTrace } from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';

function drawing() {
  const width=500,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const slab=[point(20,20),point(480,20),point(480,350),point(20,350)];
  const walls:WallTrace[]=[];
  function stroke(x:number,y:number,w:number,h:number) {
    for(let i=y;i<y+h;i++) pixels.fill(0xff000000,i*width+x,i*width+x+w);
  }
  function flight(x:number,pitch=6,landing=0,steps=15) {
    const end=100+pitch*(steps-1);
    stroke(x-2,100,3,end-99+landing);
    stroke(x+25,100,3,end-99+landing);
    walls.push({a:point(x-1,100),b:point(x-1,end+landing)});
    for(let y=100;y<=end;y+=pitch) stroke(x,y,26,1);
  }
  const raster={width,height,pixels};
  const get=()=>traceStairs(raster,walls,[slab]);
  return {raster,walls,slab,stroke,flight,get};
}

describe('Printed stair flights',()=>{
  it('requires evidence of a landing or corroboration by another flight on this sheet',()=>{
    const {get,flight}=drawing();
    flight(100);
    expect(get()).toEqual([]);
    flight(240);
    const result=get();
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual([{x:20,y:25},{x:25,y:25},{x:25,y:46},{x:20,y:46}]);
  });
  it('retains a bounded landing and transforms the full flight when the sheet rotates',()=>{
    const {get,flight,raster,slab,walls}=drawing();
    flight(100,6,25);
    const result=get();
    expect(result).toHaveLength(1);
    const {width:w,height:h}=raster,pixels=new Uint32Array(w*h);
    for(let x=0;x<w;x++) for(let y=0;y<h;y++) pixels[x*h+y]=raster.pixels[y*w+x];
    const flip=(p:Point)=>({x:p.y,y:p.x});
    const rotated=traceStairs({width:h,height:w,pixels},walls.map(l=>({a:flip(l.a),b:flip(l.b)})),[slab.map(flip)]);
    expect(rotated).toEqual(result.map(r=>r.map(flip)));
  });
  it('does not interpret dense hatching, a square mesh or a handful of partitions as stairs',()=>{
    const {get,flight,stroke}=drawing();
    flight(60,3,20,20);
    flight(130,6,20,5);
    flight(230,6,20,15);
    for(let i=236;i<255;i+=6) stroke(i,100,1,86);
    expect(get()).toEqual([]);
  });
  it('rejects unsupported, detached, invalid or anonymous linework',()=>{
    const {raster,walls,slab,flight}=drawing();
    flight(100,6,25);
    expect(traceStairs(raster,[],[slab])).toEqual([]);
    expect(traceStairs(raster,walls,[])).toEqual([]);
    expect(traceStairs(raster,walls,[slab.map(p=>({x:p.x/10,y:p.y}))])).toEqual([]);
    expect(traceStairs({...raster,width:450},walls,[slab])).toEqual([]);
  });
});
