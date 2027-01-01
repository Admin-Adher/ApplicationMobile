import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {stairEvidence} from '../vercel-app/app/web/plan-reserve-workspace/volume-stair-evidence';
import {linkReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-link-returns';
const sheet={width:1600,height:1000,pixels:new Uint32Array(1600000).fill(0xffffffff)};
const quad=(x:number,y:number)=>[{x,y},{x:x+2,y},{x:x+2,y:y+10},{x,y:y+10}];
const base:VolumeLevel={id:'a',label:'',width:1600,height:1000,rooms:[],pins:[],footprints:[quad(5,5)]};
const marks=(text:string):[number,number,string][]=>[[20,18,text],
  ...Array.from({length:20},(_,i):[number,number,string]=>[i<10?23:20,20+Math.min(i,19-i),String(i+1)])];
describe('Independent evidence at both ends of a stair',()=>{
  it('maps a numbered dogleg back from the enlarged detail without editing either page',()=>{
    const a=stairEvidence(sheet,base,marks('Sube'));
    const b=stairEvidence(sheet,{...base,id:'b'},marks('Baja'));
    expect(a.stairRuns?.[0].fold?.steps).toBe(10);
    expect(linkReturns(a,b)[1].stairRuns?.[0].paired).toBe(true);
    expect(linkReturns(a,{...b,viewScale:.5})[1].stairRuns?.[0].paired).toBeUndefined();
    expect(b.stairRuns?.[0].paired).toBeUndefined();
    expect(stairEvidence(sheet,base,marks('Sube').slice(0,14))).toBe(base);
    expect(stairEvidence(sheet,base,[[1,2,'BAJA'],[6,8,'BAJA']])).toBe(base);
  });
  it('uses opposed arrivals for projection cuts only with a unique matching footprint',()=>{
    const stairs=[quad(20,18),quad(48,21)];
    const a:VolumeLevel={...base,stairs,stairRuns:[{steps:18},{steps:18}]};
    const b:VolumeLevel={...base,id:'b',stairs,stairRuns:[{steps:18,arrival:true,ascent:1},{steps:18,arrival:true,ascent:-1}]};
    const pair=linkReturns(a,b);
    expect(pair[0].stairRuns?.map(r=>r.ascent)).toEqual([1,-1]);
    expect(pair[1].stairRuns?.every(r=>r.paired)).toBe(true);
    expect(linkReturns(a,{...b,stairs:[stairs[0],stairs[0]]})[0]).toBe(a);
    expect(linkReturns(a,{...b,offset:{x:1,y:0}})[0]).toBe(a);
  });
});
