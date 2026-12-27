// Memory-only Android adapters. No native filesystem, real session or network.
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

export const actor = {id:'11111111-2222-4333-8444-555555555555', role:'conducteur',
  organizationId:'33333333-2222-4333-8444-555555555555'};
const assetId = '22222222-2222-4333-8444-555555555555';
export const plan = {id:'test', chantierId:'fixture', fileType:'pdf', uri:'btmedia://'+assetId};
export const state = {disk:new Map(), owner:actor.id, requests:0, downloads:0, transfers:0, denied:false, broken:false};
export const Platform = {OS:'android'};
export const currentMediaCacheUserId = () => state.owner;
export const nativePlanSyncV3 = () => true;
export const getSupabaseAuthenticatedSession = async () => ({userId:state.owner, accessToken:'fixture'});
export const canonicalApiBaseUrl = () => 'https://fixture.invalid';
export const privateMediaClientHeaders = () => ({});
const url = 'https://fixture.r2.cloudflarestorage.com/test.pdf?X-Amz-Expires=120&X-Amz-Signature='+'1'.repeat(64);
export async function syntheticFetch(endpoint, init) {
  assert.equal(endpoint, canonicalApiBaseUrl()+'/api/plan-media-v3');
  assert.equal(init.cache,'no-store');
  assert.equal(init.headers.Authorization,'Bearer fixture');
  assert.deepEqual(JSON.parse(init.body),{site:plan.chantierId, plans:[{id:plan.id, ref:plan.uri}]});
  state.requests++;
  if (state.denied) return new Response(null,{status:403});
  return Response.json({assets:[{ref:plan.uri,assetId,url,expiresAt:Date.now()+100_000}]});
}

export { randomUUID };
export const CryptoDigestAlgorithm = {SHA256:'sha256'};
export const digestStringAsync = async (alg,text) => createHash(alg).update(text).digest('hex');
export const documentDirectory = 'file:///fixture/';
export const getInfoAsync = async path => ({exists:state.disk.has(path),size:state.disk.get(path)?.length});
export const readAsStringAsync = async path => state.disk.get(path);
export const writeAsStringAsync = async (path,body) => state.disk.set(path,body);
export const makeDirectoryAsync = async () => {};
export const deleteAsync = async prefix => {
  for (const path of state.disk.keys()) if (path.startsWith(prefix)) state.disk.delete(path);
};
export async function downloadAsync(source, path) {
  assert.equal(source,url);
  state.downloads++;
  if (state.broken) throw Error('Interrupted');
  state.disk.set(path,'synthetic PDF '+state.downloads);
  return {status:200,uri:path};
}
export const pendingPlanRead = () => undefined;
export const offlinePlanTransfer = async (allowed,run) => {
  assert.ok(await allowed());
  state.transfers++;
  return run();
};
function unexpected() {assert.fail('Legacy media access');}
export const supabase = {};
export {unexpected as isManagedMediaRef, unexpected as resolveMediaRef, unexpected as resolveMediaRefs,
  unexpected as resolvePlanCacheScope, unexpected as resolvePlanDisplaySource};
