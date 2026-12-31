import {describe,expect,it} from 'vitest';
import {roofReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-roof-returns';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mirror=false){
  const pt=(x:number,y:number)=>({x:mirror?100-x:x,y});
  const rect=(a:number,b:number,c:number,d:number)=>[pt(a,b),pt(c,b),pt(c,d),pt(a,d)];
  const lower:VolumeLevel={id:'g',label:'g',rooms:[],pins:[],width:1000,height:1000,
    footprints:[rect(5,5,85,90)]};
  const upper:VolumeLevel={...lower,id:'u',label:'u',footprints:[rect(12,10,60,78)],
    structuralWalls:[{a:pt(60,12),b:pt(60,76)}],
    roofPatches:[[pt(60.7,30),pt(73,30),pt(76,41),pt(72,52),pt(60.7,52)]]};
  return {lower,upper,pt,rect};
}

describe('Perimeter strips over a registered slab',()=>{
  for(const mirror of [false,true])it('joins the inner margin only, mirrored '+mirror,()=>{
    const {lower,upper}=sample(mirror),copy=structuredClone([lower,upper]);
    const result=roofReturns(lower,upper);
    expect(result.roofPatches?.[0].slice(1,4)).toEqual(upper.roofPatches?.[0].slice(1,4));
    expect(result.roofPatches?.[0][0].x).toBeCloseTo(mirror?40.05:59.95,5);
    expect(result.footprints).toBe(upper.footprints);
    expect(result.structuralWalls).toBe(upper.structuralWalls);
    expect([lower,upper]).toEqual(copy);
  });
  it('preserves the join when the same edge is a terrace railing',()=>{
    const {lower,upper}=sample();
    const pt=(x:number,y:number)=>({x,y});
    const edge={...upper,structuralWalls:[],rails:[{a:pt(60,12),b:pt(60,76)}]};
    expect(roofReturns(lower,edge).roofPatches).toEqual(roofReturns(lower,upper).roofPatches);
  });
  it('declines a passage, stair, adjoining roof, unsupported edge or different scale',()=>{
    const {lower,upper,pt,rect}=sample();
    for(const override of [{passages:[{a:pt(58,38),b:pt(64,39)}]},{stairs:[rect(59,38,61,40)]},
      {roofPatches:[...upper.roofPatches!,rect(60.2,38,60.5,40)]},
      {footprints:[rect(12,10,58,78)]},{structuralWalls:[]},{width:1200}]){
      const live={...upper,...override};
      expect(roofReturns(lower,live)).toBe(live);
    }
    for(const change of [{footprints:[...lower.footprints!,rect(60.15,33,60.45,35)]},
       {stairs:[rect(59,38,61,40)]},{offset:{x:60,y:0}}]){
      expect(roofReturns({...lower,...change},upper)).toBe(upper);
    }
  });
  it('does not bridge a large gap or move a roof detached from the lower wall',()=>{
    const {lower,upper,pt}=sample();
    const wrong={...upper,structuralWalls:[{a:pt(55,30),b:pt(55,52)}]};
    expect(roofReturns(lower,wrong)).toBe(wrong);
    const floor={...upper,footprints:[]};
    expect(roofReturns(lower,floor)).toBe(floor);
  });
});
