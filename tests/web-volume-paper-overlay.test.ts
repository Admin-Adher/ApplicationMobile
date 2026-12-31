import {describe,expect,it} from 'vitest';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';
import {planCaption} from '../vercel-app/app/web/plan-reserve-workspace/volume-paper-overlay';
import {combineLevels,type SheetGeometry} from '../vercel-app/app/web/plan-reserve-workspace/volume-source';

function sheet(second=false):SheetGeometry{
  const id=second?'z':'a',dx=second?1:0,dy=second?4:0;
  const p=(x:number,y:number)=>({x:x+dx,y:y+dy});
  const axes=['1','2','3','3.5'].map((label,i)=>({...p(22+i*17,second?10:12),label}))
    .concat(['A','B','C','C.2'].map((label,i)=>({...p(88,22+i*13),label})));
  const walls=[25,55].map(x=>({a:p(x,26),b:p(x,56)}));
  return {assetId:id,planRatio:100,axes,uncertain:true,registrationWalls:walls,
    level:{id,label:second?'R+1':'RDC',width:2000,height:1500,rooms:[],pins:[],structuralWalls:walls,
      metersPerWidth:second?130:85,printScale:100,ceilingMeters:2.9,
      footprints:[[p(20,20),p(80,20),p(80,64),p(20,64)]]}};
}

describe('Visual overlay of sheets with conflicting field measurements',()=>{
  it('uses the grid and two independent walls without transferring calibration, reported heights or editing either original',()=>{
    const a=sheet(),b=sheet(true),copy=structuredClone([a,b]);
    for(const [first,last] of [[a,b],[b,a]]){
      const floors=combineLevels(first,last);
      expect(floors.map(f=>f.id)).toEqual(['a','z']);
      for(const f of floors){
        expect(f.metersPerWidth).toBeUndefined();
        expect(f.printScale).toBeUndefined();
        expect(f.ceilingMeters).toBeUndefined();
      }
      expect(floors.find(f=>f.id===last.level.id)?.offset).toEqual(first===a?{x:-1,y:-4}:{x:1,y:4});
    }
    expect([a,b]).toEqual(copy);
  });
  it('refuses ambiguous captions, absent intermediate axes, uncorroborated offsets and different sheet sizes',()=>{
    const a=sheet(),b=sheet(true);
    for(const change of [{planRatio:125},{planRatio:undefined},{axes:b.axes.slice(1)},
      {registrationWalls:b.registrationWalls?.slice(0,1)},{registrationWalls:[]},
      {level:{...b.level,width:2200}},{level:{...b.level,printScale:125}},
      {axes:b.axes.map(x=>x.label.includes('.')?{...x,x:x.x+.2,y:x.y+.2}:x)},
      {axes:[...b.axes,b.axes[3]]},{assetId:a.assetId}]){
      expect(combineLevels(a,{...b,...change})).toEqual([a.level]);
    }
  });
  it('requires a single labelled drawing scale and excludes cropped pages and multi-scale details',()=>{
    const lines:PlanAnalysis['lines']=[[6,86,'Escala:'],[8,86,'1 : 100']];
    const a={lines} as PlanAnalysis;
    expect(planCaption(a)).toBe(100);
    expect(planCaption({...a,partial:true})).toBeUndefined();
    expect(planCaption({...a,lines:[lines[1]]})).toBeUndefined();
    expect(planCaption({...a,lines:[...lines,[44,20,'1:50']]})).toBeUndefined();
    expect(planCaption({...a,lines:[...lines,[44,20,'SIN ESCALA']]})).toBeUndefined();
  });
});