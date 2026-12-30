import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wcBacking} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-backing';

function fixture({transpose=false,open=false,missing=false,partial=false,overrun=false}={}){
  const width=transpose?400:2000,height=transpose?2000:400;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(transpose?y:x)*100/width,y:(transpose?x:y)*100/height});
  const line=(a:number,b:number,c:number,d:number)=>({a:point(a,b),b:point(c,d)});
  function ink(x:number,y:number,w:number,h:number){
    for(let i=x;i<x+w;i++)for(let j=y;j<y+h;j++)pixels[transpose?i*width+j:j*width+i]=0xff111111;
  }
  const spine=line(400,140,400,270),bridge=line(382,182,418,182);
  const l=line(352,211,overrun?403:393,211),r=line(407,211,448,211);
  ink(399,140,2,130);
  ink(382,181,36,3);
  ink(352,210,43,3);
  ink(405,210,43,3);
  if(!open)ink(392,212,16,1);
  const pans=[-1,1].map(s=>{
    const pan=(x:number,y:number)=>point(400+x*s,200+y);
    const back=s===1?408:391;
    if(s===-1||!missing)ink(back,182,2,partial&&s===1?13:30);
    return [pan(8,-4),pan(8,4),pan(20,4),pan(20,-4)];
  });
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[[point(200,40),point(600,40),point(600,340),point(200,340)]],
    structuralWalls:[spine,bridge,l,r],doors:[line(368,182,382,182),line(432,182,418,182)],toilets:pans};
  return {sheet:{width,height,pixels},level,point,line,pans,spine,bridge,l,r};
}

describe('Printed faces behind opposing toilets',()=>{
  it('joins both faces to the returns, once, without touching either door or pan',()=>{
    for(const transpose of [true,false]){
      const {sheet,level,pans,point,spine,bridge,l,r}=fixture({transpose});
      const result=wcBacking(sheet,level,()=>true)!;
      expect(result.add).toHaveLength(2);
      const walls=result.updated.structuralWalls;
      expect(walls).toHaveLength(6);
      expect(walls[0]).toBe(spine);
      expect(walls[1]).toBe(bridge);
      expect(walls[2]).toEqual({a:l.a,b:point(400,211)});
      expect(walls[3]).toEqual({a:point(400,211),b:r.b});
      expect(result.updated.doors).toBe(level.doors);
      expect(result.updated.toilets).toBe(pans);
      expect(level.structuralWalls).toEqual([spine,bridge,l,r]);
      expect(wcBacking(sheet,result.updated,()=>true)).toBeUndefined();
    }
  });
  it('meets the other return without doubling it, and respects a blank shaft end',()=>{
    const overlap=fixture({overrun:true});
    const walls=wcBacking(overlap.sheet,overlap.level,()=>true)!.updated.structuralWalls;
    expect(walls[2]).toBe(overlap.l);
    expect(walls[3].a).toEqual(overlap.l.b);
    const {sheet,level}=fixture({open:true});
    const result=wcBacking(sheet,level,()=>true)!;
    expect(result.updated.structuralWalls[2].b).toEqual(result.add[0].b);
    expect(result.updated.structuralWalls[3].a).toEqual(result.add[1].b);
  });
  it('leaves lone, reversed, incomplete and obstructed arrangements unchanged',()=>{
    for(const opt of [{missing:true},{partial:true}]){
      const {sheet,level}=fixture(opt);
      expect(wcBacking(sheet,level,()=>true)).toBeUndefined();
    }
    const {sheet,level,pans,bridge,l,r,line}=fixture();
    for(const patch of [
      {toilets:[pans[1]]},{toilets:[...pans,pans[1]]},{toilets:[pans[0],pans[1].slice().reverse()]},
      {doors:level.doors!.slice(0,1)},{structuralWalls:[bridge,l,r]},
      {passages:[line(405,190,417,190)]},{structuralWalls:[...level.structuralWalls!,line(394,182,394,211)]},
    ])expect(wcBacking(sheet,{...level,...patch},()=>true)).toBeUndefined();
    expect(wcBacking(sheet,level,()=>false)).toBeUndefined();
  });
  it('applies through the safety audit, subject to conservative mode and watch lists',()=>{
    const {sheet,level}=fixture();
    expect(auditVolume(sheet,level).level.structuralWalls).toHaveLength(6);
    for(const options of [{conservative:true},{watch:['wall'] as const},{watch:['sanitary'] as const}])
      expect(auditVolume(sheet,level,options).level.structuralWalls).toHaveLength(4);
  });
});
