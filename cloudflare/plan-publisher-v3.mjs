// Trusted server only. Never expose this factory, its bindings or a write
// route to the reader Worker. The installed writer must serialize ALL source
// mutations and call invalidateSite before changing data, access or policy.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { invalidateSite } from './plan-projection-v3.mjs';
import { mobilePages } from './plan-sync-export-v3.mjs';

const json = JSON.stringify;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.length > 0;
const id = x => text(x) && x.length <= 255 && x.trim() === x && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(x);
const uuid = x => text(x) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const safe = x => text(x) && !/[?#]/.test(x);
const live = x => Number.isSafeInteger(x) && x > Date.now();
function requireValue(ok, reason) {
  if (!ok) throw Error(reason);
}

// Keep only snapshots of JSON values. Later reads by the injected loader
// cannot mutate an already checked response or alter its serialized form.
function snapshot(data) {
  const copy = JSON.parse(json(data));
  requireValue(equal(data, copy), 'NON_JSON');
  return copy;
}

function checkCatalog(scope, catalog) {
  const assets = new Map();
  requireValue(Array.isArray(catalog) && catalog.length === scope.expectedPlans, 'INVENTORY');
  let count = 0;
  for (const {meta, selection, candidate, prepared, pins} of catalog) {
    const plan = meta.id, asset = candidate.asset_id, ref = selection.uri;
    requireValue(id(plan) && !assets.has(plan) && ['pdf','image'].includes(meta.file_type) &&
      (meta.revision_number === null || Number.isSafeInteger(meta.revision_number)) &&
      meta.revision_number === selection.revision_number &&
      selection.id === plan && text(selection.uploaded_at), 'SELECTION');
    requireValue(id(asset) && candidate.organization_id === scope.org && candidate.provider === 'r2' &&
      candidate.resource_type === 'site_plans' && candidate.resource_id === plan &&
      ['ready','legacy'].includes(candidate.status) && safe(candidate.object_key) && safe(ref) &&
      (candidate.legacy_url == null || safe(candidate.legacy_url)) &&
      (ref.startsWith('btmedia://') ? ref === 'btmedia://' + asset :
        ref === candidate.legacy_url || ref.replace(/^\/?(photos|documents)\//i,'') === candidate.object_key), 'CANDIDATE');
    const binding = createHash('sha256')
      .update(json([2,scope.org,scope.site,plan,asset,prepared.etag,1])).digest('hex');
    requireValue(prepared.version === 2 && prepared.assetId === asset && text(prepared.etag) &&
      prepared.manifest?.version === 2 && prepared.manifest.binding === binding, 'PREPARED');
    requireValue(Array.isArray(pins) && pins.length <= 500 && pins.every(p => p?.plan_id === plan), 'PINS');
    assets.set(plan,asset);
    count += pins.length;
  }
  requireValue(count === scope.expectedPins && new Set(assets.values()).size === assets.size, 'INVENTORY');
  return {assets, inventory:new Map(catalog.map(x=>[x.meta.id,x.meta]))};
}

// PostgreSQL's ORDER BY id can use a locale different from SQLite BINARY.
// Take only the ordering from the first authenticated, non-compact menu.
// Every item must match a different entry in the independent inventory.
// Every following read, including the compact menu, must agree exactly.
function bindMenu(index,plans) {
  requireValue(Array.isArray(plans) && plans.length===index.inventory.size,'VISIBILITY');
  const positions=new Map();
  const menu=plans.map((item,position)=>{
    const meta=index.inventory.get(item?.id);
    requireValue(meta && !positions.has(meta.id) && equal(meta,item),'VISIBILITY');
    positions.set(meta.id,position);
    return meta;
  });
  index.positions=positions;
  index.menu=menu;
  index.compact=menu.map(({id,revision_number,file_type})=>({id,revision_number,file_type}));
}

function checkReview(review, plan, assets) {
  requireValue(review?.page === 1 && review.asset === assets.get(plan) &&
    Number.isSafeInteger(review.memory?.version) && review.memory.version >= 0 &&
    !review.memory.code && Array.isArray(review.memory.revisions) &&
    Array.isArray(review.examples) && review.examples.length <= 512 &&
    review.examples.every(e => assets.has(e?.source_plan) && assets.get(e.source_plan) === e.source_asset) &&
    Array.isArray(review.references) && review.references.every(r => assets.has(r?.source_plan) &&
      Array.isArray(r.features) && (r.source_asset == null || r.source_asset === assets.get(r.source_plan))), 'REVIEW');
}

// A grant can only be derived from the caller's independent V2 results.
// Reproduce exactly what readProjection can return, including the smaller
// comparison menu and the actor's current reviews. Ignore only V2 authority
// fields which are deliberately not replicated.
async function exportActor(loader, lease, scope, actor, catalog, index, put, putPage) {
  const reader = await loader.authenticate(lease, actor);
  const deadline = reader?.validUntil;
  requireValue(reader?.actor === actor && live(deadline) && typeof reader.readV2 === 'function', 'SESSION');
  let policy;
  const immutableMenus=new Map();
  const reviews=[];
  const d1=uuid(loader.d1Baseline);
  for (const {meta:{id:plan},selection,candidate,prepared,pins} of catalog) {
    let review;
    for (const compare of [false,true]) {
      const input=await reader.readV2(plan,compare);
      const menu=input?.visible?.plans;
      const repeated=d1&&menu&&immutableMenus.get(compare)===menu;
      // Only a D1 menu containing frozen, flat records is reusable. Copy
      // and compare each independently returned SQL menu in full.
      const {visible, service}=snapshot(repeated?
        {...input,visible:{...input.visible,plans:[]}}:input);
      const {user_id,organization_id,membership_status,role,permissions_override} = service.authority;
      const authority = {user_id,organization_id,membership_status,role,permissions_override};
      const {org, site, siteName, ai} = scope;
      if (!policy) {
        requireValue(user_id === actor && organization_id === org && membership_status === 'active' &&
          ['admin','super_admin','conducteur','chef_equipe'].includes(role) &&
          record(permissions_override) && Object.values(permissions_override).every(x => typeof x === 'boolean') &&
          typeof service.control?.enabled === 'boolean', 'POLICY');
        policy = {authority, control:service.control};
        const limit=Math.min(deadline,scope.validUntil);
        const pin=scope.initial?.actors.get(actor);
        if(scope.initial)requireValue(pin && pin.role===role && equal(pin.permissionsOverride,permissions_override) &&
          live(pin.approvedUntil) && (pin.mediaUntil===undefined ||
            live(pin.mediaUntil) && pin.mediaUntil<=Math.min(limit,pin.approvedUntil)),'INITIAL_GRANT');
        put('INSERT INTO bt_grants(gen,actor,role,permissions,control,valid_until) VALUES(?,?,?,?,?,?)',
          actor,role,json(permissions_override),json(service.control),
          pin?.mediaUntil??Math.min(limit,pin?.approvedUntil??limit));
      }
      if (!compare) {
        if (!index.menu) bindMenu(index,visible?.plans);
        review = service.review;
        checkReview(review,plan,index.assets);
      }
      requireValue(equal(visible,{
        actor,org,site:compare ? {id:site} : {id:site,name:siteName},
        plan:selection,plans:repeated?[]:compare ? index.compact : index.menu,pins:compare ? [] : pins,
      }), 'VISIBILITY');
      if(d1&&!repeated&&Object.isFrozen(menu)&&Array.isArray(menu)&&menu.every(item=>
        record(item)&&Object.isFrozen(item)&&Object.values(Object.getOwnPropertyDescriptors(item))
          .every(d=>Object.hasOwn(d,'value')&&(d.value===null||['number','string','boolean'].includes(typeof d.value)))))
        immutableMenus.set(compare,menu);
      requireValue(equal({...service,authority},{
        ...policy,project:site,plan,uri:selection.uri,uploaded_at:selection.uploaded_at,
        revision_number:selection.revision_number,candidates:[candidate],enabled:ai,prepared,
        review:compare ? {...review,examples:[]} : review,
      }), 'SERVICE');
    }
    reviews.push([plan,json(review)]);
  }
  // Keep the staging transaction atomic. Bound the number of statements
  // and result objects per publication without using a giant SQL literal.
  if(!scope.compact)for(let i=0;i<reviews.length;i+=24) {
    const part=reviews.slice(i,i+24);
    if(part.length===1)put('INSERT INTO bt_review(gen,actor,plan,review) VALUES(?,?,?,?)',actor,...part[0]);
    else put(`INSERT INTO bt_review(gen,actor,plan,review)
      WITH owner(gen,actor) AS (VALUES (?,?)),
        data(plan,review) AS (VALUES ${part.map(()=>'(?,?)').join(',')})
      SELECT gen,actor,plan,review FROM owner CROSS JOIN data`,
      actor,...part.flat());
  }
  if(!scope.syncLists) return 0;
  // Super admins request an unscoped mobile list. A single-tenant snapshot
  // must never stand in for that broader request.
  requireValue(policy.authority.role!=='super_admin' && live(deadline) &&
    typeof reader.readSyncLists==='function','SYNC_DISABLED');
  const lists=await reader.readSyncLists();
  const {control}=policy;
  const previous=index.mobile;
  let pages;
  // The trusted D1 publisher can reuse the checked serialization only
  // after an independent account export matches the complete private
  // snapshot. UUID owners have equal wire sizes. The cached copy is never
  // handed to the loader. Never infer access from equal counts or IDs.
  if(previous&&equal(previous.control,control)&&equal(lists,{
    reserves:{...previous.lists.reserves,owner:actor},
    site_plans:{...previous.lists.site_plans,owner:actor},
  }))pages=previous.pages;
  else {
    const checked=snapshot(lists);
    pages=mobilePages(checked,{actor,org:scope.org,site:scope.site,control});
    if(!previous&&uuid(loader.d1Baseline))index.mobile={lists:checked,control,pages};
  }
  requireValue(live(deadline),'SESSION');
  for(const page of pages)putPage(actor,page);
  return pages.length;
}

// The verified exclusive lease supplies only the immutable reservation
// header. No export or authentication may begin until staging is durable.
const reserve = `
  INSERT INTO bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins)
  SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (
    SELECT 1 FROM bt_generations WHERE org=? AND site=? AND state='staging'
  )`;
// Fail the schema's seal trigger (valid_until=0) if a deadline elapsed or
// if extra principals appeared. The batch rolls back the old retirement too.
const seal = syncLists => `
  UPDATE bt_generations SET state='active',valid_until=CASE WHEN
     ? > unixepoch('subsec')*1000
     AND (SELECT count(*) FROM bt_grants WHERE gen=bt_generations.gen)=?
     AND (SELECT min(valid_until) FROM bt_grants WHERE gen=bt_generations.gen)>unixepoch('subsec')*1000
     ${syncLists ? 'AND (SELECT count(*) FROM bt_sync_pages WHERE gen=bt_generations.gen)=?' : ''}
    THEN ? ELSE 0 END WHERE gen=?`;

async function publish(db,writer,loader,lease,org,site,initial) {
  const {siteName,ai,expectedPlans,expectedPins,validUntil} = lease ?? {};
  const compact=loader.compact===true;
  const scope = {org,site,siteName,ai,expectedPlans,expectedPins,validUntil,compact,initial};
  if(compact)requireValue(uuid(loader.d1Baseline),'BASELINE');
  const verify = async () => {
    if(initial)await initial.held();
    requireValue(lease?.org === org && lease.site === site && lease.validUntil === validUntil &&
      await writer.verifyFence(lease) === true && live(validUntil), 'FENCE');
  };
  await verify();
  requireValue(text(siteName) && typeof ai === 'boolean' &&
    Number.isInteger(expectedPlans) && expectedPlans > 0 && expectedPlans <= 500 &&
    Number.isInteger(expectedPins) && expectedPins >= 0 && expectedPins <= expectedPlans*500, 'HEADER');
  const gen = initial?.generation??randomUUID();
  const statement = (sql,...args) => db.prepare(sql).bind(...args);
  const reserved = await statement(initial?reserve+initialOnly:reserve,gen,org,site,siteName,Number(ai),
    expectedPlans,expectedPins,org,site,...(initial?[lease.nonce,org,site,initial.baseline]:[])).run();
  // A single generated key is inserted. D1 includes the coordinator's
  // reservation trigger in meta.changes, while sqlite3_changes excludes it.
  requireValue(reserved.success && Number.isSafeInteger(reserved.meta.changes) && reserved.meta.changes>0,'BUSY');
  try {
    const {catalog,actors,syncLists=false,renewal} = snapshot(await loader.exportSite(lease));
    if(initial)requireValue(!renewal&&syncLists===true&&Array.isArray(actors)&&actors.length===initial.actors.size&&
      actors.every(actor=>initial.actors.has(actor)),'INITIAL_GRANT');
    if(compact)requireValue(syncLists===true,'SYNC_DISABLED');
    requireValue(typeof syncLists==='boolean','SYNC_DISABLED');
    scope.syncLists=syncLists;
    requireValue(!renewal||compact,'FENCE');
    const index = renewal?null:checkCatalog(scope,catalog);
    requireValue(Array.isArray(actors) && actors.length && actors.every(uuid) &&
      new Set(actors).size === actors.length,'ACTORS');
    const grantsAndReviews = [];
    const put = (sql,...args) => grantsAndReviews.push(statement(sql,gen,...args));
    // Every actor is still authenticated and independently exported. Avoid
    // materializing N copies of an identical payload in the Worker's D1
    // HTTP batch. Compare full bytes, including the revision hints. The
    // source was inserted earlier in this same atomic staging transaction.
    const firstPages=new Map();
    function putPage(actor,{kind,page,rows,pageCount,rowCount}) {
      const key=kind+'/'+page;
      if(compact){
        // Compare the entire export of EACH independently admitted actor,
        // never infer shared visibility from matching IDs or caller hints.
        if(actor===actors[0]){
          requireValue(!firstPages.has(key),'INVENTORY');
          firstPages.set(key,{rows,pageCount,rowCount});
          put('INSERT INTO bt_data_pages(gen,actor,kind,page,rows_json,page_count,row_count) VALUES(?,?,?,?,?,?,?)',
            actor,kind,page,rows,pageCount,rowCount);
        }else requireValue(equal(firstPages.get(key),{rows,pageCount,rowCount}),'VISIBILITY');
        return;
      }
      if(actor===actors[0])firstPages.set(key,rows);
      else if(firstPages.get(key)===rows) {
        put(`INSERT INTO bt_sync_pages(gen,actor,kind,page,rows_json,page_count,row_count)
          SELECT ?,?,kind,page,rows_json,?,? FROM bt_sync_pages
          WHERE gen=? AND actor=? AND kind=? AND page=?`,
          actor,pageCount,rowCount,gen,actors[0],kind,page);
        return;
      }
      put('INSERT INTO bt_sync_pages(gen,actor,kind,page,rows_json,page_count,row_count) VALUES(?,?,?,?,?,?,?)',
        actor,kind,page,rows,pageCount,rowCount);
    }
    let pageCount=0;
    if(renewal){
      requireValue(uuid(renewal.previous)&&uuid(renewal.payload)&&actors.includes(renewal.owner)&&
        Array.isArray(renewal.grants)&&renewal.grants.length===actors.length,'FENCE');
      for(const [i,row] of renewal.grants.entries()){
        requireValue(row.actor===actors[i]&&row.until===validUntil,'FENCE');
        put('INSERT INTO bt_grants(gen,actor,role,permissions,control,valid_until) VALUES(?,?,?,?,?,?)',
          row.actor,row.role,row.permissions,row.control,row.until);
      }
    }else for (const actor of actors){
      const count=await exportActor(loader,lease,scope,actor,catalog,index,put,putPage);
      if(compact)requireValue(count===firstPages.size&&count>=2,'VISIBILITY');
      pageCount+=count;
    }
    if(compact){
      if(renewal){
        put(`INSERT INTO bt_compact_links(gen,baseline,payload,owner,pins)
          SELECT ?,l.baseline,l.payload,l.owner,NULL FROM bt_compact_links l
          JOIN bt_generations g ON g.gen=l.gen AND g.state='active'
          WHERE l.gen=? AND l.payload=? AND l.baseline=? AND l.owner=?
           AND g.valid_until>unixepoch('subsec')*1000`,
          renewal.previous,renewal.payload,loader.d1Baseline,renewal.owner);
      }else{
        const pins=Array(catalog.length);
        for(const row of catalog)pins[index.positions.get(row.meta.id)]=row.pins;
        put('INSERT INTO bt_compact_links(gen,baseline,payload,owner,pins) VALUES(?,?,?,?,?)',
          loader.d1Baseline,gen,actors[0],json(pins));
      }
    }
    // Keep parent catalog rows ahead of all dependent reviews in the batch.
    const batch = compact?[]:catalog.map(({meta,selection,candidate,prepared,pins})=>statement(
      'INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins,menu_position) VALUES(?,?,?,?,?,?,?,?)',
      gen,meta.id,json(meta),json(selection),json(candidate),json(prepared),json(pins),index.positions.get(meta.id)));
    for (const row of grantsAndReviews) batch.push(row);
    await verify();
    // Invalidation blocks staging as well as active. The first INSERT will
    // then abort this entire batch, even in the gap after the fence check.
    batch.push(statement("UPDATE bt_generations SET state='blocked' WHERE org=? AND site=? AND state='active'",org,site));
    // Compact SQL checks the single physical page set before admitting
    // the link. Renewals require its previously sealed live predecessor.
    const countPages=syncLists&&!compact;
    batch.push(statement(seal(countPages),validUntil,actors.length,...(countPages?[pageCount]:[]),validUntil,gen));
    const results = await db.batch(batch);
    requireValue(results.length === batch.length && results.every(r => r.success) &&
      results.at(-1).meta.changes === 1,'ACTIVATION');
    if(initial)await initial.held();
    return {gen, plans:expectedPlans, actors:actors.length, validUntil};
  } catch (error) {
    await statement("UPDATE bt_generations SET state='blocked' WHERE gen=? AND state='staging'",gen).run();
    throw error;
  }
}

// Inject privileged dependencies only at process bootstrap. withExclusive
// holds the verified source fence through commit. exportSite returns the
// complete inventory plus actor IDs, never grants. authenticate supplies a
// verified subject, expiry and a scoped readV2(plan,compare) for both RPCs.
export function createPlanPublisher({db,writer,loader}) {
  return Object.freeze({
    async publishSite(org,site) {
      requireValue(arguments.length === 2 && uuid(org) && id(site),'SCOPE');
      requireValue(typeof writer?.withExclusive === 'function' && typeof writer.verifyFence === 'function' &&
        typeof loader?.exportSite === 'function' && typeof loader.authenticate === 'function','DISABLED');
      return writer.withExclusive({org,site},lease => publish(db,writer,loader,lease,org,site));
    },
    invalidateSite:(org,site) => invalidateSite(db,org,site),
  });
}

// Additional atomic conditions for the first post-import publication only.
// A live baseline, pending import, previous publication or later mutation
// rules out this branch, even if an earlier operator inspection succeeded.
const initialOnly=` AND EXISTS (
  SELECT 1 FROM bt_plan_writers w
  JOIN bt_generations b ON b.gen=w.d1_baseline AND b.org=w.org AND b.site=w.site
  JOIN bt_journal_commits j ON j.org=w.org AND j.site=w.site AND j.revision=0 AND j.sealed=1
  JOIN bt_sheet_commits s ON s.org=w.org AND s.site=w.site AND s.revision=0 AND s.sealed=1
  JOIN bt_plan_writers r ON r.nonce=j.nonce AND r.d1_baseline=w.d1_baseline
  JOIN bt_plan_writers t ON t.nonce=s.nonce AND t.d1_baseline=w.d1_baseline
  WHERE w.nonce=? AND w.org=? AND w.site=? AND w.d1_baseline=? AND w.d1_seed=0
    AND w.operation='publish' AND w.status='held' AND b.state='blocked'
    AND b.valid_until>unixepoch('subsec')*1000
    AND r.org=w.org AND r.site=w.site AND r.d1_seed=1 AND r.operation='mutate' AND r.status='released'
    AND t.org=w.org AND t.site=w.site AND t.d1_seed=0 AND t.operation='mutate' AND t.status='released'
    AND NOT EXISTS (SELECT 1 FROM bt_generations g WHERE g.org=w.org AND g.site=w.site AND g.state='active')
    AND NOT EXISTS (SELECT 1 FROM bt_plan_writers a WHERE a.org=w.org AND a.site=w.site
      AND a.d1_baseline IS NOT NULL AND a.nonce NOT IN (w.nonce,j.nonce,s.nonce))
    AND NOT EXISTS (SELECT 1 FROM bt_journal_commits a WHERE a.org=w.org AND a.site=w.site AND a.revision>0)
    AND NOT EXISTS (SELECT 1 FROM bt_sheet_commits a WHERE a.org=w.org AND a.site=w.site AND a.revision>0)
)`;

// Private offline capability. No identifier is taken from a request, lease,
// environment variable or options object. A copied header cannot publish.
// Normal publishSite always mints its own generation.
export function reserveInitialPlanTarget({db,org,site,baseline,approved,verifyHeld}) {
  requireValue(uuid(org)&&id(site)&&site!=='*'&&uuid(baseline)&&Array.isArray(approved)&&approved.length&&
    typeof verifyHeld==='function'&&typeof db?.prepare==='function','INITIAL_TARGET');
  const actors=new Map(structuredClone(approved).map(a=>[a.actor,a]));
  requireValue(actors.size===approved.length&&[...actors].every(([actor,a])=>uuid(actor)&&live(a.approvedUntil)&&
    (a.mediaUntil===undefined||live(a.mediaUntil)&&a.mediaUntil<=a.approvedUntil)),'INITIAL_TARGET');
  const generation=randomUUID();
  requireValue(generation!==baseline,'INITIAL_TARGET');
  const held=async()=>requireValue(await verifyHeld()===true&&[...actors.values()].every(a=>
    live(a.approvedUntil)&&(a.mediaUntil===undefined||live(a.mediaUntil))),'INITIAL_FENCE');
  let spent=false;
  return Object.freeze({generation,async publishOnce(writer,loader){
    requireValue(!spent&&arguments.length===2,'INITIAL_TARGET');
    spent=true;
    requireValue(loader?.d1Baseline===baseline&&typeof writer?.withExclusive==='function'&&
      typeof writer.verifyFence==='function'&&typeof loader.exportSite==='function'&&
      typeof loader.authenticate==='function','INITIAL_TARGET');
    await held();
    return writer.withExclusive({org,site},lease=>publish(db,writer,loader,lease,org,site,
      {generation,baseline,actors,held}));
  }});
}
