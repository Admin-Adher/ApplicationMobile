import { describe, expect, it } from 'vitest';
import type { Point } from '../lib/copilot/plan-intelligence';
import { combineLevels, type SheetGeometry } from '../vercel-app/app/web/plan-reserve-workspace/volume-source';
import {
  initialCamera, prepareVolumes, projectVolumes, type StairRun, type VolumeLevel,
} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box = (x:number,y:number,w:number,h:number) =>
  [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const shift = (p:Point) => ({x:p.x+3,y:p.y-2});
const across = ([a,b,c,d]:Point[]) => [a,d,c,b];
const marks = [
  {label:'A',x:10,y:15},{label:'B',x:10,y:60},
  {label:'1',x:20,y:10},{label:'2',x:70,y:10},
];
const slab = box(8,8,80,74);
const first = box(20,22,3,24), second = across(box(49,56,16,4));
const well = box(20,24,3,22).map(shift);
const otherWell = across(box(49.6,56,15.4,4)).map(shift);
const reference: VolumeLevel = {
  id:'bottom',label:'RDC',width:1200,height:800,rooms:[],pins:[],
  structuralWalls:[],footprints:[slab],
};
function below(override:Partial<VolumeLevel>={}):SheetGeometry {
  return {assetId:'drawing-a',uncertain:false,axes:marks,level:{
    ...reference,stairs:[first,second],stairRuns:[{steps:19,ascent:1},{steps:19,ascent:-1}],...override,
  }};
}
function above(override:Partial<VolumeLevel>={}):SheetGeometry {
  return {assetId:'drawing-b',uncertain:false,axes:marks.map(p=>({...p,...shift(p)})),level:{
    ...reference,id:'top',label:'R+1',footprints:[slab.map(shift)],
    cover:{outer:slab.map(shift),inner:box(9,9,78,72).map(shift)},
    stairs:[otherWell,well],stairRuns:[{steps:18},{steps:17}],...override,
  }};
}

describe('Registered stair arrivals', () => {
  it.each([true,false])('matches both axes and both directions independently of sheet order, upper first = %s', reverse => {
    const a=below(), b=above();
    const levels=reverse ? combineLevels(b,a) : combineLevels(a,b);
    const [low,high]=levels;
    expect(low.stairRuns).toBe(a.level.stairRuns);
    expect(high.stairRuns).toEqual([
      {steps:19,ascent:-1,arrival:true,paired:true},
      {steps:19,ascent:1,arrival:true,paired:true},
    ]);
    expect(b.level.stairRuns).toEqual([{steps:18},{steps:17}]);
    expect(high.stairs).toBe(b.level.stairs);
    expect(high.footprints).toBe(b.level.footprints);
    expect(high.structuralWalls).toBe(b.level.structuralWalls);
    const floors=prepareVolumes(levels,'top');
    for (const yaw of [0,90,180]) {
      const scene=projectVolumes(floors,{...initialCamera,yaw},640,400,'top',false,true);
      expect(scene[1].stairRuns).toEqual(high.stairRuns);
    }
  });

  it('respects direction in reversed paper order and a separately detected upper landing edge', () => {
    const upper=above({cover:undefined,stairs:[well.slice().reverse()],
      stairRuns:[{steps:20,ascent:-1,arrival:true,inferred:true}]});
    const [low,high]=combineLevels(upper,below());
    expect(low.stairRuns?.[0].ascent).toBe(1);
    expect(high.stairRuns).toEqual([{steps:19,ascent:-1,arrival:true,inferred:true,paired:true}]);
  });

  it('does not turn a possible intermediate departure into an arrival without independent support', () => {
    const upper=above({cover:undefined,stairRuns:[{steps:18},{steps:17,arrival:true}]});
    const high=combineLevels(below(),upper)[1];
    expect(high.stairRuns?.[0]).toBe(upper.level.stairRuns?.[0]);
    expect(high.stairRuns?.[1]).toEqual({steps:19,ascent:1,arrival:true,paired:true});
    for (const suspect of [
      above({stairRuns:[{steps:18,ascent:-1},{steps:17}]}),
      above({cover:{outer:slab,inner:box(9,9,78,72)}}),
      above({stairs:[well],stairRuns:[{steps:17,ascent:-1,arrival:true}]}),
    ]) expect(combineLevels(below(),suspect)[1].stairRuns).toBe(suspect.level.stairRuns);
  });

  it('requires a unique match in both directions before checking labels or counts', () => {
    const upper=above({stairs:[well],stairRuns:[{steps:17,arrival:true}]});
    const lower=below({stairs:[first,box(20.1,22,3,24)],stairRuns:[{steps:19,ascent:1},{steps:16}]});
    expect(combineLevels(lower,upper)[1].stairRuns).toBe(upper.level.stairRuns);
    const ambiguous=above({stairs:[well,well],stairRuns:[{steps:17,arrival:true},{steps:30}]});
    expect(combineLevels(ambiguous,below())[1].stairRuns).toBe(ambiguous.level.stairRuns);
  });

  it('leaves shifted, distorted, poorly matched or unmeasured flights alone', () => {
    for (const q of [box(21,24,3,22),box(20,24,4,22),box(20,26,3,22),
      box(20,20,3,30),[first[0],first[1],first[3],first[2]],box(20,22,0,24),[]]) {
      const upper=above({stairs:[q.map(shift)],stairRuns:[{steps:17,arrival:true}]});
      expect(combineLevels(below(),upper)[1].stairRuns).toBe(upper.level.stairRuns);
    }
    for (const steps of [NaN,0,15,17.5,23,100]) {
      const upper=above({stairs:[well],stairRuns:[{steps,arrival:true}]});
      expect(combineLevels(below(),upper)[1].stairRuns).toBe(upper.level.stairRuns);
    }
    const upper=above({stairs:[well],stairRuns:[{steps:17,arrival:true}]});
    const invalid:StairRun[]=[{steps:19},{steps:19,ascent:1,arrival:true},
      {steps:19,ascent:1,inferred:true},{steps:19,ascent:-1,paired:true}];
    for (const run of invalid) {
      const lower=below({stairs:[first],stairRuns:[run]});
      expect(combineLevels(lower,upper)[1].stairRuns).toBe(upper.level.stairRuns);
    }
  });

  it('does not transfer between unregistered, identical or nonadjacent sheets', () => {
    const lower=below();
    for (const upper of [{...above(),axes:[]},{...above(),assetId:lower.assetId},
      above({label:'R+2'}),above({width:980})]) expect(combineLevels(lower,upper)).toEqual([lower.level]);
  });
});
