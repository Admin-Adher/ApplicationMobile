import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';

const rect=(x:number,y:number,r:number,b:number)=>[[x,y],[r,y],[r,b],[x,b]];
const ring=(q:number[][])=>q.map(([x,y])=>({x:x/10,y:y/10}));
const outer=ring(rect(10,10,700,700));
const border={a:outer[0],b:outer[1]};
const displaced={a:{x:17.2,y:11},b:{x:17.2,y:18}};
const top=rect(165,110,180,144),bottom=rect(165,146,180,180);
const support=[1,181.5,100,200,3];
function level(label='Storage',area=rect(100,100,180,200)):VolumeLevel{
  return {id:'plan',label:'level',pins:[],width:1000,height:1000,footprints:[outer],
    rooms:[{kind:'room',label,id:'a',polygon:ring(area),x:13,y:14}],
    structuralWalls:[border,displaced]};
}
function packet(walls:number[][]=[support],shapes=[top,bottom],kind='rack',swings:number[][]=[]){
  return {version:1,width:1000,height:1000,support:{version:1,walls,swings},
    items:shapes.map(q=>[kind,ring(q).map(p=>[p.x,p.y])])};
}

describe('Printed support for service fixtures',()=>{
  it('aligns the raster trace to independent wall faces and keeps all other geometry',()=>{
    const original=level(),after=fitServiceSymbols(original,packet());
    expect(after.fittings).toHaveLength(2);
    expect(after.pendingFittings).toEqual([]);
    expect(after.footprints).toBe(original.footprints);
    expect(after.structuralWalls?.[0]).toBe(border);
    expect(after.structuralWalls?.[1].a.x).toBeCloseTo(18.15);
    expect(after.structuralWalls?.[1].widthPct).toBeCloseTo(.3);
    expect(original.structuralWalls).toEqual([border,displaced]);
    expect(fitServiceSymbols(after,packet())).toEqual(after);
  });
  it('does not bridge the unprinted interval at a doorway or duplicate a shared axis',()=>{
    const original=level();
    original.structuralWalls?.push({a:{x:17.5,y:11},b:{x:17.5,y:18}});
    const after=fitServiceSymbols(original,packet([[1,181.5,100,137,3],[1,181.5,153,200,3]]));
    expect(after.fittings).toHaveLength(2);
    expect(after.structuralWalls).toHaveLength(3);
    expect(after.structuralWalls?.[1].b.y).toBeCloseTo(13.7);
    expect(after.structuralWalls?.[2].a.y).toBeCloseTo(15.3);
  });
  it('requires an eligible room, an identified shelf, and unique, valid support',()=>{
    const fake=level('Circulation'),base=level(),ambiguous=level();
    ambiguous.rooms.push({...ambiguous.rooms[0]});
    for(const original of [fake,ambiguous,level('Storage',rect(100,100,250,200))]){
      expect(fitServiceSymbols(original,packet()).structuralWalls).toBe(original.structuralWalls);
    }
    for(const raw of [packet([]),packet([[1,NaN,100,200,3]]),packet([[1,181,100,200,8]]),
      packet([support,[1,172,100,200,3]]),packet([support,[1,163.5,100,200,3]]),
      packet([support],[]),packet([support],[top,bottom],'desk'),packet(Array(513).fill(support))]){
      expect(fitServiceSymbols(base,raw).structuralWalls).toBe(base.structuralWalls);
    }
  });
  it('preserves registered walls, openings, stairs, slab limits, and unrelated voids',()=>{
    const guard={a:{x:17,y:15},b:{x:19,y:15}};
    for(const change of [
      {structuralWalls:[border,{...displaced,widthPct:.2}]},{passages:[guard]},{doors:[guard]},
      {sliders:[guard]},{openings:[guard]},{stairs:[ring(rect(181,110,230,150))]},
      {footprints:[ring(rect(10,10,172,600))]},{footprints:[outer,ring(rect(170,125,175,135))]},
      {footprints:[outer,ring(rect(181,125,190,135))]}]){
      const original={...level(),...change},after=fitServiceSymbols(original,packet());
      expect(after.structuralWalls).toBe(original.structuralWalls);
      expect(after.footprints).toBe(original.footprints);
    }
  });
  it('retains existing furniture when a partition end meets its footprint',()=>{
    const equipment=[ring(rect(180,198,195,220))];
    const original={...level(),equipment},after=fitServiceSymbols(original,packet());
    expect(after.fittings).toHaveLength(2);
    expect(after.structuralWalls?.[1].b.y).toBeLessThan(19.8);
    expect(after.equipment).toEqual(equipment);
    const blocked={...original,equipment:[ring(rect(181,156,195,180))]};
    expect(fitServiceSymbols(blocked,packet()).structuralWalls).toBe(blocked.structuralWalls);
  });
  it('only removes a thin interior tracing sliver under an aligned symbol',()=>{
    const unrelated=ring(rect(120,113,121,125));
    const original={...level(),footprints:[outer,ring(rect(170,112,171,135)),unrelated]};
    const after=fitServiceSymbols(original,packet());
    expect(after.fittings).toHaveLength(2);
    expect(after.footprints).toEqual([outer,unrelated]);
    expect(fitServiceSymbols(original,packet([])).footprints).toBe(original.footprints);
  });
  it('clips beyond paired door leaves only when a rear wall and return are printed',()=>{
    const hole=ring([[112,122],[118,122],[118,126],[148,126],[148,122],[177,122],[177,147],[112,147]]);
    const original={...level('Storage',rect(100,100,178,142)),footprints:[outer,hole],structuralWalls:[border]};
    const walls=[[1,179.5,100,142,3],[0,143.5,161,179,3]],shelf=[rect(163,110,178,140)];
    const swings=[[121,122,161,142]];
    for(const raw of [packet(walls,shelf),packet(walls.slice(1),shelf,'rack',swings)]){
      expect(fitServiceSymbols(original,raw).footprints).toBe(original.footprints);
    }
    const after=fitServiceSymbols(original,packet(walls,shelf,'rack',swings));
    expect(after.fittings).toHaveLength(1);
    expect(Math.max(...after.footprints![1].map(p=>p.x))).toBeCloseTo(16.2);
  });
  it('requires a drain inside a bounded wet room, and keeps the rest of the hole',()=>{
    const hole=ring([[100,64],[160,64],[160,140],[100,140],[100,88],[98,88],[98,70],[100,70]]);
    const original={...level('Laundry',rect(100,100,160,140)),footprints:[outer,hole]};
    const walls=[[1,98,100,140,4],[1,162,100,140,4],[0,142,100,160,4]];
    const drain=[rect(125,113,135,123)];
    for(const raw of [packet(walls.slice(1),drain,'drain'),packet(walls,drain,'rack')]){
      expect(fitServiceSymbols(original,raw).footprints).toBe(original.footprints);
    }
    const after=fitServiceSymbols(original,packet(walls,drain,'drain'));
    expect(after.fittings).toHaveLength(1);
    expect(after.footprints![0]).toBe(outer);
    expect(Math.max(...after.footprints![1].map(p=>p.y))).toBeCloseTo(10);
  });
});
