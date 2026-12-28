import { describe,expect,it } from 'vitest';
import type { Input,Source } from '../lib/copilot/contracts';
import type { PlanAnalysis,PlanMemory } from '../lib/copilot/plan-intelligence';
import { technicalReading } from '../vercel-app/lib/copilot-technical';

const source:Source={kind:'plan',id:'offices',label:'Example',page:2};
const question='Quelle surface pour le local S403 ?';
function sheet(count=3):PlanAnalysis{
  const analysis:PlanAnalysis={width:1000,height:1000,features:[],lines:[]};
  for(let i=0;i<count;i++){
    const x=10+20*i,code='S'+(403+i);
    analysis.features.push({kind:'room',label:'BUREAU '+code,id:'office-'+i,x,y:21});
    analysis.lines.push([x,20,'BUREAU'],[x+0.02,21,code],[x+0.04,22.2,(18+i)+' m²']);
  }
  return analysis;
}
function read(analysis:PlanAnalysis,patch:Partial<Input>={},revisions:PlanMemory['revisions']=[]){
  return technicalReading({task:'plan',projectId:'example',planId:source.id,lang:'fr',page:2,
    question,analysis,...patch},{version:revisions.length,revisions},source);
}
function noArea(result:ReturnType<typeof read>){
  expect(result.direct).toBeUndefined();
  expect(result.facts?.stackedAreas??[]).toEqual([]);
  expect(result.dimensions?.observations??[]).toEqual([]);
}

describe('Printed room areas in three centred rows',()=>{
  it.each([
    ['fr',question,'S403','18 m²',/vérifi/i],
    ['es','Área de la sala S403','S403','18 m²',/comprueba|verifi/i],
    ['en','What is the area of room S405?','S405','20 m²',/verify|check/i],
  ] as const)('uses the matching label and requests verification in %s',(lang,question,room,value,check)=>{
    const analysis=sheet();
    analysis.lines.reverse(); // PDF text order must not decide the spatial association.
    const result=read(analysis,{lang,question});
    expect(result.direct?.text).toContain(room);
    expect(result.direct?.text).toContain(value);
    expect(result.direct?.text).not.toContain('19 m²');
    expect(result.direct?.sources).toEqual([source]);
    expect(result.direct?.warning).toMatch(check);
    expect(result.facts?.stackedAreas).toEqual([{room,value}]);
    expect(result.facts?.sameLineDimensions).toEqual([]);
  });

  it('requires three distinct room codes on this sheet',()=>{
    noArea(read(sheet(1)));
    noArea(read(sheet(2)));
    const repeated=sheet();
    repeated.lines[7][2]='S404';
    repeated.features[2].label='BUREAU S404';
    noArea(read(repeated));
  });

  it('does not pool examples across pages or extract from a partial sheet',()=>{
    noArea(read(sheet(2),{pages:[{page:1,text:'BUREAU\nS405\n20 m²'}]}));
    noArea(read(sheet(),{page:1}));
    noArea(read({...sheet(),partial:true}));
  });

  it('does not convert an office into a bedroom or infer lengths from an area',()=>{
    noArea(read(sheet(),{question:'Quelle est la surface de la chambre S403 ?'}));
    noArea(read(sheet(),{question:'Quelle est la longueur du local S403 ?'}));
  });

  // Keep three other valid columns to test the target independently of the repetition threshold.
  it.each(['18','18 m','0 m²','18 × 4 m','1:18'])('rejects %s as a printed area',value=>{
    const analysis=sheet(4);
    analysis.lines[2][2]=value;
    noArea(read(analysis));
  });

  it('does not pick a code between competing neighbours in the same row',()=>{
    const analysis=sheet(4);
    analysis.lines.push([10.06,21,'S404']);
    noArea(read(analysis));
  });

  it('does not read an offset, vertically detached or inconsistently spaced value',()=>{
    for(const [x,y] of [[11,22.2],[10,25],[10,22.9]]){
      const analysis=sheet(4);
      analysis.lines[2]=[x,y,'18 m²'];
      noArea(read(analysis));
    }
  });

  it('does not borrow a distant label without the complete inscription in the text',()=>{
    const analysis=sheet(4);
    analysis.features[0].x=82;
    noArea(read(analysis));
    noArea(read(analysis,{pages:[{page:2,text:'BUREAU S403 17 m² on another view'}]}));
    const result=read(analysis,{pages:[{page:2,text:'18 m² BUREAU S403'}]});
    expect(result.direct?.text).toContain('18 m²');
  });

  it('requires a recognised room and a matching printed name',()=>{
    noArea(read({...sheet(),features:[]}));
    const analysis=sheet(4);
    analysis.features[0].kind='label';
    noArea(read(analysis));
    analysis.features[0].kind='room';
    analysis.lines[0][2]='ATELIER';
    noArea(read(analysis));
  });

  it('excludes overlays, tentative room labels and rejected or superseded features',()=>{
    for(const flags of [{reference:'overlay'},{inferred:true},{candidate:true},{learned:true}] as const){
      const analysis=sheet(4);
      Object.assign(analysis.features[0],flags);
      noArea(read(analysis));
    }
    const analysis=sheet(4),feature=analysis.features[0];
    noArea(read(analysis,{},[{action:'reject',feature}]));
    noArea(read(analysis,{},[{action:'correct',feature:{...feature,label:'BUREAU S490'}}]));
  });

  it('keeps contradictory single-line and stacked evidence separate and flags the discrepancy',()=>{
    const result=read(sheet(),{pages:[{page:2,text:'Local S403 21 m²'}]});
    expect(result.facts?.sameLineDimensions).toEqual([{room:'S403',value:'21 m²'}]);
    expect(result.facts?.stackedAreas).toEqual([{room:'S403',value:'18 m²'}]);
    expect(result.direct?.reliability).toBe('ambiguous');
    expect(result.direct?.text).toContain('18 m²');
    expect(result.direct?.text).toContain('21 m²');
  });
});
