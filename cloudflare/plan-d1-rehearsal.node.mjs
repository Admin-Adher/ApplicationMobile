// From the repository root with Node 24, use
// node --test cloudflare/plan-d1-rehearsal.node.mjs
// Optional print checks need the vercel-app dependencies, pdftotext and pdfimages.
// node cloudflare/plan-d1-rehearsal.node.mjs --pdf
// Un seul dossier synthétique traverse les étapes, sur une même base SQLite en mémoire.
// Les contrôles d’identité et le stockage sont simulés. L’option --pdf active l’impression locale.
// Aucun fichier de configuration, compte distant, serveur HTTP ou transport de notification.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createRequire,registerHooks,stripTypeScriptTypes} from 'node:module';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const root=resolve(import.meta.dirname,'..');
const link=relative=>pathToFileURL(join(root,relative)).href;
const source=file=>readFileSync(join(root,'cloudflare',file),'utf8');
const load=file=>import(link('cloudflare/'+file));

// En mémoire uniquement. Résolution des imports TypeScript sans Next ni serveur.
// L'API du rapport, le filtre de version et les modèles d'impression restent ceux du dépôt.
async function reportModules(config,actor,media) {
  const local=[link('vercel-app/lib')+'/',link('lib')+'/'];
  const isLocal=url=>local.some(prefix=>url?.startsWith(prefix));
  const loader=registerHooks({
    resolve(name,ctx,next) {
      if(isLocal(ctx.parentURL)&&name.startsWith('.')&&!name.endsWith('.ts'))name+='.ts';
      return next(name,ctx);
    },
    load(url,ctx,next) {
      if(!isLocal(url)||!url.endsWith('.ts'))return next(url,ctx);
      let code;
      if(url===link('vercel-app/lib/r2.ts')){
        code=`export async function getPinnedR2Photo(key,tag) {
          if(key!==${JSON.stringify(media.key)}||tag!==${JSON.stringify(media.head.etag)})throw Error('Objet inconnu');
          return new Response(new Uint8Array(${JSON.stringify([...media.image])}),{headers:{
            'content-type':'image/jpeg','content-length':'${media.image.length}',
            'etag':'"${media.head.etag}"','last-modified':'${media.head.lastModified}' }});
        }`;
      } else {
        code=readFileSync(new URL(url),'utf8');
        if(url===link('vercel-app/lib/server-auth.ts')){
          const start=code.indexOf('export function checkPrivateMediaClient(');
          const end=code.indexOf('export function createUserScopedClient(',start);
          assert.ok(start>=0&&end>start);
          code=code.slice(start,end)+`export async function verifiedBearer(req) {
            return req.headers.get('authorization')==='Bearer local-test'?{authUser:{id:'${actor}'}}:null;
          }`;
        }
      }
      return {format:'module',shortCircuit:true,
        source:'const process={env:'+JSON.stringify(config)+'};\n'+stripTypeScriptTypes(code)};
    },
  });
  try {
    const names=['vercel-app/lib/plan-report-v3','vercel-app/lib/plan-photo-v3',
      'vercel-app/lib/reportBuilder','vercel-app/lib/report-evidence-v3','lib/reserveCsv','lib/pdfPagination'];
    return Object.assign({},...await Promise.all(names.map(n=>import(link(n+'.ts')))));
  } finally {loader.deregister();}
}

test('Exercice local du parcours métier D1',async t=>{
  const print=process.argv.includes('--pdf');
  const reqWeb=createRequire(link('vercel-app/package.json'));
  let browser,sharp,printed=0;
  if(print){
    sharp=reqWeb('sharp');
    const puppeteer=reqWeb('puppeteer-core');
    const chrome=(await import(pathToFileURL(reqWeb.resolve('@sparticuz/chromium')).href)).default;
    browser=await puppeteer.launch({headless:'shell',pipe:true,executablePath:await chrome.executablePath(),
      args:chrome.args.filter(x=>x!=='--single-process')});
    t.after(async()=>{await browser.close()});
  }
  const routes=new Map(),traffic=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.ok(routes.has(url),'Tout accès réseau est interdit');
    assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');
    assert.equal(init.credentials,'omit');
    assert.equal(new Headers(init.headers).has('authorization'),false);
    traffic.push(new URL(url).pathname);
    return routes.get(url)(new Request(url,init));
  });
  const {fixture,actor,org,site,token,req,plan,create,edit,status}=await load('plan-d1-fixture.mjs');
  const demo=await load('plan-photo-fixture.mjs');
  // Image géométrique de contrôle, produite en mémoire. Aucun original du chantier.
  const sample=print?await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#d9e3ed"/><rect x="260" y="0" width="25" height="360" fill="#f3a12f"/><path d="M30 290H615" stroke="#23495a" stroke-width="8"/></svg>')).jpeg().toBuffer():demo.image;
  const media={...demo,image:sample,head:{...demo.head,size:sample.length}};
  const {seedPlanPhotos}=await load('plan-photo-import-v3.mjs');
  const {createPlanNotifier,suppressNoticeDestination}=await load('plan-reminders-v3.mjs');
  const {default:sync}=await load('plan-sync-reader-v3.mjs');
  const {default:photo}=await load('plan-photo-v3.mjs');
  const {createPlanService}=await load('plan-service-v3.mjs');
  const company='demo',name='Atelier fictif';
  const {cmd,opts,sql,list,open,flags}=await fixture(t,async({inventory,opts})=>{
    inventory.sheets.companies.push({id:company,name,organization_id:org});
    inventory.sheets.site.company_ids=[company];
    inventory.sheets.expected.companies=1;
    opts.pilot.admissions[0].companyId=company;
    const conn=await opts.pool.connect();
    (await conn.query('select * from public.organization_memberships')).rows[0].company_id=company;
    conn.release();
  },{
    photoRef:media.url,
    configurePhotoRows(rows){
      rows[0].photos[0].photo_annotations=[{tool:'text',x:10,y:15,label:'Contrôler <joint>',coordSpace:'image',gpsLat:'exclu'}];
    },
    async afterImport({opts,inventory,sql}){
      sql.exec(source('plan-photo-v3.sql'));
      const bucket={head:async key=>key===media.key?media.head:null};
      await seedPlanPhotos({...opts,bucket},inventory.reserves.reserves,media.registry());
    },
  });

  // Politique locale, sans destinataire réel, sans méthode d'envoi.
  sql.exec(source('plan-reminders-v3.sql'));
  const scope=[org,site,opts.pilot.baseline],expires=Date.now()+120000;
  const companyKey=({kind,value})=>createHash('sha256').update('fixture-'+kind+value).digest('hex');
  const directory=[{id:companyKey({kind:'company',value:company}),alias:companyKey({kind:'alias',value:name.toLowerCase()})}];
  sql.prepare('INSERT INTO bt_notice_directories VALUES (?,?,?,?,?,?)')
    .run(...scope,1,JSON.stringify(directory),expires);
  const target={email:'a'.repeat(64),push:'b'.repeat(64)};
  for(const channel of ['email','push']){
    const preferences={email_enabled:true,push_enabled:true,quiet_hours_enabled:false,
      reserve_created_email:true,reserve_created_push:true,reserve_status_email:true,
      reserve_status_push:true,reserve_overdue_email:true,reserve_overdue_push:true};
    sql.prepare('INSERT INTO bt_notice_policies VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(...scope,actor,channel,1,5,target[channel],JSON.stringify(preferences),0,expires);
  }
  const preview=createPlanNotifier({...opts,companyKey,pilot:{...opts.pilot,notices:'preview'},
    verifyNoticeFence:async attempt=>({attempt,expires,complete:true,legacyFenced:true,suppressed:false})});
  const reserve=create.reserve;
  const notify=(channel,operation)=>preview.process({token},{reserve,channel,...(operation?{operation}:{})});
  const rows=()=>list('reserves');
  const row=()=>rows().find(([id])=>id===reserve)[2];
  const pin=async()=>(await open()).visible.pins.find(p=>p.id===reserve);
  const count=kind=>sql.prepare('SELECT count(*) n FROM bt_journal_log WHERE kind=?').get(kind).n;
  const step=async(title,testCase)=>{
    const passed=await t.test(title,testCase);
    if(passed===false)throw Error('Étape préalable non validée');
  };
  const creation={...create,operation:randomUUID(),fields:{...create.fields,
    title:'Contrôle du seuil',company:name,deadline:'2020-01-01'}};
  const move={...edit,operation:randomUUID(),patch:{...edit.patch,description:'Reprise du joint'}};
  const close={...status,operation:randomUUID(),event:{...status.event,id:randomUUID()}};

  await step('Création et seconde présentation de la même opération',async()=>{
    assert.equal(rows().length,1);
    const first=await cmd.createReserve(req,creation);
    assert.equal(first.refresh,'published');
    assert.equal(first.result.plan_number,21);
    assert.deepEqual((await cmd.createReserve(req,creation)).result,first.result);
    assert.equal(rows().length,2);
    assert.equal(count('receipts'),1);
    assert.equal((await pin()).plan_number,21);
    assert.equal(row().version,1);
  });
  await step('Prévisualisation des rappels, exclusion de la notification push de son propre auteur',async()=>{
    assert.equal(await notify('email',creation.operation),'eligible');
    assert.equal(await notify('push',creation.operation),'skipped');
    for(const channel of ['email','push'])assert.deepEqual((await preview.daily({token},channel)).counts,{eligible:1});
  });
  await step('Déplacement, modification et rejet d’une édition concurrente périmée',async()=>{
    const untouched=rows().find(([id])=>id==='one');
    assert.equal((await cmd.editReserve(req,move)).result.version,2);
    const stale=await cmd.editReserve(req,{...move,operation:randomUUID(),patch:{description:'À écarter'}});
    assert.equal(stale.result.status,'version_conflict');
    assert.equal(row().description,move.patch.description);
    const p=await pin();
    assert.deepEqual([p.plan_x,p.plan_y,row().plan_x,row().plan_y],[40,68,40,68]);
    assert.deepEqual(rows().find(([id])=>id==='one'),untouched);
  });
  await step('Commentaire unique après répétition et historique conservé',async()=>{
    const id=randomUUID(),input={reserve,operation:id,baseVersion:2,patch:{comment:{action:'add',id,content:'Note privée'}}};
    const ack=await cmd.editReserve(req,input);
    assert.equal(ack.result.version,3);
    assert.deepEqual((await cmd.editReserve(req,input)).result,ack.result);
    assert.equal(row().comments.length,1);
    assert.equal(row().history.length,1);
  });
  await step('Clôture, répétition, neutralisation des anciens rappels et retrait du consentement',async()=>{
    const ack=await cmd.changeReserveStatus(req,close);
    assert.equal(ack.result.version,4);
    assert.deepEqual((await cmd.changeReserveStatus(req,close)).result,ack.result);
    assert.equal(count('events'),1);
    assert.equal(row().status,'closed');
    assert.equal((await pin()).status,'closed');
    assert.equal(await notify('email',creation.operation),'skipped');
    assert.equal(await notify('email'),'skipped');
    assert.equal(await notify('email',close.operation),'eligible');
    await suppressNoticeDestination(opts.db,'email',target.email);
    assert.equal(await notify('email',close.operation),'skipped');
  });
  const service=createPlanService(opts);
  await step('Nouvelle instance et reconstruction des listes et repères depuis les journaux',async()=>{
    const before=rows(),old=(await open()).visible.pins;
    await service.rebuild();
    assert.deepEqual(rows(),before);
    assert.deepEqual((await open()).visible.pins,old);
    assert.equal(count('receipts'),5);
    assert.equal(count('events'),1);
  });

  // Les deux intégrations utilisent exclusivement les modules locaux comme transport.
  // Les identifiants de test sont générés à chaque exécution, uniquement en mémoire.
  const syncOrigin='https://sync.example.workers.dev',photoOrigin='https://photo.example.workers.dev';
  const config={PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',PLAN_REPORT_V3_MODE:'active',
    PLAN_REPORT_V3_NATIVE_MODE:'active',PLAN_PHOTO_V3_MODE:'active',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
    BUILDTRACK_PLAN_SYNC_ORIGIN:syncOrigin,BUILDTRACK_PLAN_PHOTO_ORIGIN:photoOrigin,
    BUILDTRACK_PLAN_SYNC_SECRET:randomBytes(32).toString('hex'),BUILDTRACK_PLAN_PHOTO_SECRET:randomBytes(32).toString('hex')};
  routes.set(syncOrigin+'/private/plan-v3/reserve-report',r=>sync.fetch(r,{
    PLAN_DB:opts.db,PLAN_SYNC_SECRET:config.BUILDTRACK_PLAN_SYNC_SECRET}));
  routes.set(photoOrigin+'/private/plan-v3/photo',r=>photo.fetch(r,{
    PLAN_DB:opts.db,PLAN_PHOTO_SECRET:config.BUILDTRACK_PLAN_PHOTO_SECRET}));
  const api=await reportModules(config,actor,media);
  const principal={userId:actor,organizationId:org,role:'conducteur',companyId:company,roleVersion:5,
    permissionsOverride:{},email:'demo@example.invalid',membershipStatus:'active',isPlatformAdmin:false};
  const origin='https://app.example.invalid';
  let renders=0;
  async function printAndCheck(html,model,format){
    const page=await browser.newPage();
    try{
      await page.setJavaScriptEnabled(false);
      await page.setCacheEnabled(false);
      await page.setBypassServiceWorker(true);
      await page.emulateMediaType('print');
      await page.setRequestInterception(true);
      let blocked=0;
      page.on('request',req=>{
        if(!req.url().startsWith('data:image/jpeg;base64,')){
          blocked++;void req.abort().catch(()=>{});
        }else void req.continue().catch(()=>{});
      });
      const expected=(model.reserve?.photos??[]).map(photo=>({src:photo.uri,marks:photo.annotations.length}));
      await page.setContent(html,{waitUntil:'domcontentloaded',timeout:15000});
      assert.equal(await page.evaluate(api.checkPdfEvidence,{expected,timeout:6000}),true);
      if(expected.length){
        assert.equal(await page.evaluate(api.checkPdfEvidence,{expected:[{...expected[0],marks:2}],timeout:1000}),false);
      }
      const bytes=await page.pdf({format:'A4',printBackground:true,margin:{top:'15mm',bottom:'15mm',left:'12mm',right:'12mm'}});
      assert.equal(blocked,0);
      assert.equal(Buffer.from(bytes).subarray(0,5).toString(),'%PDF-');
      const text=spawnSync('pdftotext',['-layout','-','-'],{input:bytes,encoding:'utf8',timeout:8000});
      assert.equal(text.status,0);
      const content=text.stdout.normalize('NFC').replace(/\s+/gu,' ');
      assert.doesNotMatch(content,/legacy\.jpg|btmedia|gpsLat|Note privée/);
      if(expected.length){
        assert.match(content,/Contrôler <joint>/);
        const pictures=spawnSync('pdfimages',['-list','-'],{input:bytes,encoding:'utf8',timeout:8000});
        assert.equal(pictures.status,0);
        assert.equal(pictures.stdout.split('\n').filter(line=>/\simage\s/.test(line)).length,1);
      }else{
        assert.match(content,/Reprise du joint/);
        if(format==='global_reserves')assert.match(content,/Contrôle du seuil/);
        else assert.match(content,/Commentaire ajouté/);
      }
      printed++;
      return new Uint8Array(bytes);
    }finally{await page.close();}
  }
  const bodies=new WeakMap();
  async function report(type,selection,client='web',afterRender=async()=>{}){
    const headers={'content-type':'application/json','x-buildtrack-client':client,
      'x-buildtrack-media-protocol':'1',authorization:'Bearer local-test',...(
        client==='web'?{origin,'sec-fetch-site':'same-origin'}:
        {'x-buildtrack-client-version':'1.2.4','x-buildtrack-build':'1350'})};
    const request=new Request(origin+'/api/generate-pdf',{method:'POST',headers});
    const payload={reportV3:true,type,selection,language:'fr',site,...(client==='web'?{}:
      {owner:actor,org,role:principal.role})};
    let source;
    const response=await api.planReport(request,principal,payload,{
      photo:api.resolveReportPhoto,thumbnail:async bytes=>print?sharp(bytes,{limitInputPixels:48000000}).rotate().resize(960,960,{fit:'inside',withoutEnlargement:true}).flatten({background:'#ffffff'}).jpeg({quality:80}).toBuffer():bytes,
      reauthenticate:async()=>flags.live?{...principal}:null,
      async render(format,model){
        renders++;
        const output=format==='csv_reserves'?api.buildCsvReport(model.reserves,s=>s,'fr','fr'):
          api.withPdfPagination(format==='individual_reserve'
            ?api.buildIndividualReserveHtml({...model,planTextOnly:true},true)
            :api.buildGlobalReservesHtml({...model,completeText:true}));
        source=output;
        const binary=print&&format!=='csv_reserves'?await printAndCheck(output,model,format):null;
        await afterRender();
        // Le test vérifie aussi le modèle HTML qui a servi à imprimer.
        return binary??new TextEncoder().encode(output);
      },
    });
    if(response.status===200&&print&&type!=='csv_reserves'){
      assert.equal(response.headers.get('content-type'),'application/pdf');
      const bytes=Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
      bodies.set(response,source);
    }
    return response;
  }
  const htmlText=async response=>bodies.get(response)??await response.text();
  const all=[[reserve,4],['one',1]];
  await step('Liste et CSV avec les deux numéros, sans média, commentaire privé ni version périmée',async()=>{
    const stale=await report('global_reserves',[[reserve,2]]);
    assert.equal(stale.status,403);
    assert.equal(renders,0);
    for(const format of ['global_reserves','csv_reserves']){
      const response=await report(format,all);
      assert.equal(response.status,200);
      assert.equal(response.headers.get('x-bt-report-rows'),'2');
      assert.match(response.headers.get('cache-control'),/no-store/);
      const text=await htmlText(response);
      assert.match(text,/Contrôle du seuil/);
      assert.match(text,/Reprise du joint/);
      assert.doesNotMatch(text,/Note privée|legacy\.jpg|btmedia|<img |gpsLat/);
      if(format==='csv_reserves'){
        assert.equal(text.split('\r\n').length,3);
        assert.match(text,/"21";"4";"Reprise du joint"/);
        assert.match(text,/"1";"1";""/);
      }
    }
  });
  await step('Fiche d’origine avec annotation ancienne sur les requêtes web, Android et iOS simulées',async()=>{
    for(const client of ['web','android','ios']){
      const before=traffic.length;
      const response=await report('individual_reserve',[['one',1]],client);
      assert.equal(response.status,200);
      const html=await htmlText(response);
      assert.match(html,/Contrôler &lt;joint&gt;/);
      assert.equal(html.match(/data-bt-photo="1"/g)?.length,1);
      assert.equal(html.match(/data-bt-mark="1-1"/g)?.length,1);
      assert.doesNotMatch(html,/legacy\.jpg|btmedia|gpsLat|exclu|<joint>/);
      assert.deepEqual(traffic.slice(before).map(path=>path.split('/').at(-1)),
        ['reserve-report','photo','photo','reserve-report']);
    }
  });
  await step('Fiche de la réserve clôturée puis rejet après changement de génération pendant le rendu',async()=>{
    const selection=[[reserve,4]];
    const response=await report('individual_reserve',selection);
    assert.equal(response.status,200);
    const html=await htmlText(response);
    assert.match(html,/#21/);
    assert.match(html,/Commentaire ajouté/);
    assert.doesNotMatch(html,/Note privée|<img /);
    const stale=await report('individual_reserve',selection,'web',()=>service.rebuild());
    assert.equal(stale.status,403);
    assert.equal(await stale.text(),'');
  });
  await step('Retrait du droit de déplacement et révocation de session pendant la création du rapport',async()=>{
    const before=rows(),history=count('receipts');
    flags.role.permissions.canMovePins=false;
    const input={...move,operation:randomUUID(),baseVersion:4,patch:{plan_x:90,plan_y:70}};
    await assert.rejects(cmd.editReserve(req,input),/FORBIDDEN/);
    const denied=await report('csv_reserves',all,'android',async()=>{flags.live=false;});
    assert.equal(denied.status,403);
    assert.equal(await denied.text(),'');
    await assert.rejects(cmd.editReserve(req,input),/SESSION/);
    await assert.rejects(notify('push'),/SESSION/);
    assert.deepEqual(rows(),before);
    assert.equal(count('receipts'),history);
    assert.equal(count('events'),1);
    for(const name of ['claims','handoffs','results']){
      assert.equal(sql.prepare('SELECT count(*) n FROM bt_notice_'+name).get().n,0);
    }
    assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(),[]);
    if(print){
      assert.equal(printed,6);
      t.diagnostic('6 impressions validées dont une bloquée avant remise et 3 avec une photo annotée.');
    }
    assert.equal(sql.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });
});
