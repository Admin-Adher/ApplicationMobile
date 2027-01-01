import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {skewLounge} from '../vercel-app/app/web/plan-reserve-workspace/volume-skew-lounge';

function fixture(sign=1){
  const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(.4),s=Math.sin(.4);
  const point=(x:number,y:number)=>({x:(195.5+x*c-sign*y*s)/4,y:(134.5+x*s+sign*y*c)/3});
  const rect=(x:number,y:number,r:number,t:number)=>[point(x,y),point(r,y),point(r,t),point(x,t)];
  const level:VolumeLevel={width,height,id:'s',label:'',pins:[],rooms:[],
    footprints:[rect(-25,-20,125,110)],sofas:[rect(0,0,75,19.5),[point(0,19.5),point(0,56),point(19,56),point(19,19.5)]],
    consoles:[rect(0,-3,76.2,-13)],armchairs:[23.35,54.7].map(x=>rect(x,79.8,x+16.3,61.3)),
    lowTables:[rect(34,33,70,49)],sittingPieces:[{kind:'seat',ring:rect(-24,0,-12,16)}]};
  function ink(x:number,y:number,color=0xffc7c7c7){
    const t=point(x,y);
    pixels[Math.floor(t.y*3)*width+Math.floor(t.x*4)]=color;
  }
  function draw(x:number,y:number,r:number,t:number){
    for(let i=0;i<500;i++){
      const a=x+(r-x)*i/500,b=y+(t-y)*i/500;
      ink(a,y);ink(a,t);ink(x,b);ink(r,b);
    }
  }
  function disc(x:number,y:number,r:number){
    for(let i=0;i<240;i++)ink(x+r*Math.cos(i*.027),y+r*Math.sin(i*.027),0xff000000);
  }
  const pair=()=>[23.35,54.7].forEach(x=>draw(x,61.3,x+16.3,79.8));
  const read=(l=level)=>skewLounge({pixels,width,height},l);
  return {read,level,draw,pair,disc,rect};
}

describe('register a shortened sectional against a measured back console',()=>{
  it('retains the original furniture, detailed seats and independently outlined lamps and rug',()=>{
    for(const sign of [-1,1]){
      const {read,level,pair,disc,draw}=fixture(sign);
      pair();draw(-5.7,-2.7,105.5,90.5);draw(91.4,25,103.5,64.3);
      disc(9.7,68.55,9.76);disc(9.7,68.55,4);disc(47.62,77.25,4.55);
      const out=read();
      expect(out.sofas).toBe(level.sofas);
      expect(out.armchairs).toBe(level.armchairs);
      expect(out.sittingPieces?.[0]).toBe(level.sittingPieces?.[0]);
      expect(out.sittingPieces?.slice(1).map(t=>t.kind)).toEqual(['seat','seat','standingLamp','round','tableLamp','bench']);
      expect(out.rugs).toHaveLength(1);
      expect(read(out)).toBe(out);
    }
  });
  it('does not infer a seat pair or add a lamp without ink and a unique anchor',()=>{
    const {read,level,pair,disc}=fixture();
    disc(9.7,68.55,4);
    expect(read()).toBe(level);
    pair();
    expect(read().sittingPieces?.map(t=>t.kind)).toEqual(['seat','seat','seat']);
    for(const consoles of [[],[...level.consoles!,...level.consoles!]]){
      const alternate={...level,consoles};
      expect(read(alternate)).toBe(alternate);
    }
  });
  it('requires a separate bench outline on a retained slab with no competing furniture',()=>{
    const {read,pair,level,rect,draw}=fixture();
    pair();draw(91.4,25,103.5,64.3);
    const occupied={...level,benches:[rect(92,27,102,63)]};
    expect(read(occupied).sittingPieces?.some(t=>t.kind==='bench')).toBe(false);
    const detached={...level,footprints:[rect(-24,0,81,76)]};
    expect(read(detached)).toBe(detached);
  });
});
