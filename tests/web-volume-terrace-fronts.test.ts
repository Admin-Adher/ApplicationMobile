import {describe,expect,it} from 'vitest';
import {terraceFronts} from '../vercel-app/app/web/plan-reserve-workspace/volume-terrace-fronts';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mirror=false){
  const pt=(x:number,y:number)=>({x:x/10,y:(mirror?1000-y:y)/10});
  const line=(x:number,y:number,u:number,v:number)=>({a:pt(x,y),b:pt(u,v)});
  const rect=(x:number,y:number,u:number,v:number)=>[pt(x,y),pt(u,y),pt(u,v),pt(x,v)];
  const level:VolumeLevel={width:1000,height:1000,id:'block',label:'',rooms:[],pins:[],
    footprints:[rect(100,160,770,556)],sliders:[line(300,400,460,400),line(300,160,460,160)],
    structuralWalls:[line(100,540,770,540),line(100,555,770,555),line(300,160,300,555),line(460,160,460,555)],
    tables:[rect(330,430,350,450)],chairs:[rect(320,435,328,443),rect(354,435,362,443),
      rect(335,420,343,428),rect(335,452,343,460)]};
  const pixels=new Uint32Array(1e6).fill(0xffffffff);
  for(const y of [539,540,541,542,554,555])for(let x=300;x<460;x++)pixels[(mirror?999-y:y)*1000+x]=0xff000000;
  return {sheet:{width:1000,height:1000,pixels},level,rect,line};
}

describe('Outside edge of a furnished terrace',()=>{
  for(const mirror of [false,true])it('splits only in front of the bay and retains both adjacent rooms, mirrored '+mirror,()=>{
    const {sheet,level}=sample(mirror),before=structuredClone(level);
    const out=terraceFronts(sheet,level);
    expect(out.rails).toHaveLength(1);
    expect(out.structuralWalls).toHaveLength(6);
    expect(out.structuralWalls?.every(l=>Math.max(l.a.x,l.b.x)<=30||Math.min(l.a.x,l.b.x)>=46)).toBe(true);
    expect(out.sliders).toBe(level.sliders);
    expect(terraceFronts(sheet,out)).toBe(out);
    expect(level).toEqual(before);
  });
  it('requires both bands, opposite bay, outside slab edge and seating, and respects doors and walls',()=>{
    const {sheet,level,rect,line}=sample();
    for(const override of [{purpose:'ceiling' as const},{sliders:level.sliders?.slice(0,1)},
        {footprints:[rect(100,160,770,700)]},{tables:[]},{chairs:[]},
        {structuralWalls:[...level.structuralWalls!,line(365,400,365,555)]},
        {doors:[line(330,540,370,540)]},{stairs:[rect(380,490,420,550)]}]){
      const other={...level,...override};
      expect(terraceFronts(sheet,other)).toBe(other);
    }
    sheet.pixels.fill(0xffffffff,553000);
    expect(terraceFronts(sheet,level)).toBe(level);
  });
});
