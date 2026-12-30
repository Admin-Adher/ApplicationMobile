import { describe, expect, it } from 'vitest';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';
import { volumeFootprint } from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import { insideRoom } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing() {
  const width=500,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x/5,y:y/4});
  const room=(id:string,l:number,t:number,r:number,b:number):PlanFeature=>({
    kind:'room',label:'Room '+id,id,...point((l+r)/2,(t+b)/2),
    polygon:[point(l,t),point(r,t),point(r,b),point(l,b)],
  });
  const stroke=(x:number,y:number,w:number,h:number,tone=0xff000000)=>{
    for(let i=y;i<y+h;i++)pixels.fill(tone,i*width+x,i*width+x+w);
  };
  const border=(x:number,y:number,w:number,h:number,d:number,tone=0xff000000)=>{
    stroke(x,y,d,h,tone);stroke(x+w-d,y,d,h,tone);
    stroke(x,y,w,d,tone);stroke(x,y+h-d,w,d,tone);
  };
  const main=room('main',34,60,166,320);
  border(30,56,140,268,4);
  function adjacent(x=170,depth=3){
    border(x,100,72,80,depth,0xffbbbbbb);
    return room('side',x,100,x+72,180);
  }
  function read(rooms:PlanFeature[],features=rooms){
    const rings=volumeFootprint({width,height,pixels},{width,height,features:[main,...features],lines:[]},[main,...rooms]);
    return (x:number,y:number)=>rings.reduce((v,r)=>v!==insideRoom(point(x,y),r),false);
  }
  return {adjacent,read,stroke,border,room};
}

describe('Measured local floor on a mostly legible drawing',()=>{
  it('recovers a touching room with pale partitions without filling its neighbours',()=>{
    const {adjacent,read,stroke}=drawing();
    const wing=adjacent();
    stroke(204,139,4,2);
    expect(read([wing],[])(206,140)).toBe(false);
    const covered=read([wing]);
    expect(covered(100,140)).toBe(true);
    expect(covered(206,140)).toBe(true);
    expect(covered(230,110)).toBe(true);
    expect(covered(206,200)).toBe(false);
  });
  it('leaves blank interiors, a grid, a missing wall and detached outlines alone',()=>{
    for(const mode of ['blank','grid','gap','detached']){
      const {adjacent,read,stroke}=drawing();
      const x=mode==='detached'?260:170;
      const wing=adjacent(x,mode==='grid'?1:3);
      if(mode!=='blank')stroke(x+34,139,4,2);
      if(mode==='gap')stroke(x+69,100,3,80,0xffffffff);
      expect(read([wing])(x+36,140),mode).toBe(false);
    }
  });
  it('recovers the rest of a shared room only inside an independent enclosing wall',()=>{
    for(const enclosed of [false,true]){
      const {room,read,stroke,border}=drawing();
      const rooms=[room('a',170,100,226,180),room('b',170,180,226,260)];
      for(const y of [100,180]){
        border(170,y,56,80,3,0xffbbbbbb);
        stroke(196,y+39,4,2);
      }
      if(enclosed){
        border(168,98,114,164,3);
        // The break is too small to qualify as a passage.
        stroke(279,200,3,3,0xffffffff);
      }
      const covered=read(rooms);
      expect(covered(198,140)).toBe(true);
      expect(covered(198,220)).toBe(true);
      expect(covered(260,200)).toBe(enclosed);
      expect(covered(292,200)).toBe(false);
    }
  });
  it('does not use suggestions, copied rooms, axes or manual edits as printed proof',()=>{
    const {adjacent,read,stroke}=drawing();
    const wing=adjacent();
    stroke(204,139,4,2);
    for(const tweak of [{reference:'remote'},{axis:true},{inferred:true},{learned:true},{candidate:true},{confirmed:true}] as const)
      expect(read([wing],[{...wing,...tweak}])(206,140)).toBe(false);
  });
});
