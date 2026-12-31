import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';
import {outsideLanding} from '../vercel-app/app/web/plan-reserve-workspace/volume-outside-landing';
function fixture(){
  const width=1000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(650.5+x)/10,y:(550.5+y)/10});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const ring=[[-170,-28],[-127,-28],[-89,-28],[-56,-28],[-56,-55],[-75,-71],[-56,-92],[-28,-92],
    [-26,-94],[0,-94],[1,-28],[0,0],[-65,0],[-127,0],[-170,0]].map(([x,y])=>point(x,y));
  const level:VolumeLevel={width,height,id:'floor',label:'',pins:[],rooms:[],footprints:[ring],
    structuralWalls:[line(-170,0,0,0),line(0,-94,0,0),line(-129,-28,-56,-28),
      line(-56,-55,-56,-28),line(-170,0,-170,50)],doors:[line(-134,-26,-134,-5)]};
  for(let y=-94;y<=-28;y++)for(let x=-56;x<=0;x++){
    if(x===0||x===-56||x===-28||((x>=-28||y>=-76)&&(y+28)%6===0))
      pixels[(550+y)*width+650+x]=0xff000000;
  }
  const lines:PlanAnalysis['lines']=[[67,58,'ESCALERA TIPO']];
  return {sheet:{width,height,pixels},level,lines,line};
}
describe('Exterior landing beside a stair callout',()=>{
  it('uses the visible treads without prescribing ascent, preserving doors, plan coordinates and other edges',()=>{
    const {sheet,level,lines}=fixture();
    const before=JSON.stringify(level),r=outsideLanding(sheet,level,lines);
    expect(r.stairRuns).toEqual([{steps:8},{steps:11}]);
    expect(r.rails).toHaveLength(4);expect(r.structuralWalls).toHaveLength(2);
    expect(r.doors).toBe(level.doors);
    expect(JSON.stringify(level)).toBe(before);
    expect(outsideLanding(sheet,r,lines)).toBe(r);
  });
  it('requires the stair note, a single observed entrance, both flights and a free landing',()=>{
    const {sheet,level,lines,line}=fixture();
    expect(outsideLanding(sheet,level,[])).toBe(level);
    for(const patch of [{doors:[]},{doors:[...level.doors!,...level.doors!]},
      {openings:[line(-80,-25,-80,-10)]},{structuralWalls:level.structuralWalls!.slice(1)}]){
      const input={...level,...patch};
      expect(outsideLanding(sheet,input,lines)).toBe(input);
    }
    for(let i=0;i<sheet.height;i++)sheet.pixels.fill(0xffffffff,i*sheet.width+597,i*sheet.width+620);
    expect(outsideLanding(sheet,level,lines)).toBe(level);
  });
});
