import {strict as assert} from 'node:assert';
import test from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {fixture,actor,site,org,plan} from './plan-d1-fixture.mjs';
import {progressViewFromSource,progressViewFromMirror} from './plan-journal-progress-v3.mjs';
import {buildPlanJournalManifest,createPlanJournalReader} from './plan-journal-projection-v3.mjs';
import {boundedSheetRow} from './plan-d1-sheet-v3.mjs';

const approval={actor,role:'conducteur'};
const q={org,site,actor,plan,compare:false};
const hash=x=>createHash('sha256').update(x).digest('hex');
const charge=291721,billing=371810;
async function setup(t){
  let sheets;
  const x=await fixture(t,({inventory})=>{
    sheets=inventory.sheets;
    const source_ref=sheets.plans[0].uri;
    sheets.companies=[{id:'firm',organization_id:org}];sheets.expected.companies=1;
    const elements=Array.from({length:34},(_,n)=>({docId:plan,id:'item'+n,page:1,kind:'point',name:'Circuit',
      lotId:'["firm",null]',status:'todo',points:[{x:2,y:4}],price:charge,note:'é'.repeat(1650)}));
    sheets.progress=[{organization_id:org,plan_id:plan,source_ref,document:{elements,
      calibrations:{[plan+':1']:0.04},billed:{[plan+':1']:billing}}}];
    sheets.expected.progress=1;
  },{compact:true});
  const value=await x.open();
  const scope={org,site,epoch:x.opts.pilot.baseline,revision:'0',
    generation:x.sql.prepare("SELECT gen FROM bt_generations WHERE state='active'").get().gen};
  const source=(data=sheets,u=q,v=value,a=approval)=>progressViewFromSource(data,u,v,a);
  const mirror=()=>progressViewFromMirror(x.opts.db,q,value);
  return {x,sheets,value,scope,source,mirror};
}

test('multipart certificate binds all private bytes including redacted billing and the live plan revision',async t=>{
  const {sheets,source,mirror,scope,value}=await setup(t);
  const view=source();
  assert.deepEqual(await mirror(),view);
  const payload=JSON.parse(view.payload),bytes=Buffer.from(JSON.stringify(sheets.progress[0]));
  assert.equal(payload.parts.digest,hash(bytes));assert.equal(payload.parts.bytes,bytes.length);
  assert.equal(payload.parts.hashes.length,3);
  assert.deepEqual(payload.parts.hashes,[0,1,2].map(n=>hash(bytes.subarray(n*49152,(n+1)*49152))));
  assert.deepEqual(payload.document.billed,{});
  assert.equal(payload.document.elements.length,34);
  assert.doesNotMatch(view.payload,/price|291721|371810/);
  const {head,manifest}=buildPlanJournalManifest(scope,[view]);
  const read=payload=>createPlanJournalReader({minimum:head,pool:{async query({values}){
    return {command:'SELECT',rowCount:1,rows:[{proof:{...head,challenge:values[2],observedAt:Date.now()}}]};
  }}}).read(view.query,()=>({manifest,payload,generation:scope.generation,revision:'0'}),AbortSignal.timeout(4200));
  assert.deepEqual((await read(view.payload)).document,payload.document);
  const altered=structuredClone(sheets);
  altered.progress[0].document.billed[plan+':1']++;
  assert.deepEqual(JSON.parse(source(altered).payload).document,payload.document);
  await assert.rejects(read(source(altered).payload));
  const changed=structuredClone(value);
  changed.service.authority.permissions_override.canExport=true;
  await assert.rejects(read(source(sheets,q,changed).payload));
  for(const edit of [v=>v.document.elements.pop(),v=>v.parts.hashes.reverse(),
      v=>v.parts.hashes.pop(),v=>v.parts.bytes++,v=>v.control.enabled=false]){
    const v=structuredClone(payload);edit(v);await assert.rejects(read(JSON.stringify(v)));
  }
});

test('missing or conflicting source, stale selection and restricted content close the whole projection',async t=>{
  const {sheets,source,value}=await setup(t);
  for(const edit of [s=>delete s.progress,s=>s.progress.pop(),s=>s.progress[0].organization_id=randomUUID(),
      s=>s.plans[0].revision_number++,s=>s.plans[0].deleted_at='removed',s=>s.plans[0].uri='other',
      s=>s.progress[0].document.elements[0].blockers=[{}],
      s=>s.progress[0].document.elements[0].note='btmedia://unknown',
      s=>s.progress[0].document.elements[0].docId='other',s=>s.progress[0].padding='x'.repeat(80*49152)]){
    const changed=structuredClone(sheets);edit(changed);assert.throws(()=>source(changed));
  }
  assert.throws(()=>source(sheets,{...q,compare:true}));
  assert.throws(()=>source(sheets,{...q,actor:randomUUID()}));
  const firm=structuredClone(value);
  firm.service.authority.role='chef_equipe';
  const data=structuredClone(sheets);data.site.company_ids=['firm'];
  assert.throws(()=>source(data,q,firm,{actor,role:'chef_equipe',companyId:'other'}));
});

test('bounded primary query rejects gaps, truncation, changed bytes, reordered parts and false seals',async t=>{
  const {x,sheets}=await setup(t),ref=JSON.stringify([plan,sheets.plans[0].uri]);
  const db=x.opts.db;
  const read=edit=>boundedSheetRow({prepare(text){
    assert.match(text,/LIMIT 81/);
    return {bind(...args){return {all(){
      const result=db.prepare(text).bind(...args).all();edit(result.results);return result;
    }}}};
  }},q,'progress',ref);
  for(const edit of [rows=>rows.pop(),rows=>rows.reverse(),rows=>rows[0].sealed=0,rows=>rows[0].parts=81,
      rows=>rows[0].payload='x'.repeat(65537),rows=>rows[0].payload=rows[0].payload.slice(4),
      rows=>rows[1].payload=rows[0].payload,rows=>rows[1].ref='other',
      rows=>rows[2].digest='f'.repeat(64),rows=>rows.push(...Array(78).fill(rows[0]))]){
    await assert.rejects(read(edit));
  }
});
