import {describe,expect,it} from 'vitest';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,r:number,b:number)=>[[x,y],[r,y],[r,b],[x,b]];
const ring=(x:number,y:number,r:number,b:number)=>box(x,y,r,b).map(([x,y])=>({x,y}));
const line=(x:number,y:number,r:number,b:number)=>({a:{x,y},b:{x:r,y:b}});
const room=(label:string,x:number,y:number,r:number,b:number)=>({
  id:label,kind:'room' as const,label,x:(x+r)/2,y:(y+b)/2,polygon:ring(x,y,r,b)});
const rooms=[room('Bathroom',39.5,31,48,38.5),room('WC',39.5,24,48,29.5),
  room('Shower',39.5,40,48,46),room('Closet',30,29,37.5,42)];
const walls=[line(38.5,30.2,48,30.2),line(48,39.2,38.5,39.2),
  line(38.5,28,38.5,42),line(48,18,48,68)];
const level:VolumeLevel={id:'z',label:'L',width:1000,height:1000,pins:[],rooms,
  structuralWalls:walls,footprints:[ring(2,2,98,98)]};
const items=[['wcBowl',box(45,25,47,28)],['shower',box(45,41,47,45)],
  ['vanitySingle',box(45,32,47,37)]];
const proof=[[1,400,300,440,304],[2,400,390,440,394],[3,380,314,391,359]];
const apply=(v:VolumeLevel,wetAccess:unknown=proof,objects=items)=>
  fitServiceSymbols(v,{version:1,width:1000,height:1000,items:objects,wetAccess});

describe('Verified access at sanitary partitions',()=>{
  it('cuts only the measured interval, preserving both ends and all other walls',()=>{
    const result=apply(level);
    expect(result.doors).toEqual([line(40,30.2,44,30.2),line(40,39.2,44,39.2)]);
    expect(result.slidingAccess).toEqual([line(38.5,31.4,38.5,35.9)]);
    expect(result.structuralWalls).toEqual([
      line(38.5,30.2,40,30.2),line(44,30.2,48,30.2),line(38.5,39.2,40,39.2),
      line(44,39.2,48,39.2),line(38.5,28,38.5,31.4),line(38.5,35.9,38.5,42),walls[3]]);
    const twice=apply(result);
    expect(twice.structuralWalls).toBe(result.structuralWalls);
    expect(twice.doors).toEqual(result.doors);
    expect(twice.slidingAccess).toEqual(result.slidingAccess);
  });
  it('retains a matching swing, admits a measured opposite jamb and rejects unmatched ends',()=>{
    const stub=line(38.5,30.2,43.8,30.2),jamb=line(44.1,30.2,48,30.2);
    const passages=[line(43.8,30.3,40.2,30.3)];
    const result=apply({...level,passages,structuralWalls:[stub,jamb,...walls.slice(1)]});
    expect(result.passages).toBe(passages);
    expect(result.doors).toEqual([line(40,39.2,44,39.2)]);
    expect(result.structuralWalls).toContainEqual(jamb);
    expect(result.structuralWalls).toContainEqual(line(38.5,30.2,40,30.2));
    expect(apply({...level,structuralWalls:[stub,...walls.slice(1)]}).structuralWalls).toContainEqual(stub);
  });
  it('requires both opposite interiors, all three fittings and coherent evidence',()=>{
    for(const invalid of [null,[],[proof[0]],proof.slice(1),[...proof,[0]],[...proof,...proof],
      [[1,400,300,440,301],proof[1]],[[1,400,300,480,304],proof[1]]]){
      expect(apply(level,invalid).structuralWalls).toBe(walls);
    }
    for(const k of [0,1,2]){
      expect(apply(level,proof,items.filter((_,i)=>i!==k)).structuralWalls).toBe(walls);
    }
    expect(apply({...level,rooms:rooms.slice(0,3)}).slidingAccess).toBeUndefined();
    expect(apply(level,proof.slice(0,2)).slidingAccess).toBeUndefined();
  });
  it('protects companions, measured walls, occupied thresholds and existing openings',()=>{
    const barrier=line(41,29.9,41,30.5);
    for(const blocked of [{jambs:[barrier]},{posts:[barrier]},{rails:[barrier]},{openings:[barrier]},
      {thresholds:[barrier]},{doors:[barrier]},{passages:[barrier]},
      {structuralWalls:[...walls,barrier]},{chairs:[ring(41,30,42,30.4)]},
      {footprints:[...level.footprints!,ring(41,30,42,30.4)]}]){
      expect(apply({...level,...blocked}).structuralWalls).toContainEqual(walls[0]);
    }
    const measured={...walls[0],widthPct:.4};
    expect(apply({...level,structuralWalls:[measured,...walls.slice(1)]}).structuralWalls).toContainEqual(measured);
  });
  it('opens both mirrored closet entries together only on one clear interior wall',()=>{
    const host=line(50,24,71,24);
    const pair=[[4,520,240,560,247],[4,630,240,670,247]];
    const suite={...level,rooms:[...rooms,room('Corridor',50,18,71,23.5),
      room('Closet East',51,25,57,38),room('Closet West',62,25,68,38)],structuralWalls:[...walls,host]};
    const packet=[...proof,...pair],result=apply(suite,packet);
    expect(result.doors?.slice(2)).toEqual([line(52,24,56,24),line(63,24,67,24)]);
    expect(result.structuralWalls?.slice(-3)).toEqual([
      line(50,24,52,24),line(56,24,63,24),line(67,24,71,24)]);
    expect(apply(result,packet).structuralWalls).toBe(result.structuralWalls);
    expect(apply(suite,packet.slice(0,-1)).structuralWalls).toContainEqual(host);
    for(const blocked of [{rooms:suite.rooms.slice(0,-1)},
      {rooms:suite.rooms.filter(r=>r.label!=='Corridor')},{chairs:[ring(64,26,66,28)]},
      {thresholds:[line(52,24,56,24)]},{doors:[line(63,24,67,24)]},
      {structuralWalls:[...suite.structuralWalls,line(65,20,65,28)]}]){
      expect(apply({...suite,...blocked},packet).structuralWalls).toContainEqual(host);
    }
  });
});
