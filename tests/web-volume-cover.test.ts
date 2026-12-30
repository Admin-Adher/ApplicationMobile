import {describe,expect,it} from 'vitest';
import {traceCover,corroboratedCover} from '../vercel-app/app/web/plan-reserve-workspace/volume-cover';
import {traceVolumeWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const width=600,height=400;
const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
const box=(x:number,y:number,w:number,h:number)=>[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
const portions=[box(130,65,125,124),box(323,188,115,142)];
const stairs=[box(235,205,20,60)];
function outlines(inner=true,open=false){
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  for(const d of inner?[0,5]:[0]){
    for(let i=85+d;i<=515-d;i++){
      pixels[(110+d)*width+i]=0;
      if(!open || i>260)pixels[(290-d)*width+i]=0;
    }
    for(let j=110+d;j<=290-d;j++){
      pixels[j*width+85+d]=0; pixels[j*width+515-d]=0;
    }
  }
  return {pixels,width,height};
}
describe('Registered roof projection',()=>{
  it('uses the double line on the current sheet, not a bounding box around suites',()=>{
    const roof=traceCover(outlines(),portions,stairs)!;
    expect(roof.outer[0]).toEqual(point(85.5,110.5));
    expect(roof.inner[2]).toEqual(point(510.5,285.5));
    expect(traceCover(outlines(false),portions,stairs)).toBeUndefined();
    expect(traceCover(outlines(true,true),portions,stairs)).toBeUndefined();
    expect(traceCover(outlines(),portions,[])).toBeUndefined();
    expect(traceCover(outlines(),portions,[box(4,4,50,45)])).toBeUndefined();
    expect(traceCover(outlines(),[box(130,129,90,120),box(323,120,110,115)],stairs)).toBeUndefined();
  });
  it('drops the cover if a registered stair or the supporting slab disagrees',()=>{
    const cover=traceCover(outlines(),portions,stairs)!;
    const base:VolumeLevel={id:'a',label:'0',width,height,pins:[],rooms:[],stairs,footprints:[box(85,110,430,180)]};
    const top={...base,id:'b',label:'1',footprints:portions,cover};
    expect(corroboratedCover(base,top)).toBe(true);
    expect(corroboratedCover(base,{...top,offset:{x:1.9,y:0}})).toBe(false);
    expect(corroboratedCover(base,{...top,stairs:[box(112,162,20,60)]})).toBe(false);
    expect(corroboratedCover({...base,footprints:portions},top)).toBe(false);
    expect(corroboratedCover(base,{...top,cover:undefined})).toBe(false);
  });
  it('does not replace individual openings or derive an oblique return through a break',()=>{
    const area=[box(40,40,520,320)];
    const draw=(gap:boolean)=>{
      const pixels=new Uint32Array(width*height).fill(0xffffffff);
      const put=(x:number,y:number,v:number,r:number)=>{
        for(let i=-r;i<=r;i++) for(let j=-r;j<=r;j++)
          pixels[(Math.round(y)+j)*width+Math.round(x)+i]=v;
      };
      for(let i=0;i<118;i++){
        put(180+i,85+i,0,2);put(80+i,185+i,0,2);
      }
      for(let j=0;j<=100;j++){
        if(gap && j>41 && j<65)continue;
        put(296-j,201+j,0xff999999,1);
      }
      return traceVolumeWalls({width,height,pixels},area);
    };
    const crossed=(gap:boolean)=>draw(gap).some(({a,b})=>(a.x-b.x)*(a.y-b.y)<0&&Math.abs(a.x-b.x)>12);
    expect(crossed(false)).toBe(true);
    expect(crossed(true)).toBe(false);
  });
});
