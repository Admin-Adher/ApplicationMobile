import { describe,expect,it } from 'vitest';
import { WaterSymbols } from '../lib/copilot/plan-water-symbol';
import type { Fixture } from '../lib/copilot/plan-fixtures';
import type { Point } from '../lib/copilot/plan-intelligence';

const poly=[{x:20,y:20},{x:24,y:20},{x:24,y:24},{x:20,y:24}];
const entry:Fixture={kind:'door',x:20,y:22,size:2.4};
const wc:Fixture={kind:'wc',x:16,y:22,size:1.6};
const width=1000,height=1000;
const pixels=new Uint32Array(width*height).fill(0xffffffff);
for(let y=219;y<222;y++)for(let x=219;x<222;x++)pixels[y*width+x]=0xff333333;
const sheet={width,height,pixels};

function symbol(outer='broken',inside=true,turn=0) {
  const found=new WaterSymbols();
  const arc=(radius:number,n:number,t:number)=>{
    const at=(i:number)=>({x:22+radius*Math.cos(turn+i*t),y:22+radius*Math.sin(turn+i*t)});
    for(let i=0;i<n;i++){
      const a=at(i),b=at(i+1);
      found.stroke(a,b,Math.hypot(a.x-b.x,a.y-b.y));
    }
  };
  if(outer!=='absent')arc(.4,outer==='broken'?6:12,Math.PI/6);
  if(inside)arc(.1,6,Math.PI/3);
  return found;
}

describe('Possible wet compartment',()=>{
  it('requires an interrupted rim around a loop and a nearby sanitary fixture',()=>{
    for(const angle of [0,.28,Math.PI/2]){
      const water=symbol('broken',true,angle);
      expect(water.wetCompartment(poly,entry,[entry,wc],1,sheet)).toBe(true);
      expect(water.wetCompartment(poly,entry,[entry],1,sheet)).toBe(false);
      expect(water.wetCompartment(poly,entry,[entry,{...wc,x:5}],1,sheet)).toBe(false);
    }
  });
  it('rejects closed light fittings, isolated rings, missing ink and conflicting equipment',()=>{
    for(const s of [symbol('full'),symbol('absent'),symbol('broken',false)])
      expect(s.wetCompartment(poly,entry,[entry,wc],1,sheet)).toBe(false);
    const water=symbol();
    expect(water.wetCompartment(poly,entry,[entry,wc],1,{...sheet,pixels:new Uint32Array(width*height)})).toBe(false);
    for(const kind of ['bed','basin','bath','wc'] as const)
      expect(water.wetCompartment(poly,entry,[entry,wc,{kind,x:21,y:21,size:1}],1,sheet)).toBe(false);
  });
  it('abstains on an open terrace or an oversized enclosure',()=>{
    const water=symbol();
    const large:Point[]=poly.map(p=>({x:(p.x-22)*3+22,y:(p.y-22)*3+22}));
    expect(water.wetCompartment(large,entry,[entry,wc],1,sheet)).toBe(false);
    expect(water.wetCompartment(poly,wc,[entry,wc],1,sheet)).toBe(false);
  });
});
