import {describe,expect,it} from 'vitest';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {
  ceilingMarkLabel,ceilingSymbols,sheetPurpose,sheetPurposeNote,
} from '../vercel-app/app/web/plan-reserve-workspace/volume-sheet-purpose';

describe('Drawing type and ceiling annotations',()=>{
  it('requires a title and an independent title-block anchor',()=>{
    for(const text of ['MEP CEILING','Reflected ceiling plan','Plan de faux-plafond','Planta de cielo raso']){
      expect(sheetPurpose({lines:[[78,94,text],[95,96,'Scale: 1:80']]})).toBe('ceiling');
    }
    for(const text of ['Furniture layout plan','Plan d’aménagement','Planta de mobiliario de conjunto nivel 3']){
      expect(sheetPurpose({lines:[[92,88,text],[91,89,'Contenido']]})).toBe('furniture');
    }
    expect(sheetPurpose({lines:[[94,85,'Planta de mobiliario fijo'],[90,87,'Escala']]})).toBe('fixedFurniture');
    expect(sheetPurpose({lines:[[86,86,'MEP CEILING']]})).toBeUndefined();
    expect(sheetPurpose({lines:[[30,20,'MEP CEILING'],[34,21,'Scale']]})).toBeUndefined();
    expect(sheetPurpose({partial:true,lines:[[84,86,'MEP CEILING'],[88,87,'Scale']]})).toBeUndefined();
    expect(sheetPurpose({lines:[[88,91,'MEP CEILING'],[90,90,'Scale'],[88,70,'Furniture plan']]})).toBeUndefined();
    for(const text of ['See ceiling plan','MEP','Clear ceiling height','Bedroom','RCP','Lighting and furniture schedule']){
      expect(sheetPurpose({lines:[[90,91,text],[90,90,'Scale']]})).toBeUndefined();
    }
  });

  it('keeps only reviewed, still-visible same-sheet CAD symbols',()=>{
    const fan:PlanFeature={id:'tech-e1-1-a',kind:'equipment',label:'Ventilateur de plafond',x:10,y:15};
    const lamp:PlanFeature={...fan,id:'tech-e2-2-b',label:'Luminaire',x:20};
    const text={...lamp,id:'printed-caption',x:30};
    const source=[fan,lamp,text];
    expect(ceilingSymbols(source,[fan,fan,text])).toEqual([{kind:'fan',x:10,y:15}]);
    expect(ceilingSymbols(source,[{...lamp,x:33},{...fan,reference:'linked'}])).toEqual([]);
    expect(ceilingSymbols(source,[{...lamp,label:'Sprinkler'},{...fan,candidate:true}])).toEqual([]);
    expect(ceilingSymbols(source,[])).toEqual([]);
    for(const lang of ['fr','en','es'] as const){
      expect(ceilingMarkLabel('sprinkler',lang).length).toBeGreaterThan(0);
      expect(sheetPurposeNote('ceiling',lang)!.length).toBeGreaterThan(0);
      expect(sheetPurposeNote(undefined,lang)).toBeUndefined();
    }
  });

  const box=(a:number,b:number)=>[{x:a,y:a},{x:b,y:a},{x:b,y:b},{x:a,y:b}];
  const level:VolumeLevel={
    id:'active',label:'A',width:400,height:300,rooms:[],pins:[],structuralWalls:[],
    footprints:[box(10,90),box(40,60)],purpose:'ceiling',offset:{x:1,y:-2},
    ceilingMarks:[{kind:'fan',x:25,y:25},{kind:'light',x:50,y:50},{kind:'hatch',x:40,y:48},
      {kind:'sprinkler',x:92,y:35},{kind:'light',x:NaN,y:30}],
  };

  it('clips symbols to the slab, rejects holes and does not change walls, furniture or camera fitting',()=>{
    const levels=prepareVolumes([level],level.id);
    expect(levels[0].ceilingMarks).toEqual([{kind:'fan',x:26,y:17.25}]);
    expect(levels[0].walls).toHaveLength(0);
    expect(levels[0].beds).toHaveLength(0);
    const plain=prepareVolumes([{...level,purpose:undefined}],level.id);
    expect(plain[0].ceilingMarks).toBeUndefined();
    for(const yaw of [-15,40,170]){
      const camera={...initialCamera,yaw,zoom:1.75,dx:25,dy:-42};
      const project=(floors:typeof levels)=>projectVolumes(floors,camera,830,500,level.id,false)[0];
      const result=project(levels);
      expect(result.footprints).toEqual(project(plain).footprints);
      const mark=result.ceilingMarks![0];
      const [a,,b]=result.footprints[0];
      for(const k of ['x','y'] as const)expect(mark[k]).toBeCloseTo(a[k]+(b[k]-a[k])*15/80,6);
      expect(result.markers).toHaveLength(0);
    }
  });

  it('isolates levels and aligns calibrated symbols to their own drawing',()=>{
    const levels=prepareVolumes([{...level,metersPerWidth:30},{...level,id:'next',metersPerWidth:30}],level.id);
    expect(levels[0].ceilingMarks![0].x).toBeCloseTo(7.8);
    const scene=projectVolumes(levels,initialCamera,600,350,'next',true);
    expect(scene[0].ceilingMarks).toBeUndefined();
    expect(scene[1].ceilingMarks).toHaveLength(1);
    expect(prepareVolumes([{...level,footprints:undefined}],level.id)).toHaveLength(0);
  });
});
