import {describe,expect,it} from 'vitest';
import {sectionFrame,sectionRegistration} from '../vercel-app/app/web/plan-reserve-workspace/volume-section-registration';
import {combineLevels,type SheetGeometry} from '../vercel-app/app/web/plan-reserve-workspace/volume-source';
import {prepareVolumes,projectVolumes,initialCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';

function sheet(shift=0){
  const pt=(x:number,y:number)=>({x:x+shift,y:y-shift});
  const rect=(x:number,y:number,r:number,b:number)=>[pt(x,y),pt(r,y),pt(r,b),pt(x,b)];
  const lines:PlanAnalysis['lines']=[
    [10,82,'1 : 50'],[9,35,'7.A2.31'],[84,42,'7.A2.31'],[41,8,'7.A2.12'],[43,74,'7.A2.12']
  ];
  const analysis:PlanAnalysis={lines:lines.map(([x,y,key])=>[x+shift,y-shift,key]),width:1200,height:960,features:[]};
  const walls=[[19,24],[67,48]].flatMap(([x,y])=>[
    {a:pt(x,y),b:pt(x+6,y)},{a:pt(x,y),b:pt(x,y+5)}]);
  const s:SheetGeometry={assetId:'sheet'+shift,axes:[],uncertain:true,registrationWalls:walls,
    sections:sectionFrame(analysis),level:{id:'s'+shift,label:shift?'R+1':'R+2',width:1200,height:960,rooms:[],pins:[],
      structuralWalls:walls,footprints:[rect(15,18,shift?86:78,71)],roofPatches:[rect(78,36,82,44)]}};
  return {s,analysis};
}
describe('Two transverse section marks with independent structural controls',()=>{
  it('aligns either active sheet without moving its local coordinates',()=>{
    const a=sheet().s,b=sheet(2).s,original=JSON.stringify([a,b]);
    expect(combineLevels(a,b).map(l=>l.offset)).toEqual([{x:-2,y:2},undefined]);
    expect(combineLevels(b,a).map(l=>l.offset)).toEqual([undefined,{x:2,y:-2}]);
    expect(JSON.stringify([a,b])).toBe(original);
  });
  it('declines conflicting scales, repeated ends, partial input and missing controls',()=>{
    const {analysis}=sheet();
    expect(sectionFrame({...analysis,partial:true})).toBeUndefined();
    expect(sectionFrame({...analysis,lines:[...analysis.lines,[54,78,'1:25']]})).toBeUndefined();
    expect(sectionFrame({...analysis,lines:[...analysis.lines,analysis.lines[1]]})).toBeUndefined();
    expect(sectionFrame({...analysis,lines:analysis.lines.slice(1)})).toBeUndefined();
  });
  it('does not override axes, conflicting corners or a shifted callout',()=>{
    const a=sheet().s,b=sheet(2).s;
    expect(sectionRegistration(a,{...b,axes:[{x:14,y:16,label:'1'}]})).toBeUndefined();
    expect(sectionRegistration(a,{...b,registrationWalls:b.registrationWalls!.slice(0,2)})).toBeUndefined();
    expect(sectionRegistration(a,{...b,level:{...b.level,width:1300}})).toBeUndefined();
    expect(combineLevels(a,{...b,assetId:a.assetId})).toHaveLength(1);
    b.sections!.down.start.y+=.1;
    expect(combineLevels(a,b)).toHaveLength(1);
  });
  it('uses the registered lower slab to veto detached patches without inventing a connecting plane',()=>{
    const a=sheet().s,b=sheet(2).s;
    const ring=(x:number,y:number,r:number,d:number)=>[{x,y},{x:r,y},{x:r,y:d},{x,y:d}];
    const visible=a.level.roofPatches![0];
    a.level.roofPatches!.push(ring(1,2,6,12),ring(78,55,80,61));
    b.level.footprints!.push(ring(79,52,83,60));
    expect(combineLevels(a,b)[1].roofPatches).toEqual([visible]);
    expect(combineLevels(b,a)[1].roofPatches).toEqual([visible]);
    expect(a.level.roofPatches).toHaveLength(3);
  });
  it('keeps roof fragments separate from walls, floors and room assignments at different angles',()=>{
    const levels=combineLevels(sheet().s,sheet(2).s),model=prepareVolumes(levels,'s0');
    for(const yaw of [0,57,180]){
      const [lower,upper]=projectVolumes(model,{...initialCamera,yaw},920,610,'s0',false,true);
      expect(upper.roofPatches).toHaveLength(1);
      expect(lower.roofPatches![0][0].x).toBeCloseTo(upper.roofPatches![0][0].x,5);
      expect(lower.roofPatches![0][0].y-upper.roofPatches![0][0].y).toBeCloseTo(lower.rise,5);
      expect(upper.walls).toHaveLength(4);expect(upper.footprints).toHaveLength(1);expect(upper.rooms).toHaveLength(0);
    }
    const invalid={...levels[1],roofPatches:[[{x:NaN,y:0}]]};
    expect(prepareVolumes([invalid],'s0')[0].roofPatches).toBeUndefined();
  });
});
