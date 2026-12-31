import {describe,expect,it} from 'vitest';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';
import type {SheetGeometry} from '../vercel-app/app/web/plan-reserve-workspace/volume-source';
import {sectionFrame,sectionRegistration} from '../vercel-app/app/web/plan-reserve-workspace/volume-section-registration';

function sample(offset:number,variant=''){
  const width=1000,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function frame(x:number,y:number,n:number){
    x+=offset*10;y-=offset*8;
    const wall=variant==='thin'?1:4;
    for(let i=-wall;i<n+wall;i++)for(let j=-wall;j<n+wall;j++){
      if(i<0||j<0||i>=n||j>=n||variant==='solid'||(offset!==0&&i===j))
        pixels[(y+j)*width+x+i]=0xff333333;
    }
  }
  frame(255,230,30);
  if(variant!=='alone')frame(variant==='shifted'?638:625,variant==='sameRow'?230:406,variant==='wider'?40:30);
  if(variant==='crowded')for(let j=0;j<7;j++)for(let i=0;i<7;i++)frame(100+i*55,110+j*55,24);
  const controls:PlanAnalysis['lines']=[[14,73,'1:50'],[6,34,'9.B3.11'],[84,36,'9.B3.11'],[54,14,'9.B3.12'],[56,78,'9.B3.12']];
  const analysis:PlanAnalysis={width,height,features:[],lines:controls.map(([x,y,t])=>[x+offset,y-offset,t])};
  const sections=sectionFrame(analysis,{width,height,pixels});
  const sheet:SheetGeometry={level:{id:'s',width,height,pins:[],label:'',rooms:[]},axes:[],uncertain:true,
    registrationWalls:[{a:{x:12,y:14},b:{x:43,y:14}}],sections};
  return sheet;
}
describe('Two independent shafts supporting a printed section frame',()=>{
  it('uses the cuts for translation even when the symbols inside the two shafts change',()=>{
    const a=sample(0),b=sample(2);
    expect(sectionRegistration(a,b)).toEqual({x:-2,y:2});
    expect(sectionRegistration(b,a)).toEqual({x:2,y:-2});
    expect(sectionRegistration({...a,sections:undefined},b)).toBeUndefined();
    expect(sectionRegistration({...a,registrationWalls:[]},b)).toBeUndefined();
    b.sections!.down.end.x+=.2;
    expect(sectionRegistration(a,b)).toBeUndefined();
  });
  for(const kind of ['alone','shifted','sameRow','thin','wider','solid','crowded']){
    it('does not trust an ambiguous or unmatched frame, '+kind,()=>{
      expect(sectionRegistration(sample(0),sample(2,kind))).toBeUndefined();
    });
  }
});
