import {describe,it,expect,vi} from 'vitest';
import {forQuestion,locate,matchesPlanFeature,suggestZones,type PlanAnalysis,type PlanFeature,type PlanMemory} from '../lib/copilot/plan-intelligence';
import {candidateZones} from '../lib/copilot/plan-zones';
import {ground,spatial} from '../vercel-app/lib/copilot-spatial';
import {planReferences} from '../vercel-app/lib/copilot-memory';
import {parseAnalysis} from '../vercel-app/lib/copilot-input';
import type {Input,Result} from '../lib/copilot/contracts';

const polygon=[{x:10,y:15},{x:30,y:15},{x:30,y:25},{x:10,y:25}];
const detail:PlanFeature={id:'ref-a',kind:'room',label:'BEDROOM 401-05',x:20,y:20,polygon,reference:'401'};
const memory:PlanMemory={version:0,revisions:[],references:[detail]};
const page:PlanAnalysis={width:800,height:500,features:[],lines:[],zones:[polygon]};
const pin={number:1,title:'Example',status:'open',x:20,y:20};
const req:Input={task:'plan',lang:'fr',projectId:'s',planId:'p',page:1,pageCount:1,
  question:'Où est la chambre 401 ?',analysis:page};
const model:Result={text:'Unverified location',mode:'model',marker:{x:1,y:1},sources:[]};

describe('Registered detail sheets and local review',()=>{
  it('distinguishes an interior point from a rounded pin next to a wall and skips automatic dimensions',()=>{
    const [f]=locate(page,{...memory,metersPerWidth:30},[pin,{...pin,number:2,x:10.4}]);
    expect(f.pins).toEqual([1]);
    expect(f.area).toBeUndefined();
    expect(f.confirmed).toBeUndefined();
    expect(matchesPlanFeature(f,'fr','chambre 401')).toBe(true);
    expect(matchesPlanFeature(f,'es','habitación 401')).toBe(true);
    expect(suggestZones(page,memory,[f],[pin],'fr')).toEqual([]);
  });
  it('keeps projected sheet attribution separate from the selected sheet and follows the requested code',()=>{
    const other={...detail,id:'ref-b',label:'BEDROOM 402-05',reference:'402',x:49};
    const m={...memory,references:[other,detail]};
    const res=ground(req,spatial(req,m,[]),model);
    expect(res).toMatchObject({marker:{x:20,y:20},reliability:'review'});
    expect(res.text).toContain('fiche 401');
    expect(res.text).not.toContain(model.text);
    const bad={...req,question:'Où est la chambre 403 ?'};
    expect(ground(bad,spatial(bad,m,[]),model).marker).toBeUndefined();
    const reviewed=locate(page,{...m,revisions:[{action:'reject',feature:detail}]},[]);
    expect(reviewed.map(f=>f.id)).toEqual(['ref-b']);
  });
  it('resolves a requested subspace inside a numbered room, including a missing detail',()=>{
    const shower={...detail,id:'shower',label:'SHOWER 401-03',x:32};
    const wc={...detail,id:'other',label:'TOILET 402-04',x:64};
    const m={...memory,references:[detail,shower,wc]};
    const find=(question:string)=>spatial({...req,question},m,[]).targets.map(f=>f.id);
    for(const text of ['Où est la douche de la chambre 401 ?', 'Where is the shower in bedroom 401?',
      'Show room 401 shower','¿Dónde está la ducha de la habitación 401?']){
      expect(find(text)).toEqual(['shower']);
    }
    expect(find('Où sont les WC de la chambre 401 ?')).toEqual([]);
    expect(find('Où est la chambre 401 ?')).toEqual(['ref-a']);
    expect(find('Show the bedroom and shower')).toHaveLength(2);
  });
  it('never promotes an unnamed zone before explicit review, strips it before questions and remembers rejections',()=>{
    const m={version:0,revisions:[]};
    expect(locate(page,m,[pin])).toEqual([]);
    expect(forQuestion(page)).not.toHaveProperty('zones');
    expect(suggestZones(page,m,[],[],'en')).toEqual([]);
    const [f]=suggestZones(page,m,[],[pin],'fr');
    expect(f).toMatchObject({candidate:true,pins:[1]});
    expect(suggestZones(page,{...m,revisions:[{action:'reject',feature:f}]},[],[pin],'es')).toEqual([]);
    const proposal:PlanFeature={...detail,candidate:true};
    expect(locate(page,{...m,references:[proposal]},[pin])).toEqual([]);
    expect(suggestZones(page,{...m,references:[proposal]},[],[pin],'en')).toHaveLength(1);
    expect(parseAnalysis({...page,features:[proposal]}).features[0]).not.toHaveProperty('reference');
  });
  it('finds an enclosed blank area and leaves open and malformed sheets alone',()=>{
    const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const view={width,height,pixels};
    for(let i=0;i<60;i++)for(const [x,y] of [[100+i,100],[100+i,159],[100,100+i]])pixels[y*width+x]=0xff000000;
    expect(candidateZones(view,[])).toEqual([]);
    for(let i=0;i<60;i++)pixels[(100+i)*width+159]=0xff000000;
    expect(candidateZones(view,[])).toHaveLength(1);
    expect(candidateZones({...view,width:8000},[])).toEqual([]);
  });
  it('recognises a decimal grid axis without silently matching the integer',()=>{
    const a={kind:'symbol' as const,id:'a',label:'7.5',axis:true as const,x:20,y:50};
    const input={...req,question:'Où est l’axe 7,5 ?',analysis:{...page,features:[a,{...a,label:'7',id:'b',x:10}]}};
    expect(spatial(input,memory,[]).targets).toMatchObject([a]);
  });
  it('requires source visibility under caller RLS for every projected feature',async()=>{
    const auth={supabase:{rpc:vi.fn(async()=>({data:[{source_plan:'a',features:[detail]},{source_plan:'hidden',features:[{id:'secret'}]}]}))}};
    const table={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),in:vi.fn().mockReturnThis(),
      is:vi.fn().mockReturnThis(),or:vi.fn().mockResolvedValue({data:[{id:'a'}]})};
    const context={user:{from:()=>table},org:'o'};
    const scope={planId:'p',projectId:'s',lang:'fr' as const,page:1,assetId:'asset'};
    expect(await planReferences(auth as never,context as never,scope)).toEqual([detail]);
    table.or.mockRejectedValueOnce(Error('offline'));
    expect(await planReferences(auth as never,context as never,scope)).toBeUndefined();
  });
});
