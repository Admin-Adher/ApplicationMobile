import {describe,expect,it} from 'vitest';
import {isFineLineFragment} from '../lib/copilot/plan-fine-lines';
import {forQuestion,locateWithPins,suggestZones,type Interior,type PlanAnalysis,type PlanFeature} from '../lib/copilot/plan-intelligence';

function frame(mode='normal'){
  const width=1000,height=800;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,w:number,h:number){
    for(let i=y;i<y+h;i++)pixels.fill(0xff000000,i*width+x,i*width+x+w);
  }
  paint(300,300,120,mode==='partition'?3:1);
  paint(300,379,120,1);
  const start=mode==='short'?300:220,end=mode==='both'?455:380;
  paint(299,start,3,end-start);paint(418,start,3,end-start);
  const polygon=[{x:30,y:37.5},{x:42,y:37.5},{x:42,y:47.5},{x:30,y:47.5}];
  const area:Interior={x:36,y:42.5,polygon,clue:'closed'};
  return {sheet:{width,height,pixels},area};
}

describe('Fine rules crossing a larger space',()=>{
  it('only filters a fragment bounded by thin rules between continuing walls',()=>{
    const {sheet,area}=frame();
    const before=sheet.pixels.slice();
    expect(isFineLineFragment(sheet,[],area)).toBe(true);
    expect(isFineLineFragment(sheet,[],{...area,polygon:area.polygon!.slice().reverse()})).toBe(true);
    expect(sheet.pixels.every((p,i)=>p===before[i])).toBe(true);
    for(const mode of ['partition','short','both']){
      const test=frame(mode);
      expect(isFineLineFragment(test.sheet,[],test.area),mode).toBe(false);
    }
  });
  it('protects printed points, fixtures and special clues, and skips malformed input',()=>{
    const {sheet,area}=frame();
    const printed:PlanFeature={x:35,y:41,id:'a',kind:'room',label:'Patio'};
    expect(isFineLineFragment(sheet,[printed],area)).toBe(false);
    const protectedAreas:Interior[]=[{...area,outlineFor:'a'},{...area,sharedFor:['a','b']},
      {...area,clue:'door'},{...area,clue:'bed'},{...area,terrace:true},
      {...area,sanitary:true},{...area,wet:true}];
    for(const item of protectedAreas)expect(isFineLineFragment(sheet,[],item)).toBe(false);
    expect(isFineLineFragment({...sheet,pixels:new Uint32Array(2)},[],area)).toBe(false);
    const polygon=area.polygon!.map((p,i)=>i===0?{x:NaN,y:38}:p);
    expect(isFineLineFragment(sheet,[],{...area,polygon})).toBe(false);
  });
  it('retains the observed geometry without disclosing a new field or assigning a pin',()=>{
    const {sheet,area}=frame();
    const plan:PlanAnalysis={width:1000,height:800,features:[],lines:[],zones:[],interiors:[area]};
    const mem={version:0,revisions:[]};
    const pins=[{id:'p',number:3,x:36,y:42,title:'Inspect',status:'open' as const}];
    const original=locateWithPins(plan,mem,pins);
    expect(suggestZones(plan,mem,original.features,pins,'fr')).toHaveLength(1);
    const guarded:PlanAnalysis={...plan,interiors:[isFineLineFragment(sheet,[],area)?{...area,fragment:true}:area]};
    expect(suggestZones(guarded,mem,original.features,pins,'fr')).toEqual([]);
    expect(forQuestion(guarded)).toEqual(forQuestion(plan));
    expect(guarded.interiors![0].polygon).toEqual(area.polygon);
    expect(locateWithPins(guarded,mem,pins)).toEqual(original);
  });
});
