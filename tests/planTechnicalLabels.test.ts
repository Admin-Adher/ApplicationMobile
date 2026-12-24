import {describe,expect,it} from 'vitest';
import {extractPlan} from '../lib/copilot/plan-extract';
import {matchesPlanFeature,type PlanFeature} from '../lib/copilot/plan-intelligence';
import {technicalSelection} from '../lib/copilot/plan-technical-labels';

const view={width:1000,height:750,scale:1,transform:[1,0,0,1,0,0]};
const label=(str:string,x:number,y:number,width=40)=>({str,width,height:10,transform:[10,0,0,10,x,y]});
const tag=(s:string)=>extractPlan(view,[label(s,10,10)]).features[0];
describe('Printed technical annotations',()=>{
  it('distinguishes a qualified utility from an equipment number, an acronym or a room',()=>{
    for(const text of ['EF DN25','DN 80 EU','ECS Ø32','DN25 HWS','AFS 15 mm','CABLE 3G2.5 mm²','CHEMIN DE CABLES 300x80','GAINE TECHNIQUE GT02']){
      expect(tag(text),text).toMatchObject({kind:'network',label:text});
      expect(tag(text)?.polygon).toBeUndefined();
    }
    for(const text of ['EF-1','CCTV-3','VANNE V09','BOMBA-2','TABLEAU ÉLECTRIQUE-7','FIRE DAMPER-4','RIA-04'])
      expect(tag(text),text).toMatchObject({kind:'equipment',label:text});
    for(const text of ['EV','EF','ECS','T','Ø','AP 50x50','1. SEE NOTES','Refer to electrical panel','Tubería a instalar','A-200⌀-80'])
      expect(tag(text),text).toBeUndefined();
    expect(tag('Bathroom 11')).toMatchObject({kind:'room'});
  });
  it('keeps compact architectural AC codes searchable without assuming air conditioning',()=>{
    const read=(other:string)=>extractPlan(view,[label('AC24',20,30),label(other,280,300)]).features[0];
    const raw=read('PLANTA DE MOBILIARIO');
    expect(raw).toMatchObject({kind:'label',label:'AC24'});
    expect(read('COORDINAR EQUIPO DE AIRE ACONDICIONADO').kind).toBe('label');
    for(const text of ['FCU-6','HVAC - FLOOR 2','300x150 SA'])
      expect(read(text)).toMatchObject({id:raw.id,kind:'equipment',label:'AC24'});
    expect(tag('ACU-3')).toMatchObject({kind:'equipment'});
  });
  it('suppresses technical schedule rows, duplicates, clipped tags and cross-row joins',()=>{
    const split=[label('A-100',10,170,24),label('⌀',35,170,6),label('-80',41,170,14)];
    const base=[label('LEGEND',30,100),label('PUMP-4',25,125),label('CCTV-7',700,700),label('CCTV-7',700,700)];
    const list=extractPlan(view,[...base,...split]).features;
    expect(list.filter(f=>f.kind==='equipment').map(f=>f.label)).toEqual(['CCTV-7']);
    const context=[label('400x200 SA',10,350),label('200Ø OA',10,450)];
    const items=extractPlan(view,[...context,...split,...split,label('AP 300x300',500,230),label('ACCESS PANEL',500,330)]).features;
    expect(items.filter(f=>f.kind==='equipment').map(f=>f.label)).toEqual(['ACCESS PANEL','A-100⌀-80','AP 300x300']);
    expect(extractPlan(view,[...context,...split.slice(0,2),label('-80',41,210)]).features).toHaveLength(2);
  });
  it('matches legend descriptions without losing subtypes or inventing a unique item',()=>{
    const entries=['Luminaire','Luminaire suspendu','Capteur de présence','Grille de reprise CVC',
      'Détecteur de fumée ou alarme incendie','AP 300x300','Trappe de visite','900x600 ACCESS PANEL']
      .map(label=>({kind:'equipment',label}));
    const find=(text:string)=>technicalSelection(text,entries);
    expect(find('Luminaires')).toEqual(entries.slice(0,2));
    expect(find('Luminaires suspendus')).toEqual([entries[1]]);
    expect(find('sensores de ocupación')).toEqual([entries[2]]);
    const control=[{kind:'equipment',label:'Module de capteurs'}];
    for(const q of ['Módulo de sensores','sensor modules','module de capteurs'])expect(technicalSelection(q,control)).toEqual(control);
    expect(find('return air grilles')).toEqual([entries[3]]);
    for(const text of ['smoke detector','alarme incendie'])expect(find(text)).toEqual([entries[4]]);
    expect(find('trappes de visite')).toEqual(entries.slice(5));
  });
  it('looks up exact dimensions, system and shaft numbers and retains ambiguity',()=>{
    const names=['400x200 SA','450x200 SA','400×200 RA','200Ø EA','DN 200 EU','200ø OA','200ø OA'];
    const entries=names.map(label=>({kind:'network',label}));
    const find=(question:string)=>technicalSelection(question,entries)?.map(f=>f.label);
    for(const q of ['Where is duct 400 × 200 mm SA?','Où est la gaine de soufflage 400 x 200 ?', 'conducto 400x200 S/A'])
      expect(find(q)).toEqual(['400x200 SA']);
    expect(find('400×200')).toHaveLength(2);
    expect(find('Ø 200 OA')).toHaveLength(2);
    expect(find('Ø200 EA')).toEqual(['200Ø EA']);
    expect(find('DN200 EU')).toEqual(['DN 200 EU']);
    expect(find('DN 200 EV')).toEqual([]);
    expect(find('450×200 RA')).toEqual([]);
    expect(find('410 × 200 SA')).toEqual([]);
    const terminal=[{kind:'equipment',label:'B-180⌀-40'}];
    expect(technicalSelection('B-180⌀-40',terminal)).toEqual(terminal);
    expect(technicalSelection('B-180⌀-80',terminal)).toEqual([]);
    const shaft={kind:'room',label:'DUCTO 9',id:'r',x:20,y:14} as PlanFeature;
    expect(matchesPlanFeature(shaft,'fr','gaine technique 9')).toBe(true);
    expect(matchesPlanFeature(shaft,'en','shaft 10')).toBe(false);
    expect(matchesPlanFeature({...shaft,kind:'equipment',label:'Prise électrique'},'es','tomacorriente')).toBe(true);
    expect(matchesPlanFeature({...shaft,kind:'network',label:'400x200 SA'},'fr','gaine 400 × 200 SA')).toBe(true);
  });
});
