import {beforeEach,describe,expect,it,vi} from 'vitest';
import type {Snapshot} from '../vercel-app/lib/copilot-data';
import type {Input} from '../lib/copilot/contracts';
import {planEvidence,previewPins} from '../vercel-app/lib/copilot-plan';
import {answer} from '../vercel-app/lib/copilot-engine';
import {runModel} from '../vercel-app/lib/copilot-model';

vi.mock('../vercel-app/lib/copilot-model',async original=>({
  ...await original<typeof import('../vercel-app/lib/copilot-model')>(),runModel:vi.fn(),
}));
const model=vi.mocked(runModel);
beforeEach(()=>{model.mockReset();model.mockResolvedValue({text:'Réponse',citations:[1],marker:{x:50,y:40}});});
const input:Input={task:'plan',planId:'p',projectId:'s',lang:'fr',page:1,pageCount:1,images:['image']};
function row(n:number) {
  return {plan_id:'p',id:'issue-id-'+n,plan_number:n,plan_x:40,plan_y:20,status:'open',kind:'reserve',
    title:'Joint',description:'Reprise '+n,photos:['SECRET'],comments:['SECRET']};
}
function db(count=8):Snapshot {
  return {reserves:Array.from({length:count},(_,i)=>row(i+1)),plans:[{id:'p',name:'Plan'}],site:{name:'Site'},
    companies:[],visits:[],tasks:[],lots:[],documents:[]};
}
const ask=(question:string,data=db())=>answer({} as Parameters<typeof answer>[0],{...input,question},data,true);

describe('Issues in the drawing reader',()=>{
  it('keeps stable numbers and edges, omits missing or out-of-range locations without guessing',()=>{
    const result=previewPins([row(10),{...row(6),plan_x:100,plan_y:0},{...row(1),plan_x:null},
      {...row(2),plan_y:101},{...row(3),plan_x:NaN},{...row(4),plan_number:null},
      {...row(5),plan_id:'x'},{...row(7),kind:'observation'},{...row(8),archived_at:'x'}],'p');
    expect(result.planPins.map(p=>p.number)).toEqual([6,10]);
    expect(result.planPinsPartial).toBe(true);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
  it('keeps the first page separate from subsequent PDF sheets',()=>{
    const data=db();
    expect(planEvidence(data.reserves,{...input,pageCount:3}).planIssues.positionScope).toBe('first-page-unconfirmed');
    const page2=planEvidence(data.reserves,{...input,page:2,pageCount:3});
    expect(page2.sources.every(s=>s.positionPct===undefined)).toBe(true);
    expect(page2.planIssues).not.toHaveProperty('openByPageThird');
    expect(page2.planIssues.total).toBe(8);
    expect(page2.notice).toBeTruthy();
  });
  it('prioritizes requested numbers beyond a long shortlist and suppresses invented midpoint pins',async()=>{
    const data=db(130);
    data.reserves.push({...row(170),plan_id:'foreign',description:'OTHER_PLAN'});
    model.mockResolvedValueOnce({text:'Deux joints',citations:[2,3],marker:{x:50,y:30}});
    const result=await ask('Explique-moi les réserves 104 et 75.',data);
    const raw=model.mock.calls[0][1].context;
    const context=JSON.parse(raw);
    expect(raw.length).toBeLessThan(36000);
    expect(raw).not.toMatch(/OTHER_PLAN|issue-id-|SECRET/);
    expect(context.sources).toHaveLength(40);
    expect(context.partial).toBe(true);
    expect(context.planIssues.total).toBe(130);
    expect(context.sources[1].positionPct).toEqual({x:40,y:20});
    expect(context.sources.slice(1,3).map((s:{reserveNumber:number})=>s.reserveNumber)).toEqual([75,104]);
    expect(result.sources.map(s=>s.id)).toEqual(['issue-id-75','issue-id-104']);
    expect(result.marker).toBeUndefined();
  });
  it('computes a full distribution without closed, archived or unpositioned points',()=>{
    const list=[row(1),{...row(2),status:'closed'},{...row(4),plan_y:97},{...row(6),plan_x:null},
      {...row(7),deleted_at:'today'},{...row(9),plan_id:'other'}];
    const {planIssues}=planEvidence(list,{...input,question:'¿Dónde está la reserva 9?'});
    expect(planIssues).toMatchObject({total:4,closed:1,openIncludingVerification:3,
      missingRequestedNumbers:[9],openWithoutPosition:1,openByPageThird:{'top-center':1,'bottom-center':1}});
  });
  it.each(['Où se trouve la réserve n° 3 ?', 'Find pin #3', '¿Dónde está la reserva 3?'])('protects stored pins for %s',async question=>{
    expect((await ask(question)).marker).toBeUndefined();
  });
  it('preserves the separate AI marker for a drawing feature',async()=>{
    expect((await ask('Où est l’entrée ?')).marker).toEqual({x:50,y:40});
  });
  it('does not cite unrelated issues or confuse plan numbers with pin numbers',async()=>{
    model.mockResolvedValueOnce({text:'Réserve absente',citations:[]});
    const result=await ask('Plan 110, page 1, où est la réserve 99 ?');
    expect(result.sources.map(s=>s.kind)).toEqual(['plan']);
    expect(JSON.parse(model.mock.calls[0][1].context).planIssues.missingRequestedNumbers).toEqual([99]);
  });
});
