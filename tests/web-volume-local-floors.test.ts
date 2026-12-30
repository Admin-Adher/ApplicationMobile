import { describe, expect, it, vi } from 'vitest';
import type { PlanAnalysis, PlanFeature, PlanMemory, PlanReview } from '../lib/copilot/plan-intelligence';
import '../vercel-app/app/web/plan-reserve-workspace/volume-tools';
import { insideRoom } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import { sheetGeometry } from '../vercel-app/app/web/plan-reserve-workspace/volume-source';

const width=500,height=400;
const pixels=new Uint32Array(width*height);
vi.mock('../vercel-app/app/web/plan-reserve-workspace/volume-tools',async original=>({
  ...await original<typeof import('../vercel-app/app/web/plan-reserve-workspace/volume-tools')>(),
  readVolumeRaster:async()=>({width,height,pixels}),
}));

const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
const box=(x:number,y:number,w:number,h:number)=>[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
function stroke(x:number,y:number,w:number,h:number){
  for(let row=y;row<y+h;row++)pixels.fill(0xff000000,row*width+x,row*width+x+w);
}

function fixture(mode='normal'){
  pixels.fill(0xffffffff);
  stroke(30,56,4,268);stroke(166,56,4,268);
  stroke(30,56,140,4);stroke(30,320,140,4);
  const x=mode==='detached'?260:170,d=mode==='grid'?1:4;
  stroke(x,100,72,d);stroke(x,180-d,72,d);
  if(mode!=='open')stroke(x+72-d,100,d,80);
  if(mode!=='blank')stroke(x+34,139,4,2);
  const main:PlanFeature={kind:'room',label:'Main',id:'a',...point(100,190),polygon:box(34,60,132,260)};
  const side:PlanFeature={kind:'room',label:'Side',id:'b',...point(x+36,140)};
  const fix:PlanFeature={...side,polygon:box(x,100,72,80),originalPolygon:[],originalPoint:point(x+36,140)};
  const analysis:PlanAnalysis={width,height,features:[main,side],lines:[]};
  const sheet={projectId:'test',planId:'p',revision:'r',label:'Level'};
  async function render(references:PlanFeature[]=[],revisions:PlanReview[]=[]){
    const memory:PlanMemory={version:0,revisions,references};
    const view=await sheetGeometry(sheet,analysis,memory,[],'en',undefined,'drawing');
    const onFloor=(x:number,y:number)=>view.level.footprints!.reduce((v,r)=>v!==insideRoom(point(x,y),r),false);
    return {view,onFloor,supported:onFloor(x+36,140)};
  }
  return {fix,side,render};
}

describe('Same-sheet corrections on a partially recovered floor',()=>{
  it('recovers the printed side room and its wall ink without moving the existing geometry',async()=>{
    const {render,fix}=fixture();
    const before=await render();
    const after=await render([fix]);
    expect(before.supported).toBe(false);
    expect(after.supported).toBe(true);
    expect(after.onFloor(100,140)).toBe(true);
    expect(after.onFloor(210,205)).toBe(false);
    expect(after.view.registrationWalls).toEqual(before.view.registrationWalls);
    const walls=before.view.level.structuralWalls!;
    expect(walls.length).toBeGreaterThan(0);
    expect(after.view.level.structuralWalls!.slice(0,walls.length)).toEqual(walls);
    expect(after.view.level.structuralWalls!.length).toBeGreaterThan(walls.length);
    expect(after.view.level.rooms.find(f=>f.id===fix.id)?.polygon).toEqual(fix.polygon);
    expect(after.view.level.quality?.report.issues.some(f=>f.kind==='outline')).toBe(false);
  });

  it.each(['blank','detached','grid','open'])('does not fill %s geometry from an overlay',async mode=>{
    const {render,fix}=fixture(mode);
    expect((await render([fix])).supported).toBe(false);
  });

  it('requires the current point, contour and label, and honors edits and rejections',async()=>{
    const {render,fix}=fixture();
    for(const change of [{originalPoint:point(207,140)},{originalPolygon:box(171,100,70,80)},
      {label:'Previous'},{candidate:true},{inferred:true},{learned:true},{reference:'other'}] as const)
      expect((await render([{...fix,...change}])).supported).toBe(false);
    expect((await render([fix],[{action:'reject',feature:fix}])).supported).toBe(false);
    const change={...fix,...point(134,100),polygon:box(110,80,40,36)};
    const edited=await render([fix],[{action:'correct',feature:change}]);
    expect(edited.supported).toBe(false);
    expect(edited.view.level.rooms.find(f=>f.id===fix.id)?.polygon).toEqual(change.polygon);
  });

  it('keeps linked labels available without treating them as measured rooms',async()=>{
    const {render,fix}=fixture();
    const label={...fix,id:'linked',originalPolygon:undefined,originalPoint:undefined,reference:'other'};
    const {view,supported}=await render([label]);
    expect(supported).toBe(false);
    expect(view.level.rooms.find(f=>f.id===label.id)?.reference).toBe('other');
    expect(view.level.quality?.report.issues.some(f=>f.kind==='outline')).toBe(false);
  });
});
