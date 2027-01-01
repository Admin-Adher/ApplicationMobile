import {describe,it,expect} from 'vitest';
import type {ProjectedFloor} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {flightView} from '../vercel-app/app/web/plan-reserve-workspace/volume-flight-view';

function floor(){
  const fold={steps:9,lower:[{x:12,y:42}]};
  const run={steps:28,ascent:-1,fold,landing:[{x:-15,y:-17}]};
  return {edge:{top:0,bottom:9,left:0,right:10},stairs:[[{x:30,y:0}],[],[]],
    stairRuns:[run,{...run,arrival:true,paired:true},{steps:8,ascent:1}]} as unknown as ProjectedFloor;
}
describe('Exterior stair visibility and clipping',()=>{
  it('includes both flights and projecting landing without changing the slab',()=>{
    const a=floor(),b=floor();
    expect(flightView([a,b],a,true).edge).toEqual({top:-17,bottom:42,left:-15,right:30});
    expect(a.edge).toEqual({top:0,bottom:9,left:0,right:10});
  });
  it('removes the duplicate return and excludes the next storey from a joined view',()=>{
    const a=floor(),b=floor();
    expect(flightView([a,b],a,true).visible).toEqual([true,false,true]);
    expect(flightView([a,b],b,true).visible).toEqual([false,false,true]);
    expect(flightView([a,b],b,true).edge).toEqual(b.edge);
  });
  it('does not suppress an unrelated arrival of the same size',()=>{
    const a=floor(),b=floor();
    b.stairRuns[1]={...b.stairRuns[1]!,paired:undefined};
    expect(flightView([a,b],b,true).visible[1]).toBe(true);
  });
  it('retains the drawing on an isolated storey or exploded view',()=>{
    const a=floor(),b=floor();
    expect(flightView([a],a,true).visible).toEqual([true,true,true]);
    expect(flightView([a,b],b,false).visible).toEqual([true,true,true]);
  });
});
