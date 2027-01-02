import {describe,expect,it} from 'vitest';
import type { PlanAnalysis,PlanFeature } from '../lib/copilot/plan-intelligence';
import {traceTerraceEdges} from '../vercel-app/app/web/plan-reserve-workspace/volume-terraces';

const pt=(x:number,y:number)=>({x,y});
const rect=(x:number,y:number,u:number,v:number)=>[pt(x,y),pt(u,y),pt(u,v),pt(x,v)];
const wall={a:pt(15,80),b:pt(85,80)},side={a:pt(15,50),b:pt(15,80)};
const panel={a:pt(30,75),b:pt(44,75)};
const rims=[rect(15,15,85,80)];
const rooms:PlanFeature[]=[{id:'one',label:'Room',kind:'room',x:37,y:67}];
const mark={terrace:true,polygon:rect(30,75,44,79.8)} as NonNullable<PlanAnalysis['interiors']>[number];
function fixture(){
  const pixels=new Uint32Array(400*400).fill(0xffffffff);
  for(let y=319;y<=320;y++)pixels.fill(0,y*400+60,y*400+341);
  return {pixels,width:400,height:400};
}

describe('Terrace rims',()=>{
  it('only lowers the annotated outward span, preserving the jambs and side wall',()=>{
    const result=traceTerraceEdges(fixture(),[wall,side],rims,rooms,[],[mark,mark]);
    expect(result.edges).toHaveLength(1);
    expect(result.walls).toHaveLength(3);
    expect(result.walls[2]).toBe(side);
    expect(result.edges[0].a.x).toBeCloseTo(30,0);
    expect(result.edges[0].b.x).toBeCloseTo(44,0);
    expect(result.walls[0].b).toEqual(result.edges[0].a);
    expect(result.walls[1].a).toEqual(result.edges[0].b);
  });
  it('does not infer a terrace from an interior line, empty raster or lone rectangle',()=>{
    const blank=fixture();blank.pixels.fill(0xffffffff);
    expect(traceTerraceEdges(blank,[wall],rims,rooms,[],[mark]).edges).toEqual([]);
    expect(traceTerraceEdges(fixture(),[wall],[rect(15,15,85,90)],rooms,[],[mark]).edges).toEqual([]);
    expect(traceTerraceEdges(fixture(),[wall],rims,rooms).edges).toEqual([]);
    expect(traceTerraceEdges(fixture(),[wall],rims,[],[],[mark]).edges).toEqual([]);
  });
  it('accepts a measured threshold behind an outward edge in either drawing direction',()=>{
    const rim={a:pt(44,80),b:pt(30,80)};
    expect(traceTerraceEdges(fixture(),[rim],rims,rooms,[panel]).edges).toEqual([rim]);
    expect(traceTerraceEdges(fixture(),[rim],rims,rooms,[side]).edges).toEqual([]);
    expect(traceTerraceEdges(fixture(),[rim],rims,rooms,[{a:pt(30,85),b:pt(44,85)}]).edges).toEqual([]);
  });
  it('preserves untrusted or oversized input unchanged',()=>{
    const walls=[wall];
    expect(traceTerraceEdges({...fixture(),height:51},walls,rims,rooms,[],[mark]).walls).toBe(walls);
    expect(traceTerraceEdges(fixture(),walls,[],rooms,[],[mark]).walls).toBe(walls);
  });
});
