import {describe,expect,it} from 'vitest';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {reconcileWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-wall-overlap';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';

function drawing(){
  const width=2000,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const l=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
  const rect=(x:number,y:number,u:number,v:number)=>[p(x,y),p(u,y),p(u,v),p(x,v)];
  const ink=(x:number,y:number,u:number,v:number)=>{
    for(let i=y;i<=v;i++)pixels.fill(0xff141414,i*width+x,i*width+u+1);
  };
  const level:VolumeLevel={id:'a',label:'',rooms:[],pins:[],width,height,footprints:[rect(5,5,500,355)]};
  return {sheet:{width,height,pixels},level,l,rect,ink};
}
describe('Last wall reconciliation in sheet space',()=>{
  it('unions reversed collinear runs without closing an adjacent gap or moving a T joint',()=>{
    const {sheet,level,l}=drawing();
    const t=l(120,50,120,110),after=l(161,110,220,110);
    const walls=[l(30,110,130,110),l(160,110,95,110),l(130,110,80,110),t,after];
    const clean=reconcileWalls(sheet,{...level,structuralWalls:walls});
    expect(clean).toEqual([l(30,110,160,110),t,after]);
    expect(reconcileWalls(sheet,{...level,structuralWalls:clean})).toBe(clean);
    expect(walls[0].b.x).toBe(6.5);
  });
  it('retains a channel and a separate jamb when evidence is insufficient',()=>{
    const {sheet,level,l,ink}=drawing();
    const a=l(50,90,140,90),b=l(70,91.6,100,91.6),c=l(55,93,61,93);
    const walls=[a,b,c];
    ink(50,90,140,90);ink(70,92,100,92);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls})).toBe(walls);
    ink(45,89,145,95);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls,doors:[l(55,93,34,93)]})).toEqual([a,c]);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls})).toEqual([a]);
  });
  it('removes clipping remnants of consecutive treads but preserves a long transverse wall and the landing',()=>{
    const {sheet,level,l,rect,ink}=drawing();
    level.stairs=[rect(120,90,150,210)];level.stairRuns=[{steps:12}];
    const landing=l(115,90,120,90),long=l(150,160,177,160);
    const walls=[l(115,110,120,110),l(150,130,155,130),long,landing];
    ink(110,110,180,110);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls})).toBe(walls);
    ink(110,130,180,130);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls})).toEqual([long,landing]);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls,doors:[l(115,110,96,110)]})).toBe(walls);
  });
  it('fits a leaning flank only to a better continuous band beside a flight',()=>{
    const {sheet,level,l,rect,ink}=drawing();
    level.stairs=[rect(90,60,120,180)];level.stairRuns=[{steps:12}];
    const walls=[l(86,45,91,195)];
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls})).toBe(walls);
    ink(87,45,89,195);
    const [side]=reconcileWalls(sheet,{...level,structuralWalls:walls});
    expect(side.a.x).toBeCloseTo(side.b.x);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls,passages:[l(86,45,86,24)]})).toBe(walls);
  });
  it('requires paired glazing, shared ink and a supported end before clipping an overrun',()=>{
    const {sheet,level,l,ink}=drawing();
    const post=l(75,200,85,200),walls=[l(80,76,80,191),l(84,131,82,207),post];
    level.sliders=[l(10,200,75,200),l(85,200,145,200)];
    ink(79,76,85,191);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls})).toBe(walls);
    ink(79,191,85,200);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls})).toEqual([l(80,76,80,200),post]);
    expect(reconcileWalls(sheet,{...level,structuralWalls:walls,sliders:level.sliders.slice(1)})).toBe(walls);
  });
  it('reports a late correction once and respects a conservative read and wall review',()=>{
    const {sheet,level,l}=drawing();
    level.structuralWalls=[l(30,130,110,130),l(60,130,120,130)];
    const clean=auditVolume(sheet,level);
    expect(clean.report.remaining).toBe(0);
    expect(clean.report.repaired).toBe(2);
    expect(clean.level.structuralWalls).toEqual([l(30,130,120,130)]);
    for(const options of [{conservative:true},{watch:['wall'] as const}])
      expect(auditVolume(sheet,level,options).level.structuralWalls).toEqual(level.structuralWalls);
  });
  it('keeps the vanity rim out of the doorway without removing a real partition',()=>{
    const {sheet,level,l,rect,ink}=drawing();
    const lip=l(110,90,110,113),divider=l(92,30,92,190),walls=[lip,divider];
    level.structuralWalls=walls;
    const bowls=[rect(102,70,110,82),rect(102,90,110,102)].map(([a,b,c,d])=>[a,d,c,b]);
    level.doors=[l(111,113,128,113)];
    ink(110,69,110,113);
    level.basins=bowls.slice(1);
    expect(reconcileWalls(sheet,level)).toBe(walls);
    level.basins=bowls;
    expect(reconcileWalls(sheet,level)).toEqual([divider]);
    expect(reconcileWalls(sheet,{...level,doors:[]})).toBe(walls);
    ink(110,68,115,113);
    expect(reconcileWalls(sheet,level)).toBe(walls);
  });
  it('projects the sink and stair separately from the bathroom count, including after camera rotation',()=>{
    const {level,l,rect}=drawing();
    level.structuralWalls=[l(20,20,20,250)];
    level.serviceSinks=[rect(50,32,58,43)];
    level.serviceCabinets=[rect(60,25,70,53)];
    level.serviceCounters=[rect(40,25,60,53)];
    level.stairs=[rect(40,135,80,250)];
    const floors=prepareVolumes([level],level.id);
    for(const kind of ['stairs','serviceSinks'] as const){
      const [f]=projectVolumes(floors,{...initialCamera,yaw:110},800,700,level.id,false,false,{id:level.id,kind,index:0});
      expect(f[kind]).toHaveLength(1);
      expect(f.serviceCounters).toHaveLength(1);
      expect(f.serviceCabinets).toHaveLength(1);
      expect(f.basins).toHaveLength(0);
    }
  });
});
