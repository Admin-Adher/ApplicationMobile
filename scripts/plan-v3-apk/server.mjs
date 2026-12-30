// Disposable loopback-only gateway for a test APK. No remote API, login or persistent keys.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import worker from '../../cloudflare/plan-reader-v3.mjs';
import { readPlanProjection } from '../../vercel-app/lib/plan-reader-v3.ts';
import { planMediaType,decodePlanResponse } from '../../lib/copilot/plan-wire.ts';

registerHooks({resolve(path,context,next) {
  return next(path==='../../lib/copilot/plan-wire' ? path+'.ts' : path,context);
}});
const {planFrame}=await import('../../vercel-app/lib/plan-wire-server.ts');
const org='11111111-2222-4333-8444-555555555555',actor='22222222-2222-4333-8444-555555555555';
const site='sample', origin='https://loopback-test.example.workers.dev';
const key=randomBytes(32).toString('hex');
Object.assign(process.env,{PLAN_READER_V3_MODE:'active',PLAN_READER_V3_SITE:site,PLAN_READER_V3_ORG:org,
  BUILDTRACK_PLAN_READER_ORIGIN:origin,BUILDTRACK_PLAN_READER_SECRET:key});

const sql=new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys=ON');
for(const part of ['projection','coordinator']) {
  sql.exec(readFileSync(new URL('../../cloudflare/plan-'+part+'-v3.sql',import.meta.url),'utf8'));
}
const run=(query,...args)=>sql.prepare(query).run(...args);
const db={
  withSession(policy){assert.equal(policy,'first-primary'); return db;},
  prepare(query){ return {bind(...values){
    const params=Object.fromEntries(values.map((value,i)=>['?'+(i+1),value]));
    return {first:()=>sql.prepare(query).get(params)};
  }}; },
};
const images={};
run("INSERT INTO bt_plan_writers(nonce,org,site,operation) VALUES(?,?,?,'publish')",randomBytes(16).toString('hex'),org,site);
run("INSERT INTO bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins) VALUES('g',?,?,'Fixture',0,2,2)",org,site);
run("INSERT INTO bt_grants VALUES('g',?,'conducteur','{}','{\"enabled\":true}',?)",actor,Date.now()+900000);
for (const id of ['A','B']) {
  const asset='asset-'+id, meta={id,file_type:'pdf',revision_number:1,name:'Étage '+id};
  run("INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins) VALUES('g',?,?,?,?,?,?)",id,...[
    meta,{...meta,uploaded_at:'t',uri:'btmedia://'+asset},
    {organization_id:org,asset_id:asset,resource_type:'site_plans',resource_id:id,provider:'r2',status:'ready',object_key:'private/'+id},
    {version:2,assetId:asset,etag:'etag',manifest:{version:2}},
    [{plan_id:id,id:'repère-'+id}],
  ].map(x=>JSON.stringify(x)));
  run("INSERT INTO bt_review VALUES('g',?,?,?)",actor,id,JSON.stringify({
    asset,page:1,memory:{version:1,revisions:[]},examples:[],references:[],
  }));
  const file=fileURLToPath(new URL('./Sheet.java',import.meta.url));
  images[id]='data:image/jpeg;base64,'+execFileSync('java',['-Djava.awt.headless=true',file,id]).toString('base64');
}
run("UPDATE bt_generations SET state='active',valid_until=? WHERE gen='g'",Date.now()+900000);
run("UPDATE bt_plan_writers SET status='released' WHERE status='held'");

// Route only the signed server request into the real worker. Keep the
// application-side network leg (ADB reverse, HTTP and native fetch) intact.
const httpFetch=globalThis.fetch;
let workerStatus;
globalThis.fetch=async (url,init)=>{
  assert.equal(url,origin+'/private/plan-v3/read');
  const response=await worker.fetch(new Request(url,init),{PLAN_DB:db,PLAN_READER_SECRET:key});
  workerStatus=response.status;
  return response;
};
let step=0;
const server=createServer(async (req,res)=>{
  try {
    assert.equal(req.method,'POST');
    assert.equal(req.headers.accept,planMediaType);
    assert.equal(req.url,['/A','/B','/A'][step]);
    const id=req.url.slice(1),compare=step===1;
    assert.equal(req.headers['x-buildtrack-compare'],compare?'1':'0');
    // Re-open A after revoking the same principal in the authoritative database.
    const revoke=step===2;
    if(revoke) assert.equal(run("DELETE FROM bt_grants WHERE gen='g' AND actor=?",actor).changes,1);
    workerStatus=undefined;
    const result=await readPlanProjection(actor,site,id,compare,new AbortController().signal);
    assert.equal(workerStatus,revoke?403:200);
    if(revoke) {
      assert.equal(result,null);
      step++;
      res.writeHead(403,{'Cache-Control':'private, no-store'});
      res.end();
      console.log('V3: grant removed, replay refused (403)');
      return;
    }
    const {visible,service}=result;
    const assetId=service.prepared.assetId;
    assert.equal(visible.plan.id,id);
    assert.equal(visible.plans.length,2);
    assert.equal(service.review.asset,assetId);
    assert.equal(assetId,'asset-'+id);
    const features=[{kind:'room',label:'Bureau',x:20,y:25},
      {kind:'equipment',label:'Prise',x:id==='A'?42:57,y:75}];
    const request=new Request('http://127.0.0.1/api/copilot/file',{headers:{Accept:req.headers.accept}});
    const frame=planFrame(request,{assetId,pins:visible.pins,plans:visible.plans,
      prepared:{assetId,page:1,version:1,part:{images:[images[id]],features}}},{});
    const bytes=Buffer.from(await frame.arrayBuffer());
    step++;
    res.writeHead(200,{...Object.fromEntries(frame.headers),'Content-Length':bytes.length});
    res.end(bytes);
    console.log('V3:',id,'pins',visible.pins.length,'bytes',bytes.length);
  } catch(error) {
    console.error(error);
    res.writeHead(500);
    res.end();
  }
});
const selfTest=process.argv.includes('--self-test');
if (selfTest) {
  // Test the native PDF cache in a separate process. Keep the synthetic
  // image reader's loopback transport and its independent revocation check.
  execFileSync(process.execPath,[fileURLToPath(new URL('./cold-pdf-selftest.mjs',import.meta.url))],{stdio:'inherit'});
}
await new Promise(resolve=>server.listen(selfTest ? 0 : 18761,'127.0.0.1',resolve));
console.log('Gateway ready');
if(selfTest) {
  try {
    for(const id of ['A','B','A']) {
      const expected=step===2?403:200;
      const response=await httpFetch('http://127.0.0.1:'+server.address().port+'/'+id,{
        method:'POST',headers:{Accept:planMediaType,'X-BuildTrack-Compare':id==='B'?'1':'0'},
      });
      assert.equal(response.status,expected);
      if(expected===403) assert.equal(await response.text(),'');
      else {
        const data=await decodePlanResponse(response);
        assert.equal(data.pins.length,id==='A'?1:0);
        assert.equal(data.prepared.part.images[0],images[id]);
      }
    }
    assert.equal(step,3);
  } finally {server.close();sql.close();}
}
