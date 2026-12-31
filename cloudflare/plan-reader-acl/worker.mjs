// The server authenticates every opening and supplies a fresh policy/version
// stamp. Packet retention is a storage bound and is never the revocation check.
const encoder = new TextEncoder();
const day = 86_400_000;
const maxPacket = 640_000;
const pathRead = '/v1/read', pathPublish = '/v1/publish';
const scopeFields = ['actor','stamp','target','kind'];
const allFields = [...scopeFields,'org','role','active','platform','scope','packet'];
const fresh = time => Math.abs(Date.now() - Number(time)) <= 10_000;
const hash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const packet = x => typeof x === 'string' && x.length > 0 && x.length <= maxPacket &&
  x.length % 4 !== 1 && !/[^A-Za-z0-9_-]/.test(x);
const readerOrigin = /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}\.workers\.dev$/;
const headers = { 'content-type':'application/json', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' };

function reply(status, body = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}
function permitted(role, active, platform, kind) {
  return active === true && typeof platform === 'boolean' &&
    typeof role === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(role) &&
    (role === 'super_admin') === platform &&
    (kind === 'pdf' ? role !== 'magasinier' :
      ['admin','super_admin','conducteur','chef_equipe'].includes(role));
}

async function limitedBody(req, max) {
  const size = req.headers.get('content-length');
  if (!req.body || (size !== null && (!/^[1-9]\d{0,6}$/.test(size) || Number(size) > max))) return;
  const reader = req.body.getReader();
  const bytes = new Uint8Array(size === null ? max : Number(size));
  let used = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (!value?.length || used + value.length > bytes.length) return;
      bytes.set(value, used);
      used += value.length;
    }
    if (used && (size === null || used === bytes.length)) return bytes.subarray(0, used);
  } finally { void reader.cancel().catch(() => {}); }
}

async function authenticate(req, env) {
  const h = req.headers, origin = env.ORIGIN;
  const time = h.get('x-bt-time'), sig = h.get('x-bt-sig');
  const path = req.url === origin + pathRead ? pathRead : req.url === origin + pathPublish ? pathPublish : '';
  if (req.method !== 'POST' || !path || !readerOrigin.test(origin) ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h.get('content-type') || '') ||
      h.has('content-encoding') || h.has('authorization') || h.has('cookie') ||
      !/^\d{13}$/.test(time) || !fresh(time) || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return;
  const publish = path === pathPublish;
  const bytes = await limitedBody(req, publish ? maxPacket + 2048 : 2048);
  if (!bytes || !fresh(time)) return;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, n => n.toString(16).padStart(2,'0')).join('');
  const signed = ['buildtrack-plan-acl-v1', origin, 'POST', path, time, hex].join('\n');
  const raw = sig.replace(/-/g,'+').replace(/_/g,'/') + '==';
  const signature = atob(raw);
  if (btoa(signature) !== raw || signature.length !== 64) return;
  const key = await crypto.subtle.importKey('spki', Uint8Array.from(atob(env.PUBLIC_KEY), c => c.charCodeAt(0)),
    {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if (!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,
    Uint8Array.from(signature,c => c.charCodeAt(0)),encoder.encode(signed))) return;
  const input = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const x = JSON.parse(input);
  const fields = publish ? allFields : scopeFields;
  // Flat schema. No accepted key or value contains a colon. Reject duplicate
  // fields (including escaped spellings) before trusting JSON.parse's result.
  if (!x || Array.isArray(x) || typeof x !== 'object' || Object.keys(x).length !== fields.length ||
      fields.some(k => !Object.hasOwn(x,k)) || input.split(':',fields.length+2).length !== fields.length + 1 ||
      ![x.actor,x.stamp,x.target].every(hash) || !['pdf','volume','compare'].includes(x.kind)) return;
  if (publish && (!hash(x.org) || x.org !== x.scope || !packet(x.packet) ||
      !permitted(x.role,x.active,x.platform,x.kind))) return;
  if (fresh(time)) return {x, publish, time};
}

const lookup = `SELECT m.mode, a.org, a.role, a.active, a.platform, g.scope, g.packet, g.issued
 FROM reader_mode m
 LEFT JOIN reader_members a ON a.actor = ? AND a.stamp = ?
 LEFT JOIN reader_grants g ON g.actor = ? AND g.stamp = ? AND g.target = ? AND g.kind = ?
 WHERE m.id = 1`;

// One primary transaction. A conflicting identity cannot replace an existing
// membership or create another grant under it. A retry of the same encrypted
// grant keeps the original packet and expiry even with a new encryption nonce.
async function resolve(db, x, publish) {
  const sql = db.withSession('first-primary');
  const {actor, stamp, target, kind, org, role, platform, scope} = x;
  const select = sql.prepare(lookup).bind(actor,stamp,actor,stamp,target,kind);
  if (!publish) return select.first();
  const now = Date.now(), cutoff = now - day;
  const result = await sql.batch([
    sql.prepare(`INSERT INTO reader_members(actor,stamp,org,role,active,platform,touched)
       VALUES (?,?,?,?,1,?,?)
       ON CONFLICT(actor,stamp) DO UPDATE SET touched = MAX(touched,excluded.touched)
       WHERE org = excluded.org AND role = excluded.role AND active = 1 AND platform = excluded.platform`)
      .bind(actor,stamp,org,role,Number(platform),now),
    sql.prepare(`INSERT INTO reader_grants(actor,stamp,target,kind,scope,packet,issued)
       SELECT actor,stamp,?,?,?,?,? FROM reader_members
       WHERE actor = ? AND stamp = ? AND org = ? AND role = ? AND active = 1 AND platform = ?
       ON CONFLICT(actor,stamp,target,kind) DO UPDATE SET packet = excluded.packet, issued = excluded.issued
       WHERE scope = excluded.scope AND issued <= ?`)
      .bind(target,kind,scope,x.packet,now,actor,stamp,org,role,Number(platform),cutoff),
    sql.prepare(`DELETE FROM reader_grants WHERE rowid IN
       (SELECT rowid FROM reader_grants WHERE issued <= ? ORDER BY issued LIMIT 4)`).bind(cutoff),
    sql.prepare(`DELETE FROM reader_members WHERE rowid IN
       (SELECT rowid FROM reader_members WHERE touched <= ? ORDER BY touched LIMIT 4)
       AND NOT EXISTS (SELECT 1 FROM reader_grants g
         WHERE g.actor = reader_members.actor AND g.stamp = reader_members.stamp)`).bind(cutoff),
    select
  ]);
  if (result.length !== 5 || result.some(r => !r.success)) throw Error('Read unavailable');
  return result[4].results[0];
}

export default {
  async fetch(req, env) {
    if (!env?.READER || typeof env.PUBLIC_KEY !== 'string' || env.PUBLIC_KEY.length > 512 ||
        !readerOrigin.test(env.ORIGIN)) return reply(503);
    const auth = await authenticate(req,env).catch(() => null);
    if (!auth || req.signal.aborted) return reply(403);
    const {x,publish,time} = auth;
    try {
      const row = await resolve(env.READER, x, publish);
      if (!fresh(time) || req.signal.aborted || !['shadow','live'].includes(row?.mode)) return reply(503);
      if (row.org !== null && (!hash(row.org) || ![0,1].includes(row.platform) ||
          !permitted(row.role,row.active === 1,row.platform === 1,x.kind))) return reply(403);
      if (publish && (row.org !== x.org || row.role !== x.role || row.platform !== Number(x.platform))) return reply(403);
      if (row.packet === null) return publish ? reply(403) : reply(404,{miss:true});
      if (!hash(row.org) || row.org !== row.scope || !packet(row.packet) ||
          !Number.isSafeInteger(row.issued) || row.issued > Date.now() + 10_000) return reply(403);
      if (row.issued <= Date.now() - day) return publish ? reply(503) : reply(404,{miss:true});
      return reply(200,{packet:row.packet,mode:row.mode});
    } catch { return reply(503); }
  }
};
