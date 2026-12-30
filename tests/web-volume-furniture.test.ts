import {describe,expect,it} from 'vitest';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';
import { traceBeds } from '../vercel-app/app/web/plan-reserve-workspace/volume-furniture';

const width=768,height=512;
const room:PlanFeature={id:'a',kind:'room',label:'',x:30,y:30,
  polygon:[{x:10,y:12},{x:56,y:12},{x:56,y:82},{x:10,y:82}]};
function sheet(variant:'bed'|'plain'|'cupboard'|'clutter'|'single', rotate=false) {
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function stroke(x:number,y:number,u:number,v:number) {
    const n=Math.max(Math.abs(x-u),Math.abs(y-v));
    for(let i=0;i<=n;i++){
      const a=x+Math.round((u-x)*i/n),b=y+Math.round((v-y)*i/n);
      const col=rotate?376-b:a,row=rotate?a:b;
      pixels[col+row*width]=0xffbbbbbb;
    }
  }
  function box(x:number,y:number,u:number,v:number) {
    stroke(x,y,u,y);stroke(u,y,u,v);stroke(u,v,x,v);stroke(x,v,x,y);
  }
  box(120,108,169,148);
  if(variant!=='plain'){
    box(122,111,132,126);
    if(variant!=='single')box(122,129,132,144);
    if(variant==='cupboard')stroke(135,108,135,148);
    else stroke(133,108,142,148);
    if(variant==='clutter')for(let x=144;x<169;x+=3)stroke(x,108,x,148);
  }
  return {pixels,width,height};
}

describe('Observed mattress symbols',()=>{
  it('uses the paired pillow shapes, actual perimeter and oblique fold, without a room name',()=>{
    const result=traceBeds(sheet('bed'),[room]);
    expect(result).toHaveLength(1);
    const [a,b,c,d]=result[0];
    expect(Math.abs(a.x*width/100-120)).toBeLessThan(2);
    expect(Math.abs(a.y*height/100-148)).toBeLessThan(2);
    expect(Math.abs(c.x*width/100-169)).toBeLessThan(2);
    expect(Math.abs(c.y*height/100-108)).toBeLessThan(2);
    expect(a.y).toBeGreaterThan(b.y);
    expect(d.x).toBeGreaterThan(a.x);
  });
  it('preserves head-to-foot ordering and normalized percentages on a rotated non-square sheet',()=>{
    const [shape]=traceBeds(sheet('bed',true),[room]);
    expect(shape).toHaveLength(4);
    expect(shape[0].y).toBeLessThan(shape[3].y);
    expect(shape[0].x).toBeLessThan(shape[1].x);
  });
  it.each(['plain','cupboard','clutter','single'] as const)('rejects %s even with a bedroom label',variant=>{
    expect(traceBeds(sheet(variant),[{...room,label:'Double room'}])).toEqual([]);
  });
  it('requires a valid raster and an observed full room around the symbol',()=>{
    const raster=sheet('bed');
    expect(traceBeds({...raster,width:width-1},[room])).toEqual([]);
    expect(traceBeds(raster,[])).toEqual([]);
    expect(traceBeds(raster,[{...room,kind:'equipment'}])).toEqual([]);
    expect(traceBeds(raster,[{...room,polygon:room.polygon!.map(p=>({...p,x:p.x*.31}))}])).toEqual([]);
  });
});

describe('Overprinted furniture',()=>{
  function overlay(variant:Parameters<typeof sheet>[0],rotate=false){
    const raster=sheet(variant,rotate);
    const at=(x:number,y:number)=>rotate?x*width+376-y:y*width+x;
    // A black dashed axis cuts through both pillows. The original drawing
    // remains intact and must still supply the perimeter and oblique fold.
    for(let y=93;y<172;y++)if(y%8<5){
      raster.pixels[at(127,y)]=0xff333333;
      raster.pixels[at(128,y)]=0xff222222;
    }
    return raster;
  }
  it.each([false,true])('separates a thin dashed axis from a grey bed, rotated=%s',rotate=>{
    const raster=overlay('bed',rotate),original=raster.pixels.slice();
    expect(traceBeds(raster,[room])).toHaveLength(1);
    expect(raster.pixels.every((p,i)=>p===original[i])).toBe(true);
  });
  it.each(['plain','cupboard','clutter','single'] as const)('does not turn a crossed %s into a bed',variant=>{
    expect(traceBeds(overlay(variant),[room])).toEqual([]);
  });
  it('recovers a one-pixel dropout and a marginal label without duplicating a second bed',()=>{
    const raster=sheet('bed');
    raster.pixels[119*width+132]=0xffffffff;
    for(let x=149;x<166;x++)for(let y=114;y<119;y++)if((x+y)%3!==0)
      raster.pixels[y*width+x]=0xff333333;
    expect(traceBeds(raster,[room])).toHaveLength(1);
  });
  it('requires a verified slab for a symbol outside the available room, respecting holes',()=>{
    const raster=sheet('bed'),outer=room.polygon!;
    const far={...room,polygon:outer.map(p=>({...p,x:p.x*.24}))};
    const hole=outer.map(p=>({x:10+p.x*.25,y:18+p.y*.15}));
    expect(traceBeds(raster,[far])).toEqual([]);
    expect(traceBeds(raster,[far],[outer])).toHaveLength(1);
    expect(traceBeds(raster,[far],[outer,hole])).toEqual([]);
    expect(traceBeds(raster,[far],[outer,[{x:NaN,y:0}]])).toEqual([]);
    expect(traceBeds(raster,[],[outer])).toEqual([]);
  });
});
