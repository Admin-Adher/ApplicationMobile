import {describe,expect,it} from 'vitest';
import type {Sheet} from '../vercel-app/lib/copilot-compare';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';
import {bedroomEvidence} from '../vercel-app/lib/copilot-bedrooms';
import {roomCount,roomRegister} from '../vercel-app/lib/copilot-rooms';

const feature=(id:string,label:string):PlanFeature=>({id,label,kind:'room',x:10,y:15});
function plan(text:string,features:PlanFeature[]=[],question='Combien de chambres sur ce plan ?'):Sheet{
  return {source:{kind:'plan',label:'Floor',id:'s'},memory:{version:0,revisions:[]},
    input:{task:'plan',projectId:'test',planId:'s',lang:'fr',question,page:2,
      pages:[{page:1,text:'Bedroom 904'},{page:2,text}],
      analysis:{width:1200,height:800,lines:[],features}}};
}
function answer({input,memory,source}:Sheet){
  return roomCount(input,roomRegister(input,memory),source);
}

describe('Room identifiers shared by one drawing and the site inventory',()=>{
  it('uses the same multilingual codes, including subspaces, suffixes and bedding ordinals',()=>{
    const s=plan('Recámara principal Z-971B · Chambre n° Z-971B · Dormitorio 8 (TWIN) 974 · Guest room #972-43 · Bedroom 972-44');
    s.input.analysis!.lines.push([10,20,'Dormitorio 8']);
    const ids=['972-43','972-44','974','Z-971B'];
    expect(roomRegister(s.input,s.memory)).toMatchObject({identifiers:ids,numberedBedrooms:4,numberedRooms:4});
    expect(bedroomEvidence(s)).toEqual({ids,suggested:0});
    expect(answer(s)?.text).toContain('4 chambres numérotées');
  });

  it.each([
    'Chambre froide 830 · COLD ROOM 831 · CHAMBRE 832 (FROIDE) · HABITACIÓN TÉCNICA 833',
    'IT ROOM 811 · ELECTRICAL ROOM #812 · MECHANICAL ROOM 813 · CUARTO ELECTROMECÁNICO 814',
    'Chambre 35 m² · Bedroom 33M2 · chambre 90,5 · Bedroom 85.25 · Chambre 20m² · Bedroom 8 ft',
    'Bedroom 80 SQ FT · Chambre 455 mm · Bedroom 6 x 4 · Chambre 43 × 55 · chambre 72 %',
  ])('does not count technical rooms or measurements (%s)',text=>{
    const s=plan(text);
    expect(roomRegister(s.input,s.memory)).toBeUndefined();
    expect(bedroomEvidence(s)).toEqual({ids:[],suggested:0});
  });

  it('keeps generic rooms separate and honors a corrected classification with the same code',()=>{
    const first=feature('a','Bedroom 722'),second=feature('b','Bedroom 723');
    const s=plan('Bedroom 722 Bedroom 723 Pièce 724 Bedroom 725',[first,second]);
    s.memory.revisions=[{action:'correct',feature:{...first,label:'Room 722'}},{action:'reject',feature:second}];
    expect(roomRegister(s.input,s.memory)).toMatchObject({identifiers:['722','724','725'],numberedBedrooms:1,reviewed:true});
    expect(bedroomEvidence(s).ids).toEqual(['725']);
    expect(answer(s)?.text).toContain('1 chambre numérotée');
    expect(answer(s)?.text).not.toContain('722');
  });

  it('rejects stale text, overlays, pins and inferred labels in both readers',()=>{
    const stale=feature('a','Bedroom Z733');
    const s=plan('Bedroom Z733',[stale,{...feature('b','Bedroom 734'),reference:'other'},
      {...feature('c','Bedroom 735'),inferred:true}]);
    s.input.analysis!.lines.push([10,15,'Bedroom Z733']);
    s.memory.revisions=[{action:'reject',feature:stale},
      {action:'link',feature:feature('d','Bedroom 736'),pin:{id:'pin',number:736,x:12,y:15}}];
    expect(roomRegister(s.input,s.memory)).toBeUndefined();
    expect(bedroomEvidence(s)).toEqual({ids:[],suggested:0});
  });

  it('distinguishes estimated enclosures from numbered rooms and leaves specific questions alone',()=>{
    const s=plan('Bedroom 818',[feature('a','Bedroom 818')]);
    s.input.analysis!.interiors=[{clue:'beds',x:50,y:50,
      polygon:[{x:40,y:40},{x:60,y:40},{x:60,y:60},{x:40,y:60}]}];
    expect(bedroomEvidence(s)).toEqual({ids:['818'],suggested:1});
    expect(answer(s)).toMatchObject({mode:'rules',text:expect.stringContaining('environ 2 chambres'),
      warning:expect.stringContaining('vérifier'),sources:[{page:2}]});
    s.input.question='Combien de chambres numérotées ?';
    expect(answer(s)?.text).toContain('1 chambre numérotée');
    for(const q of ['Combien de réserves en chambre 818 ?', 'Combien de chambres froides ?',
      'How many technical rooms?', '¿Cuántas reservas hay en las habitaciones?', 'Combien mesure cette chambre ?']){
      s.input.question=q;
      expect(answer(s)).toBeUndefined();
    }
  });

  it('limits displayed codes but keeps the full count and all identifiers for aggregation',()=>{
    const s=plan(Array.from({length:135},(_,i)=>'Bedroom '+(8100+i)).join(' '));
    expect(roomRegister(s.input,s.memory)?.identifiers).toHaveLength(100);
    expect(roomRegister(s.input,s.memory,true)?.identifiers).toEqual(bedroomEvidence(s).ids);
    expect(roomRegister(s.input,s.memory)?.numberedBedrooms).toBe(135);
  });
});
