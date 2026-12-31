import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import {wetRoomChecks} from '../vercel-app/app/web/plan-reserve-workspace/volume-room-inventory';

const rect=(x:number,y:number,r:number,b:number)=>[[x,y],[r,y],[r,b],[x,b]];
const poly=(q:number[][])=>q.map(([x,y])=>({x,y}));
const host={a:{x:18,y:27},b:{x:34,y:27}};
const head={a:{x:20,y:14},b:{x:20,y:20}};
const trace={a:{x:24,y:21.1},b:{x:28,y:21.1}};
const structure=[head,host,trace];
const room=(label='DOUCHE'):VolumeLevel=>({width:1000,height:1000,id:'z',label:'floor',pins:[],
  footprints:[poly(rect(2,2,98,98))],structuralWalls:structure,
  rooms:[{id:'r',kind:'room',label,x:25,y:23,polygon:poly(rect(20,19,33,26))}]});
const pkt={version:1,width:1000,height:1000,items:[['shower',rect(26,22,32,24)]],
  wetFrames:[[240,201,280,211]],wetOpenings:[[200,208,200,240,270]]};
describe('Bathroom plan checks',()=>{
  it('requires an identified fixture and a complete frame before suppressing an isolated edge',()=>{
    const result=fitServiceSymbols(room(),pkt);
    expect(result.doors).toHaveLength(1);
    expect(result.structuralWalls?.slice(0,2)).toEqual([head,host]);
    expect(result.structuralWalls?.[2]).toEqual({a:{x:20,y:24},b:{x:20,y:27}});
    expect(fitServiceSymbols(room(),{...pkt,items:[]}).structuralWalls).toBe(structure);
    expect(fitServiceSymbols(room(),{...pkt,wetFrames:[]}).structuralWalls).toBe(structure);
    for(const known of [{...trace,widthPct:.1},{...trace,b:{x:29,y:21.1}}]){
      const level={...room(),structuralWalls:[head,host,known]};
      expect(fitServiceSymbols(level,pkt).structuralWalls).toContainEqual(known);
    }
  });
  it('preserves a door across the jamb and declines an uncertain return',()=>{
    const doors=[{a:{x:20,y:22},b:{x:20,y:23}}];
    expect(fitServiceSymbols({...room(),doors},pkt).doors).toEqual(doors);
    expect(fitServiceSymbols(room(),{...pkt,wetOpenings:[[200,208,200,240,256]]}).doors?.length??0).toBe(0);
    expect(fitServiceSymbols(room('Terrasse douche'),pkt).fittings).toBeUndefined();
  });
  it('requires a verified inner contour and preserves unrelated voids',()=>{
    const hole=poly(rect(24.1,22.05,26.9,23.95)).reverse(),other=poly(rect(60,70,62,75)).reverse();
    const level={...room('S.S'),footprints:[...room().footprints!,hole,other]};
    const packet={...pkt,items:[['vanitySingle',rect(21,21.5,30,25)]]};
    const correct={...packet,wetInteriors:[[0,rect(24,22,27,24)]]};
    expect(fitServiceSymbols(level,packet).fittings).toBeUndefined();
    expect(fitServiceSymbols(level,correct).footprints).toEqual([level.footprints[0],other]);
    const conflict={...level,doors:[{a:{x:21,y:23},b:{x:25,y:23}}]};
    expect(fitServiceSymbols(conflict,correct).footprints).toBe(level.footprints);
    expect(fitServiceSymbols(level,{...packet,wetInteriors:[[0,rect(24,22,26,24)]]}).fittings).toBeUndefined();
  });
  it('keeps the bidet separate from the pan and requests review when the pan is missing',()=>{
    const pair={...pkt,items:[['bidetBowl',rect(21,22,23,25)],['wcBowl',rect(26,22,28,25)]]};
    const items=fitServiceSymbols(room('INODORO'),pair).fittings;
    expect(items?.map(f=>f.kind)).toEqual(['bidetBowl','wcBowl']);
    expect(fitServiceSymbols(room('DOUCHE'),pair).fittings).toBeUndefined();
    const bidet={room:'INODORO',kind:'fittings' as const,symbol:'bidetBowl' as const,index:0};
    expect(wetRoomChecks([bidet],['Shower','Terrasse','S.S PRINCIPAL'])).toEqual(['Shower','S.S PRINCIPAL','INODORO']);
    expect(wetRoomChecks([bidet,{...bidet,symbol:'wcBowl',index:1}],[])).toEqual([]);
  });
});
