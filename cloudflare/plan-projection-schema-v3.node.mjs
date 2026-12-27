// SQL invariants exercised against SQLite locally, with no D1 connection.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { invalidateSite } from './plan-projection-v3.mjs'

const schema = readFileSync(new URL('./plan-projection-v3.sql', import.meta.url), 'utf8')
const ORG = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const USER = '00000000-0000-4000-8000-000000000003'
const SECOND = '00000000-0000-4000-8000-000000000004'
const site = 'test-site'
const expires = 2000000000000
const json = JSON.stringify

function database(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(schema)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const state = gen => db.prepare('SELECT state FROM bt_generations WHERE gen=?').get(gen)?.state
  const stage = (gen, { org=ORG, chantier=site, plans=1, pins=0, status='staging' }={}) =>
    run(`INSERT INTO bt_generations(gen, org, site, site_name, ai, expected_plans, expected_pins, state)
         VALUES (?,?,?,'Test',0,?,?,?)`, gen, org, chantier, plans, pins, status)
  const catalog = (gen, id='p', overrides={}) => {
    const { meta={id}, selection={id}, candidate={resource_id:id}, prepared={version:2}, pins=[] } = overrides
    run(`INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins)
         VALUES (?,?,?,?,?,?,?)`, gen, id, ...[meta, selection, candidate, prepared, pins].map(x => json(x)))
  }
  const grant = (gen, actor=USER, {role='admin', permissions={}, control={enabled:false}}={}) =>
    run(`INSERT INTO bt_grants(gen, actor, role, permissions, control, valid_until)
         VALUES (?,?,?,?,?,?)`, gen, actor, role, json(permissions), json(control), expires)
  const review = (gen, actor=USER, id='p', value={}) =>
    run('INSERT INTO bt_review(gen,actor,plan,review) VALUES (?,?,?,?)', gen, actor, id, json(value))
  const ready = (gen, opts) => { stage(gen,opts); catalog(gen); grant(gen); review(gen) }
  const activate = (gen, until=expires) =>
    run("UPDATE bt_generations SET state='active', valid_until=? WHERE gen=?", until, gen)
  const block = gen => run("UPDATE bt_generations SET state='blocked' WHERE gen=?", gen)
  return { db, run, state, stage, catalog, grant, review, ready, activate, block }
}

function denied(fn) {
  // Reject false positives from SQL typos, missing tables or invalid bindings.
  assert.throws(fn, error => error.code === 'ERR_SQLITE_ERROR' && (error.errcode & 255) === 19)
}

test('schema is repeatable and generations start exclusively in staging', t => {
  const { db, stage, state } = database(t)
  db.exec(schema)
  for (const opts of [{status:'active'}, {status:'blocked'}, {plans:0}, {plans:501}, {pins:-1}])
    denied(() => stage('bad',opts))
  assert.equal(state('bad'), undefined)
  stage('good')
  assert.equal(state('good'), 'staging')
})

test('activation requires the expected plans, exact pin count and every review for every actor', t => {
  const { stage, catalog, grant, review, activate, state } = database(t)
  stage('g', {plans:2,pins:1})
  denied(() => activate('g'))
  catalog('g', 'p', {pins:[{id:'one'}]})
  denied(() => activate('g'))
  catalog('g', 'q')
  denied(() => activate('g'))
  grant('g')
  grant('g',SECOND)
  review('g')
  review('g',USER,'q')
  review('g',SECOND)
  denied(() => review('g',SECOND))
  denied(() => activate('g'))
  assert.equal(state('g'), 'staging')
  review('g',SECOND,'q')
  denied(() => activate('g',0))
  activate('g')
  assert.equal(state('g'), 'active')
})

test('incomplete and excessive inventories cannot pass the publication gate', t => {
  const { ready, activate, catalog, review, state } = database(t)
  ready('short', {plans:2})
  ready('pins', {pins:1})
  ready('extra')
  catalog('extra','q')
  review('extra',USER,'q')
  for (const gen of ['short','pins','extra']) {
    denied(() => activate(gen))
    assert.equal(state(gen), 'staging')
  }
})

test('a different generation cannot supply a missing plan or actor', t => {
  const { stage, grant, catalog, review, ready, activate } = database(t)
  ready('A')
  stage('B')
  grant('B',SECOND)
  catalog('B','q')
  denied(() => review('B',SECOND,'p'))
  denied(() => review('B',USER,'q'))
  denied(() => review('B',SECOND,'q',[]))
  denied(() => activate('B'))
  denied(() => grant('missing'))
  denied(() => catalog('missing'))
})

test('foreign IDs, old prepared format and invalid pin sets are rejected before activation', t => {
  const { stage, catalog } = database(t)
  stage('A')
  for (const invalid of [{meta:{}}, {meta:{id:'q'}}, {selection:{id:'q'}},
    {candidate:{resource_id:'q'}}, {prepared:{version:1}}, {pins:{}}, {pins:Array(501).fill({})}])
    denied(() => catalog('A','p',invalid))
  for (const invalid of [{meta:{id:123}}, {selection:{id:123}}, {candidate:{resource_id:123}}])
    denied(() => catalog('A','123',invalid))
  catalog('A')
  denied(() => catalog('A'))
})

test('roles, permission objects and explicit booleans are required for every grant', t => {
  const { stage, grant } = database(t)
  stage('g')
  for (const invalid of [{role:'guest'}, {permissions:[]}, {control:{enabled:1}},
    {permissions:{read:true,edit:0}}, {permissions:{read:'true'}},
    {control:{enabled:'true'}}, {control:{}}, {control:{enabled:null}}])
    denied(() => grant('g',USER,invalid))
  grant('g',USER,{permissions:{read:true,edit:false}})
  denied(() => grant('g'))
})

test('INSERT OR REPLACE cannot reuse a reserved generation and discard its data', t => {
  const { run, ready, activate, state, block, db } = database(t)
  ready('g')
  for (const expected of ['staging','active','blocked']) {
    if (expected==='active') activate('g')
    if (expected==='blocked') block('g')
    denied(() => run(`INSERT OR REPLACE INTO bt_generations(gen, org, site, site_name, ai, expected_plans, expected_pins)
                      VALUES ('g', ?, ?, 'Test', 0, 1, 0)`, ORG, site))
    assert.equal(state('g'), expected)
    assert.equal(db.prepare('SELECT count(*) AS n FROM bt_review').get().n, 1)
  }
})

test('removing a grant removes only the revoked actor reviews and cannot silently regrant', t => {
  const { run, ready, grant, review, activate, db } = database(t)
  ready('g')
  grant('g',SECOND)
  review('g',SECOND)
  activate('g')
  run('DELETE FROM bt_grants WHERE gen=? AND actor=?','g', USER)
  denied(() => grant('g',USER))
  assert.deepEqual(db.prepare('SELECT actor FROM bt_review').all().map(row => row.actor), [SECOND])
})

test('a published generation cannot be extended, mutated or granted to another actor', t => {
  const { run, ready, activate, catalog, grant, review, state } = database(t)
  ready('g')
  activate('g')
  denied(() => activate('g',expires+1))
  denied(() => catalog('g','more'))
  denied(() => grant('g',SECOND))
  denied(() => review('g'))
  for (const sql of [
    "UPDATE bt_generations SET state='staging'",
    "UPDATE bt_generations SET org='other',state='blocked'",
    "UPDATE bt_catalog SET pins='[{}]'",
    "UPDATE bt_grants SET role='super_admin'",
    "UPDATE bt_review SET review='{}'",
    'DELETE FROM bt_catalog'
  ]) denied(() => run(sql))
  assert.equal(state('g'), 'active')
})

test('only one active generation per tenant and site, independent of other sites', t => {
  const { ready, activate, state, block, db } = database(t)
  ready('live')
  ready('new')
  ready('tenant', {org:OTHER})
  ready('site', {chantier:'other-site'})
  for (const gen of ['live','tenant','site']) activate(gen)
  denied(() => activate('new'))
  assert.equal(state('new'),'staging')
  db.exec('BEGIN')
  block('live')
  activate('new')
  db.exec('COMMIT')
  assert.equal(state('live'),'blocked')
  for (const gen of ['new','tenant','site']) assert.equal(state(gen),'active')
  denied(() => activate('live'))
})

test('revocation blocks pending exports and current data in one statement, scoped to the site', async t => {
  const { db, ready, activate, state } = database(t)
  let writes = 0
  const d1 = {
    prepare(sql) {
      const statement = db.prepare(sql)
      return { bind: (...args) => ({ run() {
        writes++
        return {success:true, meta:statement.run(...args)}
      } }) }
    }
  }
  ready('live')
  ready('pending')
  ready('pending2')
  ready('tenant', {org:OTHER})
  ready('site', {chantier:'other-site'})
  for (const gen of ['live','tenant','site']) activate(gen)
  await assert.rejects(invalidateSite(d1,'',site))
  await assert.rejects(invalidateSite(d1,ORG,''))
  assert.equal(writes,0)
  assert.equal(await invalidateSite(d1,ORG,site), 3)
  assert.equal(writes,1)
  for (const gen of ['live','pending','pending2']) {
    assert.equal(state(gen),'blocked')
    denied(() => activate(gen))
  }
  for (const gen of ['tenant','site']) assert.equal(state(gen),'active')
  assert.equal(await invalidateSite(d1,ORG,site), 0)
})

test('interrupted activation rolls back a batch, and committed blocks are irreversible', t => {
  const { ready, activate, block, state, grant, catalog, db } = database(t)
  ready('live')
  activate('live')
  ready('draft',{plans:2})
  db.exec('BEGIN')
  block('live')
  denied(() => activate('draft'))
  db.exec('ROLLBACK')
  assert.equal(state('live'),'active')
  assert.equal(state('draft'),'staging')
  block('live')
  block('draft')
  for (const gen of ['live','draft']) {
    assert.equal(state(gen),'blocked')
    denied(() => activate(gen))
    denied(() => grant(gen,SECOND))
    denied(() => catalog(gen,'q'))
  }
})

test('the one-time menu migration preserves legacy active rows and enforces complete new positions',t=>{
  const {db,run,stage,ready,activate,state,catalog,grant,review}=database(t)
  // Recreate the prior schema with its immutability and foreign-key guards.
  db.exec('DROP TRIGGER bt_menu_position; DROP INDEX bt_menu_order; ALTER TABLE bt_catalog DROP COLUMN menu_position')
  ready('legacy')
  activate('legacy')
  db.exec(readFileSync(new URL('./plan-menu-order-v3.sql',import.meta.url),'utf8'))
  assert.equal(state('legacy'),'active')
  assert.equal(db.prepare("SELECT menu_position FROM bt_catalog WHERE gen='legacy'").get().menu_position,null)
  denied(()=>run("UPDATE bt_catalog SET menu_position=0 WHERE gen='legacy'"))
  const at=(gen,id,index)=>run(`INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins,menu_position)
    VALUES(?,?,json_object('id',?),json_object('id',?),json_object('resource_id',?),'{"version":2}','[]',?)`,
    gen,id,id,id,id,index)
  stage('fresh',{plans:2,chantier:'other'})
  for(const position of [-1,0.5,2,500,'invalid']) denied(()=>at('fresh','b',position))
  at('fresh','b',0)
  denied(()=>at('fresh','a',0))
  denied(()=>catalog('fresh','a'))
  at('fresh','a',1)
  grant('fresh')
  review('fresh',USER,'b')
  review('fresh',USER,'a')
  activate('fresh')
  assert.equal(state('fresh'),'active')
  stage('partial',{plans:2})
  catalog('partial','a')
  denied(()=>at('partial','b',1))
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
})
