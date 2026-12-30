import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Input } from '../lib/copilot/contracts';
import type { Row, Snapshot } from '../vercel-app/lib/copilot-data';
import { siteContext, withSiteTools } from '../vercel-app/lib/copilot-site-context';

import { progressReader } from '../vercel-app/lib/copilot-site-progress';

const command=vi.hoisted(()=>vi.fn<(request:Request)=>Promise<Response>>());
vi.mock('../vercel-app/lib/plan-command-v3',()=>({readPlanProgress:command}));
const today='2026-03-15';
const input:Input={projectId:'site',question:'Bilan complet',lang:'fr',task:'chat',today};
const plan:Input={...input,focus:{kind:'plan',id:'p'},question:'Ce plan a combien de pièces ?'};
const row={id:'a',organization_id:'org',chantier_id:'site'};
const data=():Snapshot=>({
  site:{id:'site',name:'PRIVATE_site'},
  reserves:Array.from({length:113},(_,n)=>({id:'r'+n,title:'PRIVATE_reserve',plan_id:'p',priority:'medium',
    status:n===112?'verification':'open',deadline:'2026-03-14'})),
  visits:[],tasks:[],companies:[],lots:[],documents:[],
  plans:[{id:'p',name:'PRIVATE_label',file_type:'pdf'},{id:'other',name:'PRIVATE_label',file_type:'pdf'}],
});

type Reply={data:Row[];count:number|null;error?:string};
function makeScope(reply:(table:string,start:number,end:number)=>Reply,progress?:Row){
  const calls:{table:string;query:Record<string,string>;fields:string;start:number;end:number}[]=[];
  const from=vi.fn((table:string)=>{
    const call={table,query:{} as Record<string,string>,fields:'',start:0,end:0};
    calls.push(call);
    return {
      select(fields:string){call.fields=fields;return this;},
      eq(key:string,value:string){call.query[key]=value;return this;},
      is(){return this;},or(){return this;},order(){return this;},
      range(start:number,end:number){call.start=start;call.end=end;return this;},
      abortSignal(signal:AbortSignal){
        expect(signal.aborted).toBe(false);
        const result=reply(table,call.start,call.end);
        return {...result,maybeSingle:()=>({...result,data:result.data[0]})};
      },
    };
  });
  const rpc=vi.fn(()=>({abortSignal:()=>({data:progress,error:null})}));
  const scope={user:{from,rpc} as unknown as Parameters<typeof withSiteTools>[0]['user'],org:'org',projectId:'site',enabled:true};
  return {calls,from,rpc,scope};
}

describe('copilot scoped project facts',()=>{
  it('counts all linked reserves separately from observations and the illustrative source list',async()=>{
    const d=data();
    d.reserves.push({plan_id:'p',kind:'observation'},{plan_id:'p',status:'closed'},
      {plan_id:'other',status:'waiting'},{plan_id:'other',status:'PRIVATE_status'});
    const {scope,from}=makeScope(()=>({data:[],count:0}));
    const facts=siteContext(await withSiteTools(scope,plan,d),plan,today);
    expect(from).not.toHaveBeenCalled();
    expect(facts).toMatchObject({siteFacts:{scope:'selectedPlan',observations:1,reserves:114,
      activeIncludingVerification:113,overdueExcludingVerification:112,
      reserveStatus:{open:112,verification:1,closed:1,waiting:0}}});
    expect(JSON.stringify(facts)).not.toContain('PRIVATE');
    expect(siteContext(d,{...plan,focus:{kind:'plan',id:'unknown'}},today)).toEqual({});
    expect(siteContext(d,{...plan,projectId:'another'},today)).toEqual({});
    expect(siteContext(d,{...input,focus:{kind:'reserve',id:'r9'}},today)).toEqual({});
  });

  it('matches a named contractor, including tasks and closed records, without conflating duplicate names',()=>{
    const d=data();
    d.companies=[{id:'c',name:'Équipe Alpha'}];
    d.reserves.push({status:'closed',company:'equipe Alpha'},{status:'open',companies:['c','c']});
    d.tasks.push({status:'in_progress',company:'Équipe Alpha',deadline:'2026-03-10'});
    d.documents.push({type:'technical'},{type:'PRIVATE_invalid'});
    const q={...input,question:'Quel bilan pour equipe alpha ?'};
    const general=siteContext(d,q,today);
    expect(general).toMatchObject({siteFacts:{reserves:115,documentTypes:{technical:1,other:1},
      filtered:{scope:'namedCompany',reserves:2,overdueTasks:1,reserveStatus:{closed:1,open:1}}}});
    expect(JSON.stringify(general)).not.toContain('PRIVATE');
    d.companies.push({id:'same',name:'Equipe Alpha'});
    expect(siteContext(d,q,today).siteFacts).not.toMatchObject({filtered:expect.anything()});
    const focus:Input={...q,focus:{kind:'company',id:'c'}};
    expect(siteContext(d,focus,today)).toMatchObject({siteFacts:{matching:'idOnly',reserves:1,tasks:0}});
  });

  it('reads only the requested table with caller, organization and site filters on every page',async()=>{
    const reports=Array.from({length:504},(_,n)=>({...row,id:'PRIVATE_'+n,day:today,decisions:['PRIVATE_decision'],
      actions:[{status:n===503?'pending':'done',deadline:'2026-03-01',responsible:'PRIVATE_person'}]}));
    const {scope,calls}=makeScope((_,start,end)=>({data:reports.slice(start,end+1),count:reports.length}));
    const q={...input,question:'Quelles actions des comptes rendus de réunion sont en retard ?'};
    const d=await withSiteTools(scope,q,data());
    expect(calls.map(c=>c.start)).toEqual([0,500]);
    for(const c of calls){
      expect(c.table).toBe('project_meeting_reports');
      expect(c.query).toEqual({organization_id:'org',chantier_id:'site'});
      expect(c.fields).not.toMatch(/author|participant|location|notes|redactedBy|\*/);
    }
    const result=siteContext(d,q,today);
    expect(result).toMatchObject({siteFacts:{operations:{meetingReports:{reports:504,decisions:504,
      actionStatus:{pending:1,done:503},overduePending:1}}}});
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('limits optional reads and never treats failed, truncated, duplicate or unscoped pages as a valid count',async()=>{
    for(const result of [
      {data:[row],count:null},{data:[],count:0,error:'PRIVATE_error'},{data:[],count:1},
      {data:[row],count:5001},{data:[row,row],count:2},{data:[{...row,organization_id:'other'}],count:1},
      {data:[{...row,chantier_id:'other'}],count:1},
    ]){
      const {scope}=makeScope(()=>result);
      const d=await withSiteTools(scope,{...input,question:'Incidents ?'},data());
      expect(d.siteTools).toEqual({incidents:{availability:'unavailable'}});
    }
    const {scope,from}=makeScope(()=>({data:[],count:0}));
    await withSiteTools({...scope,enabled:false},input,data());
    await withSiteTools({...scope,projectId:'other'},input,data());
    await withSiteTools(scope,{...input,task:'catalog'},data());
    await withSiteTools(scope,{...input,focus:{kind:'visit',id:'v'}},data());
    expect(from).not.toHaveBeenCalled();
  });

  it('combines multiple small summaries and never double counts a repeated daily headcount',async()=>{
    const {scope}=makeScope(table=>{
      const records:Record<string,Row[]>={
        journal_entries:[{entry_date:today,worker_count:4},{entry_date:today,worker_count:4}],
        checklists:[{items:[{checked:true},{done:false},{done:true,note:'PRIVATE'}]}],
        incidents:[{status:'investigating',severity:'critical'},{status:'PRIVATE_status',severity:'PRIVATE_severity'}],
        oprs:[{status:'signed'}],project_meeting_reports:[],
      };
      return {data:records[table].map((r,n)=>({...row,...r,id:String(n)})),count:records[table].length};
    });
    const result=siteContext(await withSiteTools(scope,input,data()),input,today);
    expect(result).toMatchObject({siteFacts:{operations:{
      journal:{days:1,workersToday:'unknown'},checks:{items:3,checked:2,unchecked:1},
      incidents:{status:{investigating:1,other:1},severity:{critical:1,other:1}},
      handovers:{oprs:1,status:{signed:1}},meetingReports:{reports:0},
    }}});
    expect(JSON.stringify(result).length).toBeLessThan(5000);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('obtains progress only from the current authorized PDF and never sends its URI, prices or markup',async()=>{
    const q={...plan,question:'Avancement des gaines ?'};
    const pdf={...row,id:'p',uri:'btmedia://PRIVATE_asset'};
    const progress={calibrations:{},billed:{},elements:[{id:'PRIVATE_id',docId:'p',page:1,name:'PRIVATE_element',
      price:123456,lotId:'["PRIVATE",null]',kind:'point',status:'installed',points:[{x:987,y:123}]}]};
    const {scope,calls,rpc}=makeScope(()=>({data:[pdf],count:1}),progress);
    const facts=siteContext(await withSiteTools(scope,q,data()),q,today);
    expect(calls[0].query).toEqual({organization_id:'org',chantier_id:'site',id:'p',file_type:'pdf'});
    expect(rpc).toHaveBeenCalledWith('read_plan_progress',{p_plan_id:'p',p_source_ref:pdf.uri});
    expect(facts).toMatchObject({siteFacts:{progress:{trackedElements:1,status:{installed:1}}}});
    expect(JSON.stringify(facts)).not.toMatch(/PRIVATE|123456|987/);
    const other=makeScope(()=>({data:[{...pdf,id:'other'}],count:1}),progress);
    expect((await withSiteTools(other.scope,q,data())).siteTools).toEqual({progress:{availability:'unavailable'}});
    expect(other.rpc).not.toHaveBeenCalled();
  });
});

describe('copilot D1 plan progress via the private read-only command',()=>{
  const question={...plan,question:'Avancement du plan ?'};
  const asset='00000000-0000-0000-0000-000000000001';
  const pdf={...row,id:'p',uri:'btmedia://'+asset};
  const document={calibrations:{},billed:{},elements:[{id:'element',docId:'p',page:1,name:'PRIVATE_element',
    lotId:'["PRIVATE",null]',kind:'point',status:'checked',points:[{x:987,y:123}]}]};
  const response={actor:'actor',org:'org',site:'site',plan:'p',sourceRef:pdf.uri,document};
  const read=(signal?:AbortSignal)=>{
    const incoming=new Request('https://fixture.invalid/api/copilot',{signal,headers:{
      'x-buildtrack-client':'android','x-buildtrack-media-protocol':'1','x-buildtrack-build':'27',
      'cookie':'PRIVATE_cookie','x-forwarded-host':'PRIVATE_host',
    }});
    return progressReader(incoming,{token:'fixture',authority:{userId:'actor',organizationId:'org'}} as
      Parameters<typeof progressReader>[1],'site');
  };
  beforeEach(()=>{
    vi.stubGlobal('fetch',vi.fn(()=>{throw Error('Network forbidden');}));
    vi.stubEnv('PLAN_READER_V3_ORG','org');
    vi.stubEnv('PLAN_READER_V3_SITE','site');
    vi.stubEnv('PLAN_WRITES_V3_MODE','active');
    command.mockReset();
  });
  afterEach(()=>{
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it('uses the authorized document and original client policy only, and rejects a replaced PDF',async()=>{
    command.mockResolvedValue(Response.json(response));
    const {scope,rpc}=makeScope(()=>({data:[pdf],count:1}));
    const d=await withSiteTools({...scope,readProgressV3:read()},question,data());
    expect(rpc).not.toHaveBeenCalled();
    expect(command).toHaveBeenCalledOnce();
    const [request]=command.mock.calls[0];
    expect(request.headers.get('authorization')).toBe('Bearer fixture');
    expect(request.headers.get('x-buildtrack-client')).toBe('android');
    expect(request.headers.get('x-buildtrack-media-protocol')).toBe('1');
    expect(request.headers.get('x-buildtrack-build')).toBe('27');
    expect(request.headers.has('cookie')).toBe(false);
    expect(request.headers.has('x-forwarded-host')).toBe(false);
    expect(await request.json()).toEqual({plan:'p',sourceRef:pdf.uri});
    const result=siteContext(d,{...question,assetId:asset},today);
    expect(result).toMatchObject({siteFacts:{progress:{trackedElements:1,status:{checked:1},blockers:'unavailable'}}});
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|00000000|btmedia|987/);
    expect(siteContext(d,{...question,assetId:'changed'},today))
      .toMatchObject({siteFacts:{progress:{availability:'unavailable'}}});
  });
  it('never retries stale SQL on denial, mismatched actor, scope, source, markup, price, or incomplete configuration',async()=>{
    const {scope,rpc}=makeScope(()=>({data:[pdf],count:1}));
    const active={...scope,readProgressV3:read()};
    const unavailable={progress:{availability:'unavailable'}};
    for(const delta of [{actor:'other'},{org:'other'},{site:'other'},{sourceRef:'other'},{plan:'other'},
      {document:{...document,elements:[{...document.elements[0],docId:'other'}]}},
      {document:{...document,elements:[{...document.elements[0],price:350}]}}]){
      command.mockResolvedValueOnce(Response.json({...response,...delta}));
      expect((await withSiteTools(active,question,data())).siteTools).toEqual(unavailable);
    }
    command.mockResolvedValueOnce(new Response(null,{status:403}));
    expect((await withSiteTools(active,question,data())).siteTools).toEqual(unavailable);
    expect((await withSiteTools(scope,question,data())).siteTools).toEqual(unavailable);
    expect(command).toHaveBeenCalledTimes(8);
    vi.stubEnv('PLAN_READER_V3_SITE','other');
    expect((await withSiteTools(active,question,data())).siteTools).toEqual(unavailable);
    expect(command).toHaveBeenCalledTimes(8);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('stops waiting for an interrupted session and rejects non-registry references before dispatch',async()=>{
    const controller=new AbortController();
    const {scope,rpc}=makeScope(()=>({data:[pdf],count:1}));
    command.mockImplementationOnce(()=>{controller.abort();return new Promise(()=>{});});
    const interrupted=await withSiteTools({...scope,readProgressV3:read(controller.signal)},question,data());
    expect(interrupted.siteTools).toEqual({progress:{availability:'unavailable'}});
    const other=makeScope(()=>({data:[{...pdf,uri:'https://fixture.invalid/untrusted'}],count:1}));
    const rejected=await withSiteTools({...other.scope,readProgressV3:read()},question,data());
    expect(rejected.siteTools).toEqual({progress:{availability:'unavailable'}});
    expect(command).toHaveBeenCalledOnce();
    expect(rpc).not.toHaveBeenCalled();
    expect(other.rpc).not.toHaveBeenCalled();
  });
});
