import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {sharedBack} from '../vercel-app/app/web/plan-reserve-workspace/volume-shared-back';

function pair(sign=1){
  const width=2000,height=1200,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(400+sign*x)/20,y:(300+y)/12});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(l,b),p(r,b),p(r,t)];
  const beds=[rect(4,11,45,41),rect(0,51,45,81)];
  const nightstands=[rect(4,0,13,10),rect(4,42,13,50),rect(4,80.5,13,91)];
  const items=[beds[0],...nightstands];
  const level:VolumeLevel={id:'a',label:'',width,height,rooms:[],pins:[],beds,nightstands,
    structuralWalls:[{a:p(-2,-30),b:p(-2,140),widthPct:.2}],footprints:[rect(-3,-8,130,120)],
    bedsideLights:nightstands.slice(),fittedBacks:items.map(body=>({body,panel:[p(0,body[0].y*12-300),
      p(0,body[1].y*12-300),body[1],body[0]]}))};
  for(let i=300;i<392;i++)for(let j=398;j<=402;j++)pixels[i*width+j]=0xffaaaaaa;
  return {sheet:{width,height,pixels},level,p};
}

describe('Continuous printed bedside lining',()=>{
  for(const sign of [1,-1])it('fits two beds and three stands without moving the feet or lamps '+sign,()=>{
    const {sheet,level,p}=pair(sign);
    const out=sharedBack(sheet,level);
    expect(out.fittedBacks).toHaveLength(1);
    expect(out.fittedBacks![0].panel[0].y).toBeCloseTo(p(0,0).y);
    expect(out.fittedBacks![0].panel[1].y).toBeCloseTo(p(0,91).y);
    for(const q of [...out.beds!,...out.nightstands!]){
      expect(q[0].x).toBeCloseTo(p(1.075,0).x,5);
      expect(q[1].x).toBeCloseTo(q[0].x,5);
    }
    expect(out.nightstands![2][0].y).toBeCloseTo(out.beds![1][1].y);
    expect(out.beds!.map(q=>q.slice(2))).toEqual(level.beds!.map(q=>q.slice(2)));
    expect(out.bedsideLights).toBe(level.bedsideLights);
    expect(out.structuralWalls).toBe(level.structuralWalls);
    expect(sharedBack(sheet,out)).toBe(out);
    expect(level.fittedBacks).toHaveLength(4);
  });
  for(const colour of [0xffffffff,0xff000000,0xff2222ff])it('rejects blank, solid or revision ink '+colour,()=>{
    const {sheet,level}=pair();sheet.pixels.fill(colour);
    expect(sharedBack(sheet,level)).toBe(level);
  });
  it('respects interruptions, separate wall panels and missing symbols',()=>{
    const {sheet,level,p}=pair();
    const barrier={a:p(0,44),b:p(0,60)};
    for(const v of [{...level,doors:[barrier]},{...level,sliders:[barrier]},
      {...level,structuralWalls:[...level.structuralWalls!,{a:p(-1,46),b:p(23,46)}]},
      {...level,headboardBackings:[level.fittedBacks![0].panel]},
      {...level,bedsideLights:level.bedsideLights!.slice(0,2)}])expect(sharedBack(sheet,v)).toBe(v);
  });
});
