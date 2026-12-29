import {describe,expect,it} from 'vitest';
import type { PlanFeature, Point } from '../lib/copilot/plan-intelligence';
import { volumeFootprint } from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import { tracePassage } from '../vercel-app/app/web/plan-reserve-workspace/volume-passage';
import { restoreWalkway } from '../vercel-app/app/web/plan-reserve-workspace/volume-walkway';
import { traceGallery } from '../vercel-app/app/web/plan-reserve-workspace/volume-gallery';
import { insideRoom } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function plan(vertical=false,reverse=false) {
  const width=vertical?600:1000,height=vertical?1000:600;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,n:number,m:number,color=0xff000000){
    for(let i=x;i<x+n;i++)for(let j=y;j<y+m;j++){
      const row=reverse?599-j:j;
      pixels[vertical?i*width+row:row*width+i]=color;
    }
  }
  const point=(x:number,y:number)=>{
    const a=x/10,b=(reverse?600-y:y)/6;
    return vertical?{x:b,y:a}:{x:a,y:b};
  };
  const rooms:PlanFeature[]=[];
  function wing(l:number,r:number) {
    paint(l,160,r-l,4);
    paint(l,376,r-l,4);
    paint(l,160,4,220);
    paint(r-4,160,4,220);
    rooms.push({id:String(l),kind:'room',label:'',...point((l+r)/2,270),
      polygon:[point(l+4,164),point(r-4,164),point(r-4,376),point(l+4,376)]});
  }
  wing(80,410);
  wing(474,920);

  // The roofless gallery and the entry form one large open area.
  // Its outer return is finer than the wall of either wing.
  paint(80,100,840,1);
  for(let x=80;x<920;x+=5)paint(x,101,1,3);
  paint(80,104,840,2);
  paint(80,116,840,1);
  for(const x of [82,180,254,369,430,549,708,812,902]){
    paint(x,106,12,10);
    paint(x+1,107,10,8,0xff828282);
  }
  for(const x of [80,918])paint(x,116,2,44);
  paint(410,378,64,2);
  paint(410,386,64,1);
  for(const x of [410,442,473])paint(x,379,1,7);
  paint(442,369,1,10);
  const analyze=()=>volumeFootprint({width,height,pixels},{width,height,features:[],lines:[]},rooms);
  const contains=(rings:Point[][],x:number,y:number)=>rings.filter(r=>insideRoom(point(x,y),r)).length%2===1;
  const source={width,height,pixels};
  const walls=[{a:point(80,160),b:point(410,160)},{a:point(474,160),b:point(920,160)}];
  return {paint,analyze,contains,source,walls,point};
}

describe('Open circulation on the slab',()=>{
  it.each([[false,false],[false,true],[true,false],[true,true]])(
    'retains a gallery and a measured entry step (vertical %s, reversed %s)',(vertical,reverse)=>{
      const {contains,analyze,source,walls}=plan(vertical,reverse);
      const rings=analyze();
      expect(rings).toHaveLength(1);
      expect(contains(rings,127,137)).toBe(true);
      expect(contains(rings,830,137)).toBe(true);
      expect(contains(rings,442,267)).toBe(true);
      expect(contains(rings,442,390)).toBe(false);
      expect(contains(rings,442,90)).toBe(false);
      const gallery=traceGallery(source,walls,rings);
      expect(gallery.posts).toHaveLength(9);
      expect(gallery.rails).toHaveLength(1);
      expect(gallery.walls).toEqual(walls);
      const passage=tracePassage(source,walls,rings,[]);
      expect(passage.thresholds).toHaveLength(1);
      expect(passage.walls).toEqual(walls);
    });
  it('preserves the recess if the entrance is unverified',()=>{
    const {analyze,paint,contains}=plan();
    paint(410,380,64,8,0xffffffff);
    const rings=analyze();
    expect(contains(rings,442,137)).toBe(true);
    expect(contains(rings,442,267)).toBe(false);
  });
  it.each([true,false])('rejects a passage with a cross wall or no central mark (blocked %s)',blocked=>{
      const {paint,analyze,contains,source,walls}=plan();
      if(blocked)paint(410,199,64,3);
      else paint(442,369,1,18,0xffffffff);
      const rings=analyze();
      expect(contains(rings,442,267)).toBe(false);
      expect(tracePassage(source,walls,rings,[]).thresholds).toEqual([]);
    });
  it('requires both gallery returns to reach the confirmed slab',()=>{
    const {analyze,paint,contains}=plan();
    paint(918,116,2,44,0xffffffff);
    const rings=analyze();
    expect(rings).toHaveLength(2);
    expect(contains(rings,442,137)).toBe(false);
  });
  it('does not bridge separate buildings based on a line or an isolated step',()=>{
    const {analyze,paint,contains}=plan();
    paint(80,101,840,59,0xffffffff);
    const rings=analyze();
    expect(rings).toHaveLength(2);
    expect(contains(rings,442,137)).toBe(false);
    expect(contains(rings,442,267)).toBe(false);
  });
});

describe('Gallery verified independently of room bounds',()=>{
  function clipped() {
    const {source,paint,point,walls}=plan();
    const slab=new Uint8Array(source.width*source.height);
    const rings:Point[][]=[];
    function patch(l:number,r:number){
      for(let y=160;y<380;y++)slab.fill(1,y*source.width+l,y*source.width+r);
      rings.push([point(l,160),point(r,160),point(r,380),point(l,380)]);
    }
    // Both end rooms are missing from the measured outlines. Only
    // partial wall contacts remain where door openings broke the fill.
    patch(112,226);
    patch(273,410);
    patch(474,595);
    patch(716,875);
    const recover=()=>restoreWalkway(source,slab,rings);
    return {source,paint,point,walls,slab,recover};
  }

  it('reads the measured gallery ends, even when both room edges stop early',()=>{
    const {recover,slab,source,point,walls}=clipped();
    expect(recover()).toBe(true);
    expect(slab[137000+82]).toBe(1);
    expect(slab[137000+919]).toBe(1);
    expect(slab[137000+923]).toBe(0);
    expect(slab[245000+442]).toBe(1);
    const outline=[[point(80,100),point(920,100),point(920,380),point(80,380)]];
    expect(traceGallery(source,walls,outline).posts).toHaveLength(9);
  });

  it('keeps faint antialiased rails when the hatch, returns and piers agree',()=>{
    const {paint,recover,slab}=clipped();
    paint(80,100,840,1,0xff979797);
    paint(80,116,840,1,0xff999999);
    expect(recover()).toBe(true);
    expect(slab[123000+200]).toBe(1);
  });

  it.each(['step','flank','pier','contact'])('refuses partial support without the %s',missing=>{
    const {paint,recover,slab}=clipped();
    if(missing==='step')paint(410,385,64,3,0xffffffff);
    if(missing==='flank')paint(918,117,2,43,0xffffffff);
    if(missing==='pier')paint(80,106,840,10,0xffffffff);
    if(missing==='contact')for(let y=160;y<190;y++)slab.fill(0,y*1000+700,y*1000+920);
    const before=slab.reduce((n,x)=>n+x,0);
    expect(recover()).toBe(false);
    expect(slab.reduce((n,x)=>n+x,0)).toBe(before);
  });
});
