import { describe,expect,it } from 'vitest';
import type { Input,Lang,Source } from '../lib/copilot/contracts';
import type { PlanFeature,PlanMemory } from '../lib/copilot/plan-intelligence';
import { roomCount,roomRegister } from '../vercel-app/lib/copilot-rooms';

const source:Source={kind:'plan',id:'example',label:'Example'};
const cases=[
  {lang:'en',names:['Bedroom','Bathroom','Corridor','Kitchen','Terrace','Machine room'],
    rooms:'How many rooms are on this plan?',beds:'How many bedrooms are on this plan?',
    inside:/\b5\b[^0-9.]{0,40}(?:rooms|spaces)/i,outside:/outdoor|exterior|outside|terrace/i,
    bedroom:/\b1\b[^0-9.]{0,25}bedroom\b/i},
  {lang:'fr',names:['Chambre','Salle de bains','Couloir','Cuisine','Terrasse','Local technique'],
    rooms:'Combien de pièces sur ce plan ?',beds:'Combien de chambres sur ce plan ?',
    inside:/\b5\b[^0-9.]{0,40}(?:pièces|espaces|locaux)/i,outside:/extérieur|terrasse/i,
    bedroom:/\b1\b[^0-9.]{0,25}chambre\b/i},
  {lang:'es',names:['Dormitorio','Baño','Pasillo','Cocina','Terraza','Sala de máquinas'],
    rooms:'¿Cuántos cuartos hay en este plano?',beds:'¿Cuántos dormitorios hay en este plano?',
    inside:/\b5\b[^0-9.]{0,40}(?:cuartos|espacios|estancias|locales)/i,outside:/exterior|terraza/i,
    bedroom:/\b1\b[^0-9.]{0,25}(?:habitación|dormitorio)\b/i},
] as const;
const uses={bedroom:1,wet:1,circulation:1,living:1,technical:1,exterior:1,unknown:0};
const identifiers=['61','62','63','64','66'];
const feature=(label:string,id=label):PlanFeature=>({id,label,kind:'room',x:10,y:15});
function features(names:readonly string[]=cases[0].names){
  return names.map((name,i)=>({...feature(name+' '+(61+i)),x:10+i*12}));
}
function ask(items:PlanFeature[],question:string=cases[0].rooms,lang:Lang='en',revisions:PlanMemory['revisions']=[]){
  const input:Input={lang,question,task:'plan',projectId:'demo',planId:source.id,page:3,
    analysis:{width:1000,height:1000,features:items,lines:[]}};
  const register=roomRegister(input,{version:revisions.length,revisions});
  return {register,answer:roomCount(input,register,source)};
}

describe('Numbered rooms by use on a mixed floor plan',()=>{
  it.each(cases)('separates indoor spaces, exteriors and bedrooms in $lang',example=>{
    const items=features(example.names).reverse();
    const {register,answer}=ask(items,example.rooms,example.lang);
    expect(register).toMatchObject({page:3,numberedRooms:5,numberedBedrooms:1,identifiers});
    expect(register?.uses).toStrictEqual(uses);
    expect(answer?.text).toMatch(example.inside);
    expect([answer?.text,answer?.warning].join(' ')).toMatch(example.outside);
    expect(answer?.sources).toEqual([{...source,page:3}]);
    const bedrooms=ask(items,example.beds,example.lang);
    expect(bedrooms.answer?.text).toMatch(example.bedroom);
    expect(bedrooms.answer?.text).not.toMatch(/\b(?:62|63|64|65|66)\b/);
    expect(bedrooms.answer?.sources).toEqual([{...source,page:3}]);
  });

  it('counts a repeated interior or exterior code only once, regardless of feature ID',()=>{
    const items=features();
    const copies=items.map(f=>({...f,id:'copy-'+f.id,y:60}));
    const {register}=ask([...copies,...items]);
    expect(register).toMatchObject({identifiers,numberedRooms:5,numberedBedrooms:1});
    expect(register?.uses).toStrictEqual(uses);
  });

  it('classifies a multilingual drawing independently of the response language',()=>{
    const items=features(['Bedroom','Baño','Couloir','Kitchen','Terraza','Local technique']);
    const french=cases[1];
    const {register,answer}=ask(items,french.rooms,'fr');
    expect(register?.uses).toStrictEqual(uses);
    expect(answer?.text).toMatch(french.inside);
    expect(ask(items,french.beds,'fr').answer?.text).toMatch(french.bedroom);
  });

  it('removes rejected labels from the totals and the breakdown',()=>{
    const items=features();
    const {register}=ask(items,undefined,'en',[{action:'reject',feature:items[1]}]);
    expect(register).toMatchObject({identifiers:['61','63','64','66'],numberedRooms:4,numberedBedrooms:1});
    expect(register?.uses).toStrictEqual({...uses,wet:0});
  });

  it('excludes reference overlays, grid axes, non-room features and unconfirmed guesses',()=>{
    const {register}=ask([...features(),
      {...feature('Bedroom 71'),reference:'other-drawing'},
      {...feature('Bathroom 72'),axis:true},
      {...feature('Kitchen 73'),kind:'symbol',axis:true},
      {...feature('Corridor 74'),kind:'label'},
      {...feature('Bedroom 75'),inferred:true},
      {...feature('Machine room 76'),candidate:true},
      {...feature('Terrace 77'),learned:true}]);
    expect(register).toMatchObject({identifiers,numberedRooms:5,numberedBedrooms:1});
    expect(register?.uses).toStrictEqual(uses);
  });

  it('does not silently add an unidentified space to the numbered interior total',()=>{
    const {register,answer}=ask([...features(),feature('XYZ 67')]);
    expect(register).toMatchObject({identifiers,numberedRooms:5,numberedBedrooms:1});
    expect(answer?.text).toMatch(cases[0].inside);
    expect(ask([feature('XYZ 67')]).register?.numberedRooms??0).toBe(0);
  });
});

describe('Conservative interpretation of mixed-use tags',()=>{
  it('does not present a partial use register as exhaustive',()=>{
    const result=ask([...features(),feature('XYZ 88')]).answer;
    expect(result?.text).toContain('at least 5');
    expect(result?.warning).toContain('Partial');
  });
  it('never counts a grid bubble or a dimension as another space',()=>{
    const extra=['AXIS KITCHEN 78','WC 6 × 3','COULOIR 3,42','CORRIDOR 32 M2'];
    expect(ask([...features(),...extra.map(label=>feature(label))]).register?.identifiers).toEqual(identifiers);
  });
  it('does not convert an outdoor shower into an enclosed bathroom',()=>{
    const r=ask([...features(),feature('OUTDOOR SHOWER 92')]).register;
    expect(r?.uses).toMatchObject({wet:1,exterior:2});
    expect(r?.numberedRooms).toBe(5);
  });
  it('reconciles an overview and a sub-code before adding sanitary spaces',async()=>{
    const {buildingInventory}=await import('../vercel-app/lib/copilot-building');
    const plans=['430','Layout'].map((name,i)=>({name,id:'unit'+i,building:'Jade',level:'L1'}));
    const input:Input={projectId:'demo',task:'chat',lang:'en',question:'How many rooms in Jade?'};
    const db={plans,reserves:[],tasks:[],visits:[],companies:[],documents:[],lots:[],
      site:{id:'demo',name:'Test',buildings:[{name:'Jade',levels:[{name:'L1'}]}]}};
    const result=await buildingInventory(input,db,undefined,async row=>({
      input:{...input,task:'plan' as const,planId:row.id,page:1,analysis:{width:800,height:600,lines:[],
        features:row.id==='unit0'?[feature('Bedroom 430-01'),feature('Bathroom 430-02'),feature('Terrace 430-03')]:[feature('Bedroom 430')]}},
      source:{kind:'plan' as const,id:row.id,label:row.name,page:1},memory:{version:0,revisions:[]},
    }),new AbortController().signal);
    expect(result?.text).toContain('2 numbered rooms');
    expect(result?.text).toContain('430-02');
    expect(result?.text).not.toContain('430-01');
    expect(result?.text).not.toContain('430-03');
  });
});

describe('Suite labels are not sleeping room counts',()=>{
  it.each(['Junior suite B-200','Suite présidentielle B-200','B-200 – Suite de lujo'])('flags %s for review',label=>{
    const f=feature(label);
    const {register,answer}=ask([f,{...f,id:'copy'}],cases[1].beds,'fr');
    expect(register?.suites).toEqual(['B-200']);
    expect(answer?.text).toContain('Aucun décompte fiable');
    expect(answer?.text).toContain('B-200');
    expect(answer?.warning).toBeTruthy();
    expect(answer?.sources).toEqual([{...source,page:3}]);
  });
  it('reports the supported bedrooms separately even with multiple suite labels',()=>{
    const {register,answer}=ask([feature('Bedroom 330'),feature('Suite 332'),feature('Executive Suite 333'),
      feature('Suite Entry Hall 341'),{...feature('Suite 349'),reference:'overlay'}],cases[0].beds);
    expect(register?.suites).toEqual(['332','333']);
    expect(answer?.text).toContain('1 numbered bedroom');
    expect(answer?.text).toContain('332, 333');
  });
  it('warns about a suite-only page in the building without hiding the other floor',async()=>{
    const {buildingInventory}=await import('../vercel-app/lib/copilot-building');
    const plans=['North','South'].map((name,i)=>({name,id:'unit'+i,building:'Jade',level:'L1'}));
    const input:Input={projectId:'demo',task:'chat',lang:'en',question:'How many bedrooms in Jade?'};
    const db={plans,reserves:[],tasks:[],visits:[],companies:[],documents:[],lots:[],
      site:{id:'demo',name:'Test',buildings:[{name:'Jade',levels:[{name:'L1'}]}]}};
    const result=await buildingInventory(input,db,undefined,async row=>({
      input:{...input,task:'plan' as const,planId:row.id,page:1,analysis:{width:800,height:600,lines:[],
        features:[feature(row.id==='unit0'?'Suite 830':'Twin room 831')]}},
      source:{kind:'plan' as const,id:row.id,label:row.name,page:1},memory:{version:0,revisions:[]},
    }),new AbortController().signal);
    expect(result?.text).toContain('1 numbered bedroom');
    expect(result?.text).toContain('Check suite layouts');
    expect(result?.warning).toBeTruthy();
    expect(result?.sources.map(s=>s.id).sort()).toEqual(['unit0','unit1']);
  });
});
