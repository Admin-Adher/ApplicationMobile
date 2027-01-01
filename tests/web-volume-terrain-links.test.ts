import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {turnFlight} from '../vercel-app/app/web/plan-reserve-workspace/volume-turn-flight';
import {linkReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-link-returns';
const p=(x:number,y:number)=>({x:x/20,y:y*100/1333});
const quad=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
const level:VolumeLevel={id:'one',label:'',height:1333,width:2000,pins:[],rooms:[],stairs:[],stairRuns:[],
  structuralWalls:[],footprints:[quad(10,10,1980,1300)],rails:[{a:p(400,700),b:p(540,700)}]};
function sheet(){
  const pixels=new Uint32Array(2000*1333).fill(0xffffffff);
  return {pixels,width:2000,height:1333};
}
describe('Registered landing geometry',()=>{
  it('ignores a stair callout without corroborating tread strokes',()=>{
    expect(turnFlight(sheet(),level,[[20,30,'ESCALERA TIPO'],[15,16,'E01'],[45,44,'1C-C']])).toBe(level);
  });
  it('only joins a unique matching arrival and preserves both input plans',()=>{
    const track=quad(150,70,176,174),arrival=quad(120,70,142,174);
    const lower:VolumeLevel={...level,stairs:[[p(97,116),p(72,106),p(86,73),p(111,83)],track],
      stairRuns:[{steps:6,ascent:1,inferred:true,exterior:{entry:track,visibleFraction:.25}},
        {steps:22,fold:{lower:track,steps:11}}]};
    const upper:VolumeLevel={...level,id:'two',stairs:[arrival,track],stairRuns:[{steps:17,arrival:true,ascent:1},{steps:22,arrival:true,fold:{lower:track,steps:11}}]};
    const [below,above]=linkReturns(lower,upper);
    expect(above.stairRuns?.[0].paired).toBe(true);
    expect(below.stairRuns?.[0].fold?.steps).toBe(6);
    expect(lower.stairRuns?.[0].steps).toBe(6);
    expect(upper.stairRuns?.[0].paired).toBeUndefined();
    expect(linkReturns(lower,{...upper,offset:{x:4,y:0}})[0]).toBe(lower);
    expect(linkReturns(lower,{...upper,stairs:[arrival,track,arrival],stairRuns:[...upper.stairRuns!,upper.stairRuns![0]]})[0]).toEqual(lower);
  });
});
