import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,it,vi} from 'vitest';
import {planReport,protectedReport} from '../vercel-app/lib/plan-report-v3';

const holder=vi.hoisted(()=>({reader:undefined as unknown}));
vi.mock('../vercel-app/lib/plan-journal-primary-v3.mjs',()=>({primaryJournalReader:()=>holder.reader}));
vi.mock('../vercel-app/lib/server-auth',()=>({checkPrivateMediaClient:()=>({allowed:true})}));
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();holder.reader=undefined;});
const origin='https://reader.synthetic.workers.dev',app='https://app.invalid';
async function setup(fault=''){
  const source=pathToFileURL(resolve(import.meta.dirname,'../cloudflare/plan-journal-projection-v3.mjs')).href;
  const {createPlanJournalReader,buildPlanJournalManifest}=await import(source);
  const actor=randomUUID(),org=randomUUID(),site='pilot',role='conducteur',generation=randomUUID();
  const scope={org,site,epoch:randomUUID(),generation,revision:'2'};
  const user={userId:actor,organizationId:org,role,permissionsOverride:{canExport:true},membershipStatus:'active',
    email:'actor@example.invalid',companyId:null,roleVersion:2,isPlatformAdmin:false};
  const claims=Buffer.from(JSON.stringify({sub:actor,exp:Math.floor(Date.now()/1000)+400})).toString('base64url');
  const token='test.'+claims+'.test';
  const control={enabled:true,photos_private:true,documents_private:true,details:{minimum_media_protocol:1}};
  const base={organization_id:org,chantier_id:site,deleted_at:null};
  const meta={id:'p',file_type:'pdf',name:'Sheet',revision_code:'B',revision_number:2};
  const selection={id:'p',uri:'btmedia://asset',revision_number:2,uploaded_at:'2026-01-03T08:03:00Z'};
  const list=(kind:string,rows:Record<string,unknown>[])=>({query:{actor,org,site,kind},payload:JSON.stringify({
    control,data:{org,owner:actor,kind,count:rows.length,items:rows.map(r=>[r.id,'0/1/(0,1)',{...base,...r}])}})});
  const plans=list('site_plans',[{...meta,id:'old',is_latest_revision:false},{...meta,...selection}]);
  const reserves=list('reserves',[{id:'one',title:'Repair',status:'open',priority:'medium',plan_id:'p',plan_number:4,
    version:3,archived_at:null,signature:'excluded',notes:'excluded',photos:[]},
    {id:'two',version:7,archived_at:'2026-01-06',status:'closed'}]);
  const read={query:{actor,org,site,plan:'p',compare:false},payload:JSON.stringify({
    visible:{org,actor,site:{id:site,name:'Test site'},plan:selection,
      plans:[{...meta,name:fault==='catalog'?'Other':meta.name}]},
    service:{authority:{user_id:actor,organization_id:org,membership_status:'active',role,
      permissions_override:{canExport:fault!=='permissions'}},project:site,plan:'p',control}})};
  const {head,manifest}=buildPlanJournalManifest(scope,[plans,reserves,read]);
  for(const [k,v] of Object.entries({PLAN_JOURNAL_READ_MODE:'primary-v1',PLAN_JOURNAL_SYNC_MODE:'complete-v1',PLAN_JOURNAL_READ_MINIMUM:JSON.stringify(head),
    PLAN_JOURNAL_READ_PG:'stub',PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_REPORT_V3_MODE:'active',
    PLAN_REPORT_V3_NATIVE_MODE:'active',PLAN_LIVE_READS_V3_MODE:'active',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
    BUILDTRACK_PLAN_LIVE_READER_ORIGIN:origin,BUILDTRACK_PLAN_READER_ORIGIN:origin,BUILDTRACK_PLAN_SYNC_ORIGIN:origin,
    BUILDTRACK_PLAN_READER_SECRET:'4'.repeat(64),BUILDTRACK_PLAN_SYNC_SECRET:'9'.repeat(64)}))vi.stubEnv(k,v);
  const abort=new AbortController();
  let rendered=false;
  const calls:string[]=[],challenges=new Set<string>();
  holder.reader=createPlanJournalReader({minimum:head,pool:{async query({values}:{values:string[]}){
    challenges.add(values[2]);
    return {command:'SELECT',rowCount:1,rows:[{proof:{...head,challenge:values[2],observedAt:Date.now(),
      ...(fault==='restored'&&rendered?{revision:'1'}:{})}}]};
  }}});
  const until=Date.now()+150000;
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    const query=JSON.parse(String(init.body)),sync=!!query.kind;
    const target=sync?(query.kind==='reserves'?reserves:plans):read;
    assert.equal(url,origin+'/private/plan-v3/'+(sync?'sync':'read'));
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+token);
    assert.deepEqual(query,sync?{...target.query,known:{}}:target.query);
    calls.push('kind' in query?query.kind:'read');
    const changed=fault==='changed'&&rendered;
    const payload=target.payload+(fault==='bytes'&&rendered?' ':'');
    return Response.json({manifest,generation:changed?randomUUID():generation,revision:'2',payload},
      {headers:{'x-bt-journal-export':fault==='export'&&rendered?'0':'1',
        'x-bt-journal-until':String(fault==='stale'&&rendered?1:until)}});
  });
  const render=vi.fn(async(_format:string,content:unknown)=>{
    assert.ok(!JSON.stringify(content).includes('excluded'));
    rendered=true;
    if(fault==='abort'){abort.abort();return new Promise<Uint8Array>(()=>{});}
    return Uint8Array.of(1,2);
  });
  const reauthenticate=vi.fn(async()=>fault==='revoked'?null:structuredClone(user));
  const service={render,reauthenticate,photo:vi.fn(),thumbnail:vi.fn()};
  const run=(android=false,type='global_reserves',selected:[string,number][]=[['one',3]])=>{
    const client=android?{'x-buildtrack-client':'android','x-buildtrack-client-version':'1.4.0','x-buildtrack-build':'123'}:
      {'x-buildtrack-client':'web',origin:app,'sec-fetch-site':'same-origin'};
    const headers=new Headers({'content-type':'application/json','x-buildtrack-media-protocol':'1',authorization:'Bearer '+token});
    for(const [k,v] of Object.entries(client))if(v)headers.set(k,v);
    return planReport(new Request(app+'/api/generate-pdf',{headers,method:'POST',signal:abort.signal}),user,
      {reportV3:true,site,type,selection:selected,language:'fr',...(android?{owner:actor,org,role}:{})},service);
  };
  return {calls,run,render,reauthenticate,challenges,until,org};
}

it('uses only attested full snapshots and the active plan before rendering and after reauthentication',async()=>{
  for(const type of ['global_reserves','individual_reserve','csv_reserves']){
    const x=await setup();
    const res=await x.run(type!=='global_reserves',type);
    assert.equal(res.status,200);
    assert.deepEqual(x.calls,['site_plans','reserves','read','site_plans','reserves','read']);
    assert.equal(x.challenges.size,12);
    assert.equal(x.render.mock.calls.length,1);
    assert.equal(x.reauthenticate.mock.calls.length,1);
    const output=x.render.mock.calls[0][1] as {reserves:{plan_name:string;plan_revision:string}[]};
    assert.equal(output.reserves[0].plan_name,'Sheet');
    assert.equal(output.reserves[0].plan_revision,'B');
    assert.equal(res.headers.get('x-bt-report-until'),String(x.until));
  }
});
it('refuses mismatched menus, permissions, archived rows, stale selections or an incomplete deployment before rendering',async()=>{
  for(const fault of ['catalog','permissions','archived','stale-selection','partial']){
    const x=await setup(fault);
    if(fault==='partial'){
      vi.stubEnv('PLAN_JOURNAL_READ_MODE',undefined);
      assert.ok(protectedReport(x.org,{}));
    }
    const result=await x.run(false,'global_reserves',fault==='archived'?[['two',7]]:
      fault==='stale-selection'?[['one',4]]:[['one',3]]);
    assert.ok(!result.ok);
    assert.equal(x.render.mock.calls.length,0);
    if(fault==='partial')assert.deepEqual(x.calls,[]);
  }
});
it('withholds rendered bytes on session loss, generation or data changes, export withdrawal, rollback and expiry',async()=>{
  for(const fault of ['revoked','changed','bytes','export','restored','stale','abort']){
    const x=await setup(fault);
    const result=await x.run(true);
    assert.equal(x.render.mock.calls.length,1,fault);
    assert.ok(!result.ok,fault);
    assert.equal(await result.text(),'');
  }
});
