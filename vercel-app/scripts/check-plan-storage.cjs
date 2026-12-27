'use strict';
// A preview can compare the configured storage and D1 accounts before
// enabling a binding. Never log an account ID, endpoint, bucket or key.
function storageScope(env) {
  if (env.VERCEL_ENV !== 'preview' || !env.BUILDTRACK_PLAN_D1_ACCOUNT_ID) return null;
  const valid = value => /^[a-f0-9]{32}$/i.test(value);
  const expected = env.BUILDTRACK_PLAN_D1_ACCOUNT_ID.trim();
  const actual = (env.R2_ACCOUNT_ID || '').trim();
  if (!valid(expected) || !valid(actual)) return 'unknown';
  return expected.toLowerCase() === actual.toLowerCase() ? 'same' : 'different';
}
if (require.main === module) {
  const result = storageScope(process.env);
  if (result) console.log('[plan-storage] D1 and R2 accounts: ' + result);
}
module.exports = { storageScope };

// Validate the same configuration as the two signed server readers before
// an operator requests a one-use preview. Do not output values or hashes.
function planChecks(env) {
  if (env.VERCEL_ENV !== 'preview' || !env.BUILDTRACK_PLAN_D1_ACCOUNT_ID) return null;
  // Only an active list pilot requires the full pair. An unrelated or
  // deliberately parked preview should continue to build normally.
  if (env.PLAN_SYNC_V3_MODE === 'off' && env.PLAN_READER_V3_MODE === 'off') return null;
  const worker = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
  const valid = value => /^[a-f0-9]{64}$/.test(value);
  const site = env.PLAN_READER_V3_SITE;
  return {
    readerMode: env.PLAN_READER_V3_MODE === 'active',
    syncMode: env.PLAN_SYNC_V3_MODE === 'active',
    tenant: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(env.PLAN_READER_V3_ORG),
    site: !!site && site !== '*' && site.trim() === site && site.length <= 255 && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(site),
    readerHost: worker.test(env.BUILDTRACK_PLAN_READER_ORIGIN),
    syncHost: worker.test(env.BUILDTRACK_PLAN_SYNC_ORIGIN),
    readerKey: valid(env.BUILDTRACK_PLAN_READER_SECRET),
    syncKey: valid(env.BUILDTRACK_PLAN_SYNC_SECRET),
    separated: env.BUILDTRACK_PLAN_READER_SECRET !== env.BUILDTRACK_PLAN_SYNC_SECRET,
  };
}
module.exports.planChecks = planChecks;
if (require.main === module) {
  const checks = planChecks(process.env);
  if (checks) {
    const invalid = Object.keys(checks).filter(name => !checks[name]);
    console.log('[plan-storage] preview readers ' + (invalid.join(',') || 'ready'));
    if (invalid.length) process.exitCode = 1;
  }
}
