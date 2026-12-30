// Run in a disposable Node 24 process. Use the actual plan cache and PDF
// grant validator, isolated from the application and all external services.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { actor, plan, state, syntheticFetch } from './cold-pdf-adapters.mjs';
import { coldPilotSource } from './cold-pdf.mjs';

const read = name => readFileSync(new URL('../../lib/'+name+'.ts',import.meta.url),'utf8');
const original = read('planCache');
const cold = coldPilotSource(original);
assert.throws(() => coldPilotSource(cold), /entry point changed/);
assert.throws(() => coldPilotSource(original+original), /entry point changed/);
const sources = new Map([
  ['fixture:normal',original], ['fixture:cold',cold], ['fixture:media',read('nativePlanMediaV3')],
]);
const adapters = new URL('./cold-pdf-adapters.mjs',import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (sources.has(specifier)) return {shortCircuit:true,url:specifier};
    if (!sources.has(context.parentURL)) return next(specifier,context);
    return {shortCircuit:true,url:specifier==='./nativePlanMediaV3' ? 'fixture:media' : adapters};
  },
  load(url,context,next) {
    if (!sources.has(url)) return next(url,context);
    return {shortCircuit:true,format:'module-typescript',source:sources.get(url)};
  },
});
globalThis.fetch = syntheticFetch;
process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_ORG = actor.organizationId;
process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_SITE = plan.chantierId;
const app = await import('fixture:normal');
const measured = await import('fixture:cold');
const current = () => true;
const open = async (module,online=true) => (await module.openPilotPdf(actor,plan,online,current)).localUri;
const counts = (requests,downloads) => assert.deepEqual([state.requests,state.downloads],[requests,downloads]);

// A pre-existing file is genuinely reusable outside the cold measurement.
await measured.syncPilotPdfs(actor,[plan],current);
assert.ok(state.transfers>0);
const first = await open(app,false);
assert.equal(await open(app),first);
counts(2,1);
// Both the earlier download and a later warm hit must be ignored, even when
// the grant, asset, account and revision are unchanged.
await assert.rejects(open(measured,false));
counts(2,1);
const second = await open(measured);
const third = await open(measured);
counts(4,3);
assert.notEqual(first,second);
assert.notEqual(second,third);
assert.equal(state.disk.get(third),'synthetic PDF 3');
assert.ok(!state.disk.has(first) && !state.disk.has(second));
assert.equal(await open(app,false),third);
await measured.syncPilotPdfs(actor,[plan],current);
counts(4,3);
// Neither stale accounts nor failures may fall back to a previously cached file.
state.owner = 'other';
await assert.rejects(open(measured));
counts(4,3);
state.owner = actor.id;
state.broken = true;
await assert.rejects(open(measured));
await assert.rejects(open(app,false));
counts(5,4);
state.broken = false;
await open(measured);
state.denied = true;
await assert.rejects(open(measured));
await assert.rejects(open(app,false));
counts(7,5);
console.log('V3: fresh foreground PDF downloads, background reuse and access denial verified in memory');
