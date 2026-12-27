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
