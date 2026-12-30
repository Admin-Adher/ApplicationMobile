import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wardrobeJoinChecks} from '../vercel-app/app/web/plan-reserve-workspace/volume-wardrobe-joins';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';

function fixture(hand=1,scale=1){
  const width=2000*scale,height=400*scale,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(s:number)=>Math.floor((300+s*hand)*scale),y=(t:number)=>Math.floor((110+t)*scale);
  const point=(s:number,t:number)=>({x:(300+s*hand)/20,y:(110+t)/4});
  const rect=(s:number,t:number,w:number,h:number)=>[point(s,t),point(s+w,t),point(s+w,t+h),point(s,t+h)];
  const line=(s:number,t:number,S:number,T:number)=>({a:point(s,t),b:point(S,T)});
  for(let i=y(-10);i<=y(130);i++)for(const s of [48,49,50])pixels[i*width+x(s)]=0xff333333;
  const lip=line(29,0,43,0);
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],footprints:[rect(-50,-45,180,200)],
    structuralWalls:[line(-5,-17,50,-17),line(29,-17,29,0),lip],
    wardrobes:[rect(0,0,28,-12)],sofas:[rect(18,9,27,42)]};
  return {sheet:{width,height,pixels},level,lip,line};
}

describe('Verify the room beyond the wardrobe',()=>{
  it('flags the dangling return with an independent perpendicular trace on both hands',()=>{
    for(const hand of [-1,1])for(const scale of [1,.5]){
      const {sheet,level,lip}=fixture(hand,scale);
      const copy=structuredClone(level);
      expect(wardrobeJoinChecks(sheet,level)).toEqual({checked:1,gaps:[lip.b]});
      expect(level).toEqual(copy);
    }
  });
  it('reports the break without authorizing the auditor to invent a connection',()=>{
    const {sheet,level,lip}=fixture();
    const inspected=auditVolume(sheet,level,{conservative:true});
    expect(inspected.report.sites).toContainEqual({...lip.b,status:'review',kind:'wall'});
    expect(inspected.report.remaining).toBeGreaterThan(0);
    expect(inspected.level.structuralWalls).toEqual(level.structuralWalls);
  });
  it('accepts a measured side lining and ignores a real doorway or an unmarked end',()=>{
    const {sheet,level,line}=fixture();
    const joined={...level,structuralWalls:[...level.structuralWalls!.slice(0,2),line(29,0,49,0),line(49,-17,49,130)]};
    expect(wardrobeJoinChecks(sheet,joined)).toEqual({checked:1,gaps:[]});
    expect(wardrobeJoinChecks(sheet,{...level,doors:[line(43,0,43,28)]}).gaps).toEqual([]);
    expect(wardrobeJoinChecks(sheet,{...level,sofas:[]}).checked).toBe(0);
    sheet.pixels.fill(0xffffffff);
    expect(wardrobeJoinChecks(sheet,level)).toEqual({checked:1,gaps:[]});
  });
});
