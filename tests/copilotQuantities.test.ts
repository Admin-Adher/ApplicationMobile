import {describe,expect,it} from 'vitest';
import type {Input,Source} from '../lib/copilot/contracts';
import type {PlanAnalysis,PlanFeature,PlanMemory} from '../lib/copilot/plan-intelligence';
import {planQuantities} from '../vercel-app/lib/copilot-quantities';

const source:Source={id:'drawing',kind:'plan',label:'Fixture',detail:''};
const memory:PlanMemory={version:0,revisions:[],metersPerWidth:20};
const rectangle=[{x:10,y:10},{x:30,y:10},{x:30,y:40},{x:10,y:40}];
const room:PlanFeature={id:'a',kind:'room',label:'Chambre 71',x:15,y:15,polygon:rectangle};
const sheet:PlanAnalysis={width:1000,height:500,features:[room],lines:[]};
const req:Input={projectId:'test-site',task:'plan',lang:'fr',planId:source.id,page:2,
  analysis:sheet,question:'Quelles sont les dimensions de la chambre 71 ?'};
const ask=(features:PlanFeature[],question=req.question)=>planQuantities({...req,analysis:{...sheet,features},question},memory,source);

describe('calibrated architectural quantities',()=>{
  it('uses the PDF aspect ratio, closes rings once and cites the correct page',()=>{
    for(const polygon of [rectangle,[...rectangle].reverse(),[...rectangle,rectangle[0]]]){
      const result=ask([{...room,polygon}]);
      expect(result.facts).toEqual({method:'calibratedContours',page:2,partial:false,
        rooms:[{room:'Chambre 71',shape:'rectangle',longSpanM:4,shortSpanM:3,areaM2:12,perimeterM:14,reviewed:false}]});
      expect(result.direct).toMatchObject({mode:'rules',reliability:'review',sources:[{...source,page:2}]});
      expect(result.direct?.text).toContain('4,00 × 3,00 m');
      expect(result.direct?.warning).toContain('sur place');
    }
  });

  it('rotates in real units, retaining the dimensions of an oblique rectangle',()=>{
    const polygon=[{x:20,y:10},{x:40,y:40},{x:34,y:56},{x:14,y:26}];
    const result=ask([{...room,polygon,x:27,y:33}]);
    expect(result.facts).toMatchObject({rooms:[{shape:'rectangle',longSpanM:5,shortSpanM:2,areaM2:10,perimeterM:14}]});
  });

  it('calculates the polygon area rather than multiplying the envelope dimensions of an L-shaped space',()=>{
    const polygon=[...rectangle.slice(0,2),{x:30,y:20},{x:20,y:20},{x:20,y:40},rectangle[3]];
    const result=ask([{...room,polygon}]);
    expect(result.facts).toMatchObject({rooms:[{shape:'irregular',longSpanM:4,shortSpanM:3,areaM2:8,perimeterM:14}]});
    expect(result.direct?.text).toContain('encombrement');
    expect(result.direct?.text).toContain('longueurs utiles');
  });

  it('uses matched same-sheet corrections and gives the latest human review precedence',()=>{
    const polygon=rectangle.map(p=>({...p,x:p.x===30?35:p.x}));
    const adjusted={...room,originalPolygon:rectangle,polygon};
    const m={...memory,references:[adjusted]};
    expect(planQuantities(req,m,source).facts).toMatchObject({rooms:[{areaM2:15,reviewed:true}]});
    expect(planQuantities(req,{...m,revisions:[{action:'correct',feature:room}]},source).facts)
      .toMatchObject({rooms:[{areaM2:12,reviewed:true}]});
    expect(planQuantities(req,{...m,revisions:[{action:'reject',feature:room}]},source)).toEqual({});
    const stale={...adjusted,label:'Chambre 78'};
    expect(planQuantities(req,{...memory,references:[stale]},source).facts).toMatchObject({rooms:[{areaM2:12,reviewed:false}]});
  });

  it('never uses another drawing, inferred names or reference overlays for measurements',()=>{
    expect(planQuantities(req,memory,{...source,page:1})).toEqual({});
    expect(planQuantities(req,memory,{...source,id:'other'})).toEqual({});
    expect(planQuantities({...req,analysis:{...sheet,features:[]}}, {...memory,references:[{...room,reference:'overlay'}]},source)).toEqual({});
    for(const patch of [{reference:'ref'},{candidate:true as const},{learned:true as const},{inferred:true as const},
      {kind:'network' as const},{label:'Chambre 71 PRIVATE_message'},{label:'Chambre 710'}]){
      expect(ask([{...room,...patch}])).toEqual({});
    }
  });

  it('declines geometry with invalid or missing calibration, page dimensions, contours or anchors',()=>{
    for(const scale of [undefined,0,-1,NaN,Infinity]){
      expect(planQuantities(req,{...memory,metersPerWidth:scale},source)).toEqual({});
    }
    for(const analysis of [undefined,{...sheet,width:0},{...sheet,height:Infinity}]){
      expect(planQuantities({...req,analysis},memory,source)).toEqual({});
    }
    for(const polygon of [undefined,[],rectangle.slice(0,2),[rectangle[0],rectangle[2],rectangle[1],rectangle[3]],
      [rectangle[0],rectangle[1],{x:19,y:10},rectangle[2],rectangle[3]],
      [...rectangle,{x:101,y:10}],[...rectangle,{x:NaN,y:10}],[...rectangle,rectangle[2]]]){
      expect(ask([{...room,polygon}])).toEqual({});
    }
    expect(ask([{...room,x:99,y:99}])).toEqual({});
  });

  it('selects only the requested room or rooms and keeps the response language',()=>{
    const other={...room,id:'b',label:'Habitación 72',x:65,polygon:rectangle.map(p=>({...p,x:p.x+50}))};
    expect(ask([room,other],'Surfaces des chambres 71 et 72 ?').direct?.text).toContain('Chambre 72');
    expect(ask([room,other],'Dimensions de la chambre ?').direct).toBeUndefined();
    expect(ask([room,other],'Périmètre des chambres 71 et 79 ?').direct).toBeUndefined();
    expect(ask([room,{...other,label:room.label}]).direct).toBeUndefined();
    expect(ask([room,other],'Dimensions de la chambre 72 ?').direct?.text).not.toContain('71');
    const analysis={...sheet,features:[other]};
    expect(planQuantities({...req,analysis,lang:'en',question:'How wide is bedroom 72?'},memory,source).direct?.text)
      .toContain('Bedroom 72');
    expect(planQuantities({...req,analysis,lang:'es',question:'¿Cuánto mide la habitación 72?'},memory,source).direct?.text)
      .toContain('Habitación 72');
  });

  it('separates room codes from page, scale, material and price numbers',()=>{
    const fixtures=[room,{...room,id:'page',label:'Chambre 2'},{...room,id:'scale',label:'Chambre 100'},
      {...room,id:'material',label:'Chambre 60'}];
    const page=ask(fixtures,'Page 2 · dimensions de la chambre 71');
    expect(page.direct?.text).toContain('Chambre 71');
    expect(page.facts?.rooms).toHaveLength(1);
    const scale=ask(fixtures,'Page 2 · surface de la chambre 71 au 1:100');
    expect(scale.facts?.rooms).toHaveLength(1);
    expect(scale.facts?.rooms).toMatchObject([{room:'Chambre 71'}]);
    const trade=ask(fixtures,'Page 2 · quelle quantité de carreaux de 60 × 60 cm à 100 € pour la surface de la chambre 71 ?');
    expect(trade.direct).toBeUndefined();
    expect(trade.facts?.rooms).toMatchObject([{room:'Chambre 71'}]);
    const coded=ask([{...room,id:'alpha',label:'BEDROOM A-72B'},room],'Dimensions de la chambre n° A-72B');
    expect(coded.direct?.text).toContain('A-72B');
    expect(coded.facts?.rooms).toHaveLength(1);
  });

  it('deduplicates equivalent rings but omits contradictory identifiers and geometries',()=>{
    const copy={...room,id:'copy',polygon:[...rectangle].reverse()};
    expect(ask([room,copy],'Dimensions des chambres 71 et 71').facts?.rooms).toHaveLength(1);
    expect(ask([room,{...copy,label:'Chambre 72'}],'Dimensions des chambres')).toEqual({});
    const shifted={...copy,x:65,polygon:rectangle.map(p=>({...p,x:p.x+50}))};
    expect(ask([room,shifted])).toEqual({});
  });

  it('gives bounded evidence to the assistant for trade questions and never estimates material or prices',()=>{
    const result=ask([room],'Quel prix de carrelage pour la surface de la chambre 71 ?');
    expect(result.direct).toBeUndefined();
    expect(result.facts).toMatchObject({rooms:[{areaM2:12}]});
    expect(ask([room],'Quelle est la surface des murs de la chambre 71 ?').direct).toBeUndefined();
    expect(ask([room],'Combien de chambres ?').direct).toBeUndefined();
    const many=Array.from({length:18},(_,i)=>({...room,id:'f'+i,label:'Bedroom '+(i+1),x:i*5+1.5,
      polygon:rectangle.map(p=>({...p,x:p.x/10+i*5}))}));
    const batch=ask(many,'Dimensions des chambres ?');
    expect(batch.facts?.rooms).toHaveLength(12);
    expect(batch.facts?.partial).toBe(true);
    expect(batch.direct).toBeUndefined();
  });
});
