import {describe,expect,it} from 'vitest';
import {comparePlans,forQuestion,locateWithPins,mergeFeatures,type PlanFeature,type PlanAnalysis,type PlanMemory} from '../lib/copilot/plan-intelligence';
import {planFeatureView,matchesAxisLabel} from '../lib/copilot/plan-axis-view';
import {ground,spatial} from '../vercel-app/lib/copilot-spatial';
import type {Input,Result} from '../lib/copilot/contracts';

const mark=(label:string,x=43,y=30):PlanFeature=>({id:label+'-'+x+'-'+y,kind:'symbol',label,axis:true,x,y});
const bubble:PlanFeature={kind:'symbol',id:'note',label:'7',x:52,y:72};
const room:PlanFeature={id:'bed',kind:'room',label:'BEDROOM',x:45,y:40,
  polygon:[{x:20,y:10},{x:70,y:10},{x:70,y:80},{x:20,y:80}]};
const grid=[mark('7'),mark('7.5'),mark('7′'),mark('L'),mark('L’'),mark('L.3'),mark('13'),mark('S')];
const original:PlanAnalysis={width:200,height:100,features:[room,...grid,bubble],lines:[]};
const mem:PlanMemory={version:0,revisions:[]};
const result:Result={text:'Unverified',sources:[],mode:'model',marker:{x:1,y:2}};
function ask(question:string,features=original.features,lang:Input['lang']='fr'){
  const req:Input={projectId:'s',planId:'p',task:'plan',lang,page:1,analysis:{...original,features},question};
  const page=spatial(req,mem,[]);
  return {page,answer:ground(req,page,result),ids:page.targets.map(f=>f.id)};
}
describe('Grid reference display and searches',()=>{
  it('keeps printed evidence while excluding axes from the primary list and comparison',()=>{
    const zone={...room,id:'zone',candidate:true as const};
    const view=planFeatureView([...original.features,zone]);
    expect(view.main).toEqual([room,bubble,zone]);
    expect(view.axes).toHaveLength(grid.length);
    expect(view.axes.map(a=>a.label).indexOf('13')).toBeGreaterThan(view.axes.map(a=>a.label).indexOf('7.5'));
    expect(comparePlans(original.features,[room,bubble,mark('Z')])).toEqual({common:2,added:[],removed:[],moved:[]});
    expect(comparePlans(grid,[bubble])).toEqual({common:0,added:[bubble],removed:[],moved:[]});
    expect(forQuestion(original)?.features).toEqual([room,...grid,bubble]);
  });
  it('keeps callouts, room links and confirmed grid markers distinct on overlapping drawings',()=>{
    const {features,pinRooms}=locateWithPins(original,mem,[{x:42,y:40,number:9,title:'repair',status:'open'}]);
    expect(pinRooms[0].room?.id).toBe(room.id);
    expect(features.filter(f=>f.axis).some(f=>f.room||f.pins.length)).toBe(false);
    expect(features.find(f=>f.id==='note')?.room).toBe(room.label);
    const reviewed={...grid[0],axis:undefined};
    expect(mergeFeatures(grid,[{feature:reviewed,action:'confirm'}])[0]).toMatchObject({confirmed:true,axis:true});
    expect(mergeFeatures(grid,[{feature:{...reviewed,kind:'room'},action:'correct'}])[0].axis).toBeUndefined();
  });
  it('matches exact decimals, primes, and prefixed codes without substring collisions',()=>{
    expect(matchesAxisLabel('17','7')).toBe(false);
    expect(matchesAxisLabel('7.5','7')).toBe(false);
    expect(matchesAxisLabel('7.5','Axe 7,5')).toBe(true);
    expect(matchesAxisLabel('L′',"grid line L'")).toBe(true);
    expect(matchesAxisLabel('L’','eje L')).toBe(false);
    expect(matchesAxisLabel('L.3','L,3')).toBe(true);
  });
  it('resolves only the requested class, even with a shared ordinal or an absent callout',()=>{
    expect(ask('Où est la bulle 7 ?').ids).toEqual(['note']);
    expect(ask('Où est la bulle 7 ?',grid).answer.marker).toBeUndefined();
    expect(ask('Où est la bulle 7 ?',grid).answer.reliability).not.toBe('anchored');
    expect(ask('Où est l’axe 7 ?').ids).toEqual([grid[0].id]);
    expect(ask('Où est l’axe 7,5 ?').ids).toEqual([grid[1].id]);
    expect(ask("Where is grid line 7'?",grid,'en').ids).toEqual([grid[2].id]);
    expect(ask("¿Dónde está el eje L′?",grid,'es').ids).toEqual([grid[4].id]);
    expect(ask('Où est le repère d’axe L,3 ?').ids).toEqual([grid[5].id]);
    expect(ask('Où est l’axe 13 ?', [bubble]).ids).toEqual([]);
  });
  it('distinguishes French count questions from an explicit Y identifier',()=>{
    const y=mark('Y'),sheet=[...original.features,y];
    for(const phrase of ['y a-t-il','y a‑t‑il','y a t il']){
      const {answer,ids}=ask('Combien d’axes '+phrase+' sur ce plan ?',sheet);
      expect(ids).toEqual([...grid,y].map(f=>f.id));
      expect(answer.text).toContain('Repères d’axes · 9');
      expect(ask('Combien de bulles '+phrase+' ?',sheet).answer.text).toBe('Bulles repérées · 7 × 1');
    }
    expect(ask('Où est l’axe Y ?',sheet).ids).toEqual([y.id]);
    expect(ask('Combien d’axes Y y a-t-il ?',sheet).ids).toEqual([y.id]);
    expect(ask('Combien de bulles 7 y a-t-il ?',sheet).ids).toEqual(['note']);
  });
  it('never silently targets one endpoint of a repeated, missing, or multiple reference',()=>{
    expect(ask('Où sont les axes 7 et L ?').ids).toEqual([grid[0].id,grid[3].id]);
    expect(ask('Où sont les axes 7 et L ?').answer.marker).toBeUndefined();
    expect(ask('Où sont les axes 7 et 24 ?').answer.marker).toBeUndefined();
    expect(ask('Où est la bulle 7 et l’axe 7 ?').answer.marker).toBeUndefined();
    const sheet=[...grid,mark('7',90)];
    expect(ask('Où est l’axe 7 ?',sheet).answer.marker).toBeUndefined();
    const {page,answer}=ask('Combien d’axes ?',sheet);
    expect(answer.text).toContain('Repères d’axes · 9');
    expect(answer.text).toContain('Libellés distincts · 8');
    expect(page.geometry.verifiedCalloutsExcludingLegend).toBeUndefined();
    expect(ask('Combien de bulles ?').page.tally).toEqual({'7':1});
  });
});
