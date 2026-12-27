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
async function exportActor(loader, lease, scope, actor, catalog, index, put) {
  const reader = await loader.authenticate(lease, actor);
  const deadline = reader?.validUntil;
  requireValue(reader?.actor === actor && live(deadline) && typeof reader.readV2 === 'function', 'SESSION');
  let policy;
  for (const {meta:{id:plan},selection,candidate,prepared,pins} of catalog) {
    let review;
    for (const compare of [false,true]) {
      const {visible, service} = snapshot(await reader.readV2(plan,compare));
      const {user_id,organization_id,membership_status,role,permissions_override} = service.authority;
      const authority = {user_id,organization_id,membership_status,role,permissions_override};
      const {org, site, siteName, ai} = scope;
      if (!policy) {
        requireValue(user_id === actor && organization_id === org && membership_status === 'active' &&
          ['admin','super_admin','conducteur','chef_equipe'].includes(role) &&
          record(permissions_override) && Object.values(permissions_override).every(x => typeof x === 'boolean') &&
          typeof service.control?.enabled === 'boolean', 'POLICY');
        policy = {authority, control:service.control};
        put('INSERT INTO bt_grants(gen,actor,role,permissions,control,valid_until) VALUES(?,?,?,?,?,?)',
          actor,role,json(permissions_override),json(service.control),Math.min(deadline,scope.validUntil));
      }
      if (!compare) {
        if (!index.menu) bindMenu(index,visible?.plans);
        review = service.review;
        checkReview(review,plan,index.assets);
      }
      requireValue(equal(visible,{
        actor,org,site:compare ? {id:site} : {id:site,name:siteName},
        plan:selection,plans:compare ? index.compact : index.menu,pins:compare ? [] : pins,
      }), 'VISIBILITY');
      requireValue(equal({...service,authority},{
        ...policy,project:site,plan,uri:selection.uri,uploaded_at:selection.uploaded_at,
        revision_number:selection.revision_number,candidates:[candidate],enabled:ai,prepared,
        review:compare ? {...review,examples:[]} : review,
      }), 'SERVICE');
    }
    put('INSERT INTO bt_review(gen,actor,plan,review) VALUES(?,?,?,?)',actor,plan,json(review));
  }
  if(!scope.syncLists) return 0;
  // Super admins request an unscoped mobile list. A single-tenant snapshot
  // must never stand in for that broader request.
  requireValue(policy.authority.role!=='super_admin' && live(deadline) &&
    typeof reader.readSyncLists==='function','SYNC_DISABLED');
  const pages=mobilePages(snapshot(await reader.readSyncLists()),{actor,org:scope.org,site:scope.site,control:policy.control});
  requireValue(live(deadline),'SESSION');
  for(const {kind,page,rows,pageCount,rowCount} of pages) {
    put('INSERT INTO bt_sync_pages(gen,actor,kind,page,rows_json,page_count,row_count) VALUES(?,?,?,?,?,?,?)',
      actor,kind,page,rows,pageCount,rowCount);
  }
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

async function publish(db,writer,loader,lease,org,site) {
  const {siteName,ai,expectedPlans,expectedPins,validUntil} = lease ?? {};
  const scope = {org,site,siteName,ai,expectedPlans,expectedPins,validUntil};
  const verify = async () => {
    requireValue(lease?.org === org && lease.site === site && lease.validUntil === validUntil &&
      await writer.verifyFence(lease) === true && live(validUntil), 'FENCE');
  };
  await verify();
  requireValue(text(siteName) && typeof ai === 'boolean' &&
    Number.isInteger(expectedPlans) && expectedPlans > 0 && expectedPlans <= 500 &&
    Number.isInteger(expectedPins) && expectedPins >= 0 && expectedPins <= expectedPlans*500, 'HEADER');
  const gen = randomUUID();
  const statement = (sql,...args) => db.prepare(sql).bind(...args);
  const reserved = await statement(reserve,gen,org,site,siteName,Number(ai),expectedPlans,expectedPins,org,site).run();
  // A single generated key is inserted. D1 includes the coordinator's
  // reservation trigger in meta.changes, while sqlite3_changes excludes it.
  requireValue(reserved.success && Number.isSafeInteger(reserved.meta.changes) && reserved.meta.changes>0,'BUSY');
  try {
    const {catalog,actors,syncLists=false} = snapshot(await loader.exportSite(lease));
    requireValue(typeof syncLists==='boolean','SYNC_DISABLED');
    scope.syncLists=syncLists;
    const index = checkCatalog(scope,catalog);
    requireValue(Array.isArray(actors) && actors.length && actors.every(uuid) &&
      new Set(actors).size === actors.length,'ACTORS');
    const grantsAndReviews = [];
    const put = (sql,...args) => grantsAndReviews.push(statement(sql,gen,...args));
    let pageCount=0;
    for (const actor of actors) pageCount+=await exportActor(loader,lease,scope,actor,catalog,index,put);
    // Keep parent catalog rows ahead of all dependent reviews in the batch.
    const batch = catalog.map(({meta,selection,candidate,prepared,pins})=>statement(
      'INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins,menu_position) VALUES(?,?,?,?,?,?,?,?)',
      gen,meta.id,json(meta),json(selection),json(candidate),json(prepared),json(pins),index.positions.get(meta.id)));
    for (const row of grantsAndReviews) batch.push(row);
    await verify();
    // Invalidation blocks staging as well as active. The first INSERT will
    // then abort this entire batch, even in the gap after the fence check.
    batch.push(statement("UPDATE bt_generations SET state='blocked' WHERE org=? AND site=? AND state='active'",org,site));
    batch.push(statement(seal(syncLists),validUntil,actors.length,...(syncLists?[pageCount]:[]),validUntil,gen));
    const results = await db.batch(batch);
    requireValue(results.length === batch.length && results.every(r => r.success) &&
      results.at(-1).meta.changes === 1,'ACTIVATION');
    return {gen, plans:catalog.length, actors:actors.length, validUntil};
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
