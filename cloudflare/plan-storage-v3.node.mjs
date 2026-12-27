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
