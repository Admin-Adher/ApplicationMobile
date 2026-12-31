import {describe,expect,it} from 'vitest';
import {traceShadedRoofs} from '../vercel-app/app/web/plan-reserve-workspace/volume-shaded-roofs';
import {inside} from '../lib/copilot/plan-extract-raster';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';

function drawing(turned=false,n=3,solid=false){
  const width=1000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const position=(x:number,y:number)=>turned?(999-x)*width+y:y*width+x;
  const point=(x:number,y:number)=>turned?{x:y/10,y:(1000-x)/10}:{x:x/10,y:y/10};
  const paint=(x:number,y:number,w:number,h:number)=>{
    for(let i=x;i<x+w;i++)for(let j=y;j<y+h;j++)pixels[position(i,j)]=0xffdddddd;
  };
  paint(606,120,160,140);
  paint(220,200,20,180);
  paint(220,380,225,20);
  for(const [x,y] of [[230,260],[265,390],[370,390],[230,330]].slice(0,n)){
    for(let i=-5;i<=5;i++)for(let j=-5;j<=5;j++){
      const d=Math.hypot(i,j);
      if(d<4.2)pixels[position(x+i,y+j)]=d<1.6&&!solid?0xffffffff:0xff171717;
    }
  }
  const lines:PlanAnalysis['lines']=[];
  for(const [x,y] of [[632,150],[662,197],[714,185],[674,220]]){
    const p=point(x,y);lines.push([p.x,p.y,'2.5%']);
  }
  const slab=[[[240,90],[600,90],[600,380],[300,380],[300,400],[220,400],[220,380],[240,380]].map(([x,y])=>point(x,y))];
  return {raster:{width,height,pixels},lines,slab,point};
}

describe('Grey strips with three drains on the same roof sheet',()=>{
  for(const turned of [false,true])it('keeps only the exposed arms, rotated '+turned,()=>{
    const {raster,lines,slab,point}=drawing(turned);
    const before=structuredClone(slab);
    const rings=traceShadedRoofs(raster,lines,slab);
    expect(slab).toEqual(before);
    expect(rings).toHaveLength(3);
    const covered=(x:number,y:number)=>rings.some(q=>inside(point(x,y),q));
    expect(covered(230,260)).toBe(true);
    expect(covered(370,390)).toBe(true);
    expect(covered(265,390)).toBe(false);
    expect(covered(465,390)).toBe(false);
    expect(covered(245,270)).toBe(false);
  });

  it('rejects isolated drains, extra rings and filled circles',()=>{
    for(const n of [0,1,2,3,4]){
      const {raster,lines,slab}=drawing(false,n,n===3);
      expect(traceShadedRoofs(raster,lines,slab)).toHaveLength(1);
    }
  });

  it('requires an independently confirmed sloping surface',()=>{
    const {raster,lines,slab}=drawing();
    expect(traceShadedRoofs(raster,lines.map(([x,y,t])=>[x,y+39,t]),slab)).toHaveLength(0);
  });
});
