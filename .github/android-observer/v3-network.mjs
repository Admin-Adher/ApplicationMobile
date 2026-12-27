// Copied only into the unpublished Android fixture. Run at fetch dispatch,
// after the SDK's queue, token checks and coalescing. Do not retain responses.
const binaryType = 'application/vnd.buildtrack.plan-v2';
const timingPattern = /^auth;dur=(\d{1,7}),\s*cfprojection;dur=(\d{1,7}),\s*sign;dur=(\d{1,7})$/;
function millis(response, key) {
  const value = response.headers.get(key);
  return /^\d{13}$/.test(value || '') ? Number(value) : 0;
}
function emit(mode, started, ended, response) {
  // The relay OVERWRITES both timing headers around the outbound upstream
  // request. No client-supplied time, record identifier or text is logged.
  const data = [started, ended, 0, 0, -1];
  if (response?.ok && !response.redirected) {
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const timing = timingPattern.exec(response.headers.get('server-timing') || '');
    const valid = mode === 'sync'
      ? (response.status === 200 || response.status === 206) && mime === 'application/json'
      : response.status === 200 && mime === binaryType && timing;
    if (valid) {
      data[2] = millis(response,'x-bt-qa-start-ms');
      data[3] = millis(response,'x-bt-qa-end-ms');
      data[4] = mode === 'sync' ? 0 : Number(timing[2]);
      // Keep timings on the *same* binary read. Do not have a later
      // request, a clock skew or log rotation change attribution.
      if (mode !== 'sync' && data[2] && data[3]) {
        data.push(Number(timing[1]), Number(timing[3]));
      }
    }
  }
  console.info('BT_V3_' + mode + '_' + data.join('_'));
}
async function tracked(mode, run, signal) {
  const now = () => Math.floor(performance.now());
  const started = now();
  let response;
  try {
    response = await run();
    return response;
  } finally {
    try {
      emit(mode, started, now(), signal?.aborted ? undefined : response);
    } catch { console.info('BT_V3_invalid'); }
  }
}

export function observeList(authenticatedList, run, signal) {
  return authenticatedList ? tracked('sync', run, signal) : run();
}
export function observeFile(path, init, run) {
  if (path !== '/api/copilot/file') return run();
  const h = new Headers(init.headers);
  const flag = name => h.get('x-buildtrack-' + name) === '1';
  const comparison = flag('compare'), catalog = flag('plan-catalog');
  const valid = init.method === 'POST' && flag('prepared') && flag('plan-reviews') &&
    h.get('accept') === binaryType && /^Bearer .+/.test(h.get('authorization') || '') &&
    comparison !== catalog;
  if (!valid) {
    console.info('BT_V3_invalid');
    return run();
  }
  const action = comparison ? 'compare' : 'open';
  console.info('BT_V3_start_' + action);
  return tracked(action, run, init.signal);
}
