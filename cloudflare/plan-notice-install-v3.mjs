// Offline operator only. No HTTP, event, credentials, recipient or transport.
// This list is for ONE atomic SQL batch on a disconnected compact primary.
// Keep whole trigger definitions intact. Do not retry an uncertain commit.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';

const sources=[
  ['reminders','31a111e9d3f7cb00657089f519ae4c1bf607f4a8a04d247e5b3377401cbe2c58'],
  ['notice-relay','2f9d5c4085cce25a28d765b50fe9bd152870896ebcf680c5aef25a4e12d1c950'],
  ['notice-provider','d6f8500eba899df3ba82c7b29d931994252aa9c7dfe7adf2c72bc6a4f079e0d5'],
];
const check=v=>{if(!v)throw Error('NOTICE_INSTALL_CLOSED');};
const load=name=>readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
const definitions=s=>[...s.matchAll(/^CREATE (TABLE|VIEW|INDEX|TRIGGER) (?:IF NOT EXISTS )?(bt_[a-z0-9_]+)/gm)]
  .map(([,kind,name])=>[kind.toLowerCase(),name]);

// The two prior CHECKs are created by the compact migration. A missing
// compact layout fails before the first CREATE. D1 must roll back this
// marker and all DDL together on any subsequent failure.
const preflight=`INSERT INTO bt_compact_install(ok)
SELECT CASE WHEN
 (SELECT count(*) FROM bt_compact_install WHERE ok=1)=2
 AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name GLOB 'bt_notice_*')
 AND NOT EXISTS(SELECT 1 FROM json_each(?4) e WHERE NOT EXISTS(
   SELECT 1 FROM sqlite_schema s WHERE s.type=json_extract(e.value,'$[0]') AND s.name=json_extract(e.value,'$[1]')))
 AND (SELECT count(*) FROM bt_generations)=1
 AND (SELECT count(*) FROM bt_plan_writers WHERE d1_seed=1)=1
 AND NOT EXISTS(SELECT 1 FROM bt_plan_writers WHERE status!='released' OR d1_baseline IS NOT ?3
   OR org IS NOT ?1 OR site IS NOT ?2)
 AND (SELECT count(*) FROM bt_journal_commits)=1 AND (SELECT count(*) FROM bt_sheet_commits)=1
 AND NOT EXISTS(SELECT 1 FROM bt_compact_links)
 AND EXISTS(SELECT 1 FROM bt_generations b
   JOIN bt_plan_writers w ON w.org=b.org AND w.site=b.site AND w.d1_baseline=b.gen
   JOIN bt_photo_sets p ON p.org=b.org AND p.site=b.site AND p.baseline=b.gen AND p.sealed=1
   JOIN bt_journal_commits j ON j.nonce=w.nonce AND j.org=b.org AND j.site=b.site AND j.sealed=1 AND j.revision=0
   JOIN bt_sheet_commits h ON h.org=b.org AND h.site=b.site AND h.sealed=1 AND h.revision=0
   WHERE b.org=?1 AND b.site=?2 AND b.gen=?3 AND b.state='blocked' AND b.valid_until>unixepoch('subsec')*1000
   AND w.d1_seed=1 AND w.status='released'
   AND EXISTS(SELECT 1 FROM bt_grants WHERE gen=b.gen)
   AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen=b.gen AND NOT EXISTS(
     SELECT 1 FROM bt_compact_complete c WHERE c.baseline=b.gen AND c.actor=a.actor)))
 THEN 1 ELSE 0 END`;

const postflight=`INSERT INTO bt_compact_install(ok)
SELECT CASE WHEN (SELECT count(*) FROM bt_compact_install WHERE ok=1)=3
 AND (SELECT count(*) FROM sqlite_schema WHERE name GLOB 'bt_notice_*')=json_array_length(?1)
 AND NOT EXISTS(SELECT 1 FROM json_each(?1) e WHERE NOT EXISTS(
   SELECT 1 FROM sqlite_schema s WHERE s.type=json_extract(e.value,'$[0]') AND s.name=json_extract(e.value,'$[1]')))
 AND NOT EXISTS(SELECT 1 FROM bt_notice_live)
 AND NOT EXISTS(SELECT 1 FROM bt_notice_private)
 AND NOT EXISTS(SELECT 1 FROM bt_notice_current)
 AND NOT EXISTS(SELECT 1 FROM bt_notice_submittable)
 AND NOT EXISTS(SELECT 1 FROM bt_notice_relay_ready)
 THEN 1 ELSE 0 END`;

export function compactNoticeBatch({org,site,baseline}={}){
  check(uuid(org)&&id(site)&&site!=='*'&&uuid(baseline));
  const compact=definitions(load('compact'));
  check(compact.length===25);
  const items=sources.flatMap(([name,pin])=>{
    const source=load(name);
    check(createHash('sha256').update(source).digest('hex')===pin);
    return source.replace(/^--.*$/gm,'').trim().split(/\n(?=CREATE )/).map(s=>s.trim());
  });
  const expected=definitions(items.join('\n'));
  check(items.length===66&&expected.length===items.length&&new Set(expected.map(x=>x[1])).size===items.length);
  check(items.every(s=>/^CREATE (TABLE|VIEW|INDEX|TRIGGER) IF NOT EXISTS bt_notice_/.test(s)&&s.endsWith(';')));
  return [{sql:preflight,params:[org,site,baseline,JSON.stringify(compact)]},
    ...items.map(sql=>({sql,params:[]})),{sql:postflight,params:[JSON.stringify(expected)]}];
}
