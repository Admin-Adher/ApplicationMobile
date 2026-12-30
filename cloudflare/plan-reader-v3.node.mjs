import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Replace just the database module in a disposable copy. The Worker itself
// runs unmodified, including its Web Crypto verification of the Node MAC.
async function isolatedWorker() {
  const dir = await mkdtemp(join(tmpdir(), 'plan-reader-test-'));
  try {
    const file = join(dir, 'plan-reader-v3.mjs');
    await copyFile(new URL('./plan-reader-v3.mjs', import.meta.url), file);
    await writeFile(join(dir, 'plan-projection-v3.mjs'),
      'export const readProjection = (db, input, now) => db.read(input, now);');
    return (await import(pathToFileURL(file).href)).default;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const worker = await isolatedWorker();
const endpoint = '/private/plan-v3/read';
const secret = randomBytes(32).toString('hex');
const query = {
  actor: '11111111-1111-4111-8111-111111111111', org: '22222222-2222-4222-8222-222222222222',
  site: 'Example A', plan: 'Étage "A" : 03', compare: false,
};
const result = { visible: { actor: query.actor }, service: { project: query.site } };
function signed({ path = endpoint, method = 'POST', raw = JSON.stringify(query), body = raw,
  time = String(Date.now()), nonce = randomBytes(16).toString('hex'), key = secret, headers = {},
  scheme = 'https', separator = '\n' } = {}) {
  const digest = createHash('sha256').update(raw).digest('hex');
  const signature = createHmac('sha256', key).update([method, path, time, nonce, digest].join(separator)).digest('hex');
  return new Request(scheme + '://reader.invalid' + path, { method, headers: {
    'content-type': 'application/json; charset=utf-8', 'x-bt-time': time, 'x-bt-nonce': nonce,
    'x-bt-sig': signature, ...headers,
  }, body: ['GET','HEAD'].includes(method) ? undefined : body });
}
function database(read = () => result) {
  const calls = [];
  return { calls, env: { PLAN_READER_SECRET: secret, PLAN_DB: {
    read(input, now) { calls.push({input, now}); return read(input, now); },
  } } };
}
async function run(request, env, status) {
  const response = await worker.fetch(request, env);
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  if (status === 200) return response.json();
  assert.equal(await response.text(), '');
}

for (const compare of [false, true]) {
  test('signed read with raw UTF-8 bytes, compare=' + compare, async () => {
    const input = { ...query, compare, site: '🗺'.repeat(255) };
    const raw = JSON.stringify(input, null, 2);
    const { env, calls } = database(() => ({ ...result, unrelated: 'excluded' }));
    const before = Date.now();
    const response = await run(signed({ raw, headers: { 'content-length': String(Buffer.byteLength(raw)) } }), env, 200);
    assert.deepEqual(response, result);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].input, input);
    assert.ok(calls[0].now >= before && calls[0].now <= Date.now());
  });
}

test('invalid signatures, missing dedicated key and stale requests never touch D1', async () => {
  const { env, calls } = database();
  for (const bad of [undefined, 'A'.repeat(64), secret.slice(1), secret + 'a']) {
    await run(signed(), { ...env, STORE_SECRET: secret, PLAN_READER_SECRET: bad }, 403);
  }
  for (const options of [
    { key: Buffer.from(secret, 'hex') }, { key: secret + 'x' }, { separator: '|' },
    { body: JSON.stringify({ ...query, compare: true }) }, { body: ' ' + JSON.stringify(query) },
    { time: String(Date.now() - 21000) }, { time: String(Date.now() + 21000) }, { time: 'now' },
    { nonce:'A'.repeat(32) }, { nonce: '0'.repeat(31) }, { headers: { 'x-bt-nonce': '0'.repeat(32) } },
    { headers: { 'x-bt-sig': '0'.repeat(64) } }, { headers: { 'x-bt-sig': '' } },
    { headers: { 'x-bt-time': '' } },
  ]) await run(signed(options), env, 403);
  assert.equal(calls.length, 0);
});

test('rejects routes, methods, non-JSON, oversized and inconsistent body lengths before D1', async () => {
  const { env, calls } = database();
  for (const method of ['GET','HEAD','PUT','PATCH','DELETE','OPTIONS']) await run(signed({method}), env, 403);
  for (const path of [endpoint+'/',endpoint+'?',endpoint+'?plan=elsewhere','/private/plan-v3/write']) {
    await run(signed({path}), env, 403);
  }
  for (const options of [
    { scheme:'http' }, { headers:{'content-type':'text/plain'} }, { headers:{'content-length':'12'} },
    { headers:{'content-length':'4097'} }, { raw:' '.repeat(4096)+JSON.stringify(query) }, { raw:'' },
  ]) await run(signed(options),env,403);
  assert.equal(calls.length, 0);
});

test('authentic but invalid scope, types, duplicate keys and UTF-8 are denied', async () => {
  const { env, calls } = database();
  for (const diff of [
    { actor: 'x' }, { org: [query.org] }, { org: 'x' }, { actor: undefined }, { site: '' },
    { plan: '' }, { plan:'a'.repeat(256) }, { plan:'\u0000' }, { site:'x\n' }, { site:'\u007f' },
    { site:'\ud800' }, { plan:1 }, { site:null }, { compare:'false' }, { compare:0 }, { extra:true },
  ]) await run(signed({raw:JSON.stringify({...query,...diff})}),env,403);
  for (const raw of ['null','[]','{', JSON.stringify(query).replace('{','{"pl\\u0061n":"x",'),
    Buffer.concat([Buffer.from('{"site":"'), Buffer.from([255]), Buffer.from('",'+JSON.stringify({...query,site:undefined}).slice(1))])]) {
    await run(signed({raw}),env,403);
  }
  assert.equal(calls.length,0);
});

test('missing approval, partial results and backend errors never leak data', async () => {
  for (const value of [null, undefined, {visible:{}}, {service:{}}, {service:[],visible:{}}]) {
    const { env, calls }=database(()=>value);
    await run(signed(),env,403);
    assert.equal(calls.length,1);
  }
  const {env}=database(()=>{throw Error('do not expose');});
  await run(signed(),env,503);
  await run(signed(),{...env,PLAN_DB:undefined},503);
});

test('a repeated valid envelope cannot reuse a previous grant after revocation', async () => {
  let active=true;
  const { env, calls }=database(()=>active?result:null);
  const request=signed();
  assert.deepEqual(await run(request.clone(),env,200),result);
  active=false;
  await run(request,env,403);
  assert.equal(calls.length,2);
});
