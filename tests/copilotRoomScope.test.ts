import {describe,expect,it,vi} from 'vitest';
import {fold} from '../lib/copilot/retrieval';
import {buildingInventory} from '../vercel-app/lib/copilot-building';
import {roomFeatures,surveyText} from '../vercel-app/lib/copilot-room-features';
import {quantityRequest,scopePrediction} from '../vercel-app/lib/copilot-room-intent';
import {roomCount} from '../vercel-app/lib/copilot-rooms';
import type {Input} from '../lib/copilot/contracts';
import type {Row,Snapshot} from '../vercel-app/lib/copilot-data';
import type {SurveySheet} from '../vercel-app/lib/copilot-survey';

const plans=['Tour Nord','Tour Sud'].map((building,n)=>({
  id:'d'+n,name:'Layout',building,level:'RDC',file_type:'pdf',
}));
const db:Snapshot={
  site:{name:'Orion',buildings:plans.map(p=>({name:p.building,levels:[{name:p.level}]}))},plans,
  reserves:[],companies:[],documents:[],visits:[],tasks:[],lots:[],
};

async function run(question:string,options:{partial?:boolean;textOnly?:boolean;db?:Snapshot;previous?:string}={}){
  const source=options.db||db;
  const input:Input={task:'chat',lang:'fr',projectId:'demo',question,focus:{kind:'plan',id:plans[0].id},
    history:options.previous?[{role:'user',text:options.previous}]:undefined};
  const generate=vi.fn(async()=>({text:'',citations:[]}));
  const load=vi.fn(async(row:Row):Promise<SurveySheet>=>({
    source:{kind:'plan',id:row.id,label:row.name},memory:{version:0,revisions:[]},
    input:{task:'plan',lang:'fr',projectId:'demo',planId:row.id,page:1,pages:[{page:1,text:'Bedroom 42'}],
      analysis:options.textOnly&&row.id==='d1'?undefined:{
        width:500,height:300,partial:options.partial,lines:[],
        features:[{kind:'room',label:'Bedroom 42',x:10,y:15,id:'tag'},{kind:'room',label:'Bedroom',x:60,y:15,id:'extra'}],
      }},
  }));
  const result=await buildingInventory(input,source,source.plans[0],load,new AbortController().signal,generate);
  return {opened:load.mock.calls.map(([r])=>r.id),generate,result};
}

describe('Scope of a multilingual room count',()=>{
  it.each([
    ['Quel est le nombre global des chambres du complexe ?',true],
    ['Bedrooms in the whole building?',true],
    ['Necesito la cifra de dormitorios del conjunto',true],
    ['Combien de robinets dans les chambres de cet immeuble ?',false],
    ['What is the total cost of the bedrooms?',false],
    ['¿Cuántas tuberías hay en las habitaciones?',false],
    ['Which bedrooms can we display?',false],
    ['Liste les chambres par catégorie.',false],
  ] as const)('classifies the requested action independently of scope for %s',(q,wanted)=>{
    expect(quantityRequest(fold(q))).toBe(wanted);
  });

  it.each([
    ['Le décompte des chambres du complexe','site'],
    ['Cuántos dormitorios de este bloque','building'],
    ['How many bedrooms on this floor','local'],
    ['Bedrooms in the hotel with a terrace','filtered'],
  ])('scores %s with the generated parameters',(query,label)=>{
    const score=scopePrediction(roomFeatures(surveyText(fold(query))));
    expect(score.label).toBe(label);
    expect(score.confidence).toBeGreaterThan(0.55);
  });

  it.each([
    'Additionne les chambres de tous les bâtiments du RDC au dernier étage.',
    'Page 2 · Décompte des chambres pour Orion sans doublons.',
    'How many bedrooms in the entire development, including every storey?',
    '¿Cuántas habitaciones hay en total en el complejo?',
    'Cuenta los dormitorios de la Torre Norte y la Torre Sur.',
    'What is the combined bedroom count for North Tower and South Tower from the ground floor up to the top floor?',
    'Count bedrooms sitewide, please.',
  ])('uses the entire authorized inventory for %s',async question=>{
    const {opened,result,generate}=await run(question);
    expect(opened).toEqual(['d0','d1']);
    expect(result?.text).toContain('environ 4 chambres');
    expect(generate).toHaveBeenCalledOnce();
  });

  it.each([
    ['Combien de chambres dans cet immeuble ?', 'd0'],
    ['Page 2 · Quel est le nombre de chambres de ce bloc entier ?', 'd0'],
    ['How many bedrooms in the North Tower?', 'd0'],
    ['¿Cuántas habitaciones tiene la Torre Sur?', 'd1'],
    ['How many bedrooms across every floor of the South Tower?', 'd1'],
    ['Count all bedrooms of the southern tower.', 'd1'],
    ['How many bedrooms in this building from the ground floor right up to the top?', 'd0'],
    ['Le plan affiché concerne la Tour Nord. Combien de chambres dans la Tour Sud ?', 'd1'],
  ])('reads only the correct building for %s',async(question,id)=>{
    expect((await run(question)).opened).toEqual([id]);
  });

  it('keeps type words in a unique proper name separate from filters in the question',async()=>{
    const building='Park Single';
    const options={db:{...db,plans:[plans[0],{...plans[1],building}]}};
    const answer=await run('Combien de chambres pour Park Single ?',options);
    expect(answer.opened).toEqual(['d1']);
    expect(answer.result?.text).toContain('Park Single');
    for(const text of ['How many single bedrooms in Park Single?', 'Combien de chambres livrées pour Park Single ?',
      'Combien de chambres au RDC de Park Single ?', '¿Cuántas habitaciones dobles en Park Single?']){
      expect((await run(text,options)).opened).toEqual([]);
    }
  });

  it('asks for a building if the selected drawing has no assignment',async()=>{
    const reply=await run('Combien de chambres dans ce bâtiment ?',{
      db:{...db,plans:[{...plans[0],building:null},plans[1]]},
    });
    expect(reply.opened).toEqual([]);
    expect(reply.result?.text).toContain('Quel bâtiment');
  });

  it('distinguishes a stated target from the open plan without losing the target',async()=>{
    const options={db:{...db,plans:[plans[0],{...plans[1],building:'Orchidée'}]}};
    for(const text of [
      'Le plan ouvert est celui de la Tour Nord, mais combien de chambres pour Orchidée ?',
      'I have Tour Nord open, but how many bedrooms in Orchidée?',
      'Estoy preparando el informe de Orchidée. ¿Cuántas habitaciones tiene ese edificio?',
    ])expect((await run(text,options)).opened).toEqual(['d1']);
  });

  it('does not silently select one building when translated names collide',async()=>{
    const third={...plans[1],building:'South Tower',id:'third'};
    const reply=await run('How many bedrooms in the South Tower?',{db:{...db,plans:[...plans,third]}});
    expect(reply.opened).toEqual([]);
    expect(reply.result?.text).toContain('Quel bâtiment');
  });

  it.each([
    'Combien de chambres du chantier ont été livrées ?',
    'Combien de chambres doubles dans la Tour Nord ?',
    'Combien de détecteurs de fumée dans les chambres de ce bâtiment ?',
    'How many bedrooms in the development are waiting for an inspection?',
    'How many smoke alarms protect the rooms in this tower?',
    '¿Cuántas habitaciones de la obra tienen terraza?',
    '¿Cuántas habitaciones quedan por instalar en la Torre Sur?',
    'How many bedrooms in this building have a skylight?',
    'Combien de chambres du bâtiment ont un puits de lumière ?',
    '¿Cuántas habitaciones del edificio tienen una claraboya?',
  ])('never substitutes an unfiltered count on any sheet for %s',async question=>{
    expect((await run(question)).opened).toEqual([]);
    expect(roomCount({question,task:'plan',lang:'fr',projectId:'demo'},
      {page:1,identifiers:['42'],numberedRooms:1,numberedBedrooms:1,reviewed:false,partial:false},
      {kind:'plan',id:'d0',label:'Layout'})).toBeUndefined();
  });

  it.each([
    'Combien de chambres au premier étage de la Tour Sud ?',
    'Combien de chambres du RDC au deuxième étage sur tout le site ?',
    'How many rooms on page 2 in this building?',
    '¿Cuántas habitaciones en la planta baja de toda la obra?',
    'Combien de chambres ici ?',
    'Combien de chambres dans le bâtiment Z ?',
  ])('does not broaden %s',async question=>{
    expect((await run(question)).opened).toEqual([]);
  });

  it('does not carry a filtered count over to an unrestricted inventory',async()=>{
    const reply=await run('Et pour tout le chantier ?', {previous:'Combien de chambres équipées ?'});
    expect(reply.opened).toEqual([]);
  });

  it('omits furniture estimates throughout the same numbered-only inventory',async()=>{
    const {result}=await run('Combien de chambres numérotées uniquement sur le chantier ?');
    expect(result?.text).toContain('2 chambres numérotées');
    expect(result?.text).not.toContain('estimées');
    const building=await run('How many numbered bedrooms in this building?');
    expect(building.result?.text).toContain('RDC — 1');
  });

  it.each([{partial:true},{textOnly:true}])('does not validate a visually incomplete survey %o',async options=>{
    const {result,generate}=await run('Nombre de chambres sur le site entier ?',options);
    expect(generate).not.toHaveBeenCalled();
    expect(result?.warning).toContain('non effectuée');
    expect(result?.text).not.toContain('Total possible');
    if(options.textOnly)expect(result?.text).toContain('sans analyse graphique');
  });
});
