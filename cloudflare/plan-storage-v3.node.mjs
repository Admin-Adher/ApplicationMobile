import assert from 'node:assert/strict';
import test from 'node:test';
import { storageScope } from '../vercel-app/scripts/check-plan-storage.cjs';

test('storage scope is silent outside an explicitly configured preview', () => {
  const config = { VERCEL_ENV: 'preview', BUILDTRACK_PLAN_D1_ACCOUNT_ID: 'a'.repeat(32) };
  assert.equal(storageScope({ VERCEL_ENV: 'preview' }), null);
  assert.equal(storageScope({ ...config, VERCEL_ENV: 'production' }), null);
  assert.equal(storageScope(config), 'unknown');
  assert.equal(storageScope({ ...config, R2_ACCOUNT_ID: 'invalid' }), 'unknown');
  assert.equal(storageScope({ ...config, R2_ACCOUNT_ID: 'A'.repeat(32) }), 'same');
  assert.equal(storageScope({ ...config, R2_ACCOUNT_ID: 'b'.repeat(32) }), 'different');
});

test('private reader preflight requires two distinct configured readers and reveals only flags', async () => {
  const {planChecks} = await import('../vercel-app/scripts/check-plan-storage.cjs');
  const scope = {
    VERCEL_ENV:'preview',BUILDTRACK_PLAN_D1_ACCOUNT_ID:'a'.repeat(32),
    PLAN_READER_V3_MODE:'active',PLAN_SYNC_V3_MODE:'active',
    PLAN_READER_V3_SITE:'demo',PLAN_READER_V3_ORG:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    BUILDTRACK_PLAN_READER_ORIGIN:'https://read.example.workers.dev',
    BUILDTRACK_PLAN_SYNC_ORIGIN:'https://sync.example.workers.dev',
    BUILDTRACK_PLAN_READER_SECRET:'a'.repeat(64),BUILDTRACK_PLAN_SYNC_SECRET:'b'.repeat(64),
  };
  assert.equal(planChecks({...scope,VERCEL_ENV:'production'}),null);
  assert.equal(planChecks({...scope,BUILDTRACK_PLAN_D1_ACCOUNT_ID:''}),null);
  assert.ok(Object.values(planChecks(scope)).every(x=>x===true));
  for (const key of Object.keys(scope).slice(2)) {
    const result=Object.values(planChecks({...scope,[key]:''}));
    assert.ok(result.includes(false)&&result.every(x=>typeof x==='boolean'));
  }
  assert.equal(planChecks({...scope,BUILDTRACK_PLAN_SYNC_SECRET:scope.BUILDTRACK_PLAN_READER_SECRET}).separated,false);
});

test('never start a list pilot with a shadow or parked reader', async () => {
  const {planChecks} = await import('../vercel-app/scripts/check-plan-storage.cjs');
  const scope={VERCEL_ENV:'preview',BUILDTRACK_PLAN_D1_ACCOUNT_ID:'a'.repeat(32),
    PLAN_READER_V3_MODE:'off',PLAN_SYNC_V3_MODE:'off'};
  assert.equal(planChecks(scope),null);
  for (const mode of ['shadow','off','active ','']) {
    const flags=planChecks({...scope,PLAN_READER_V3_MODE:mode,PLAN_SYNC_V3_MODE:'active'});
    assert.equal(flags.readerMode,false);
    assert.equal(flags.syncMode,true);
  }
  assert.equal(planChecks({...scope,PLAN_READER_V3_MODE:'active'}).syncMode,false);
});
