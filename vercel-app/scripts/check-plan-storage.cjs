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

// Temporary migration preview. A private operator must explicitly provision
// this exact commit for a single task. Ordinary builds perform no storage I/O.
if (require.main === module && process.env.VERCEL_ENV === 'preview' && process.env.VERCEL === '1') {
  const raw = process.env.BUILDTRACK_PLAN_MEDIA_OPERATOR;
  let task;
  try { task = JSON.parse(raw || 'null'); } catch { task = null; }
  if (task && task.sha === process.env.VERCEL_GIT_COMMIT_SHA &&
      /^[a-f0-9]{40}$/.test(task.sha) && task.expiry > Date.now() &&
      task.expiry <= Date.now() + 3600000 && ['audit','copy-legacy-photos'].includes(task.mode)) {
    const { spawnSync } = require('node:child_process');
    const config = require('../vercel.json').env;
    const endpoint = config?.NEXT_PUBLIC_SUPABASE_URL;
    if (!endpoint || (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_URL !== endpoint)) {
      throw Error('Unexpected storage origin');
    }
    const result = spawnSync(process.execPath, ['--experimental-strip-types',
      require.resolve('./plan-media-operator-v3.mjs'), '--' + task.mode], {
        timeout: 600000, encoding: 'utf8', maxBuffer: 32768,
        env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: endpoint },
    });
    let safe;
    try { safe = JSON.parse(result.stdout); } catch { safe = null; }
    if (!safe || !Number.isSafeInteger(safe.reserves) ||
        !Object.entries(safe).every(([k,n]) => /^[a-zA-Z]{1,32}$/.test(k) && Number.isSafeInteger(n) && n >= 0)) {
      // Only public runtime failure codes, never a stack, path or request.
      const code = String(result.stderr || '').match(/\bERR_[A-Z_]{1,45}\b/)?.[0];
      console.log('[plan-storage] operator unavailable', code || 'STOP');
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(safe));
      if (result.status !== 0 || safe.failed) process.exitCode = 1;
    }
  }
}
