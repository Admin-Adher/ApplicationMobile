import {describe,expect,it} from 'vitest';
import type { PlanAnalysis } from '../lib/copilot/plan-intelligence';
import type { VolumeLevel } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import { auditVolume } from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import { markedArrivals } from '../vercel-app/app/web/plan-reserve-workspace/volume-marked-stairs';

function drawing(omit='',swap=false,label='B',steps=14){
  const width=400,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:((swap?y:x)+.5)/4,y:((swap?x:y)+.5)/4});
  const rect=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const lines:PlanAnalysis['lines']=[];
  const walls=[];
  for(const sign of [-1,1]){
    const x=200+sign*80,y=200-sign*60;
    const mark=point(x,y-sign*8);
    lines.push([mark.x,mark.y,label]);
    const length=steps*6;
    const drift=sign<0?0:-.08;
    const pen=(d:number,t:number)=>{
      const u=Math.round(x+d+t*drift),v=Math.round(y+sign*(t-d*drift));
      pixels[swap?u*width+v:v*width+u]=0xff000000;
    };
    for(let i=0;i<=length;i++){
      if(omit!=='rail')pen(-12,i);
      pen(12,i);
      if(omit!=='center')pen(0,i);
      if(i%6===0&&!(omit==='tread'&&i===36))for(let j=-12;j<=12;j++)pen(j,i);
    }
    if(omit!=='dot')for(let j=-1;j<=1;j++)pen(j,1);
    if(omit!=='anchor')walls.push(line(x-14,y,x-14+drift*length,y+sign*length));
  }
  const cross=line(106,230,134,230);
  const sheet={width,height,pixels};
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],
    footprints:[rect(45,50,360,360)],structuralWalls:[...walls,cross]};
  return {sheet,level,walls,lines,line,rect};
}

describe('Paired printed arrivals',()=>{
  it.each([false,true])('keeps the lean of the second flight, transposed %s',swap=>{
    const {sheet,level,lines,walls}=drawing('',swap);
    const result=auditVolume(sheet,level,{lines});
    expect(result.level.stairRuns).toEqual([1,-1].map(ascent=>({steps:14,arrival:true,ascent,inferred:true})));
    const [a,,,d]=result.level.stairs![1];
    expect(Math.abs(swap?a.y-d.y:a.x-d.x)).toBeGreaterThan(1);
    expect(result.level.structuralWalls).toEqual(walls);
    expect(level.structuralWalls).toHaveLength(3);
    expect(result.level.footprints).toBe(level.footprints);
    expect(result.report.issues).toContainEqual({kind:'stairs',status:'corrected',count:2});
  });
  it.each(['BAJA','DOWN','DESCENTE'])('accepts a measured sequence beside %s',label=>{
    const {sheet,level,lines}=drawing('',false,label,16);
    expect(auditVolume(sheet,level,{lines,automatic:['wall','stairs']}).level.stairRuns?.map(s=>s.steps)).toEqual([16,16]);
  });
  it.each(['center','dot','tread','rail','anchor'])('rejects a hatch missing the %s',omit=>{
    const {sheet,level,lines}=drawing(omit);
    expect(markedArrivals(sheet,lines,level.structuralWalls!)).toBeUndefined();
  });
  it('does not cut a partition, remove a landing, cross a void, or override a review',()=>{
    const {sheet,level,lines,line,rect}=drawing();
    for(const changes of [{structuralWalls:[...level.structuralWalls!,line(65,218,162,218)]},
      {doors:[line(118,179,128,179)]},{beds:[rect(111,194,127,201)]},
      {footprints:[...level.footprints!,rect(114,178,116,180)]},
      {footprints:[rect(40,70,152,290)]}]){
      expect(auditVolume(sheet,{...level,...changes},{lines}).level.stairs).toBeUndefined();
    }
    expect(auditVolume(sheet,level,{lines,watch:['stairs']}).level.stairs).toBeUndefined();
    expect(auditVolume(sheet,level,{lines,conservative:true}).level.stairs).toBeUndefined();
    expect(auditVolume(sheet,level,{lines:lines.slice(1)}).level.stairs).toBeUndefined();
    expect(auditVolume(sheet,level,{lines:[...lines,lines[0]]}).level.stairs).toBeUndefined();
  });
});
