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

// One observer per list.read call. Capture only the request timing here.
// Do not treat 200, JSON parsing, the previous snapshot, a 401 retry or a
// redirected request as proof that the delegated list was actually usable.
export function observeD1(origin) {
  let pending;
  async function send(kind, url, init) {
    pending = undefined;
    const start = Math.floor(performance.now());
    const response = await fetch(url, init);
    const end = Math.floor(performance.now());
    try {
      const prefix = kind === 'reserves' ? 'BT_V3_d1reserves_'
        : kind === 'site_plans' ? 'BT_V3_d1plans_' : null;
      const headers = new Headers(init.headers);
      if (prefix && url === origin + '/api/plan-sync' && init.method === 'POST'
          && init.redirect === 'error' && init.credentials === 'omit' && !init.signal?.aborted
          && /^Bearer \S+$/.test(headers.get('authorization') || '')
          && headers.get('content-type') === 'application/json' && response.status === 200
          && response.ok && !response.redirected && (!response.url || response.url === url)
          && response.headers.get('x-bt-qa-source') === 'd1'
          && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') || '')) {
        const first = millis(response,'x-bt-qa-start-ms');
        const last = millis(response,'x-bt-qa-end-ms');
        if (first && last > first) pending = prefix + [start,end,first,last,0].join('_');
      }
    } catch { pending = undefined; }
    return response;
  }
  function accepted() {
    const line = pending;
    pending = undefined;
    if (line) console.info(line);
  }
  return {send,accepted};
}

// In a dedicated load test, ask the mounted application to re-read its
// lists. Never fabricate a request, cancel a real sync, delay the reader,
// repeat a click, or count these hints as completed transfers.
export function refreshActiveLists(client, keys) {
  for (const getKey of [() => keys.reserves(), () => keys.sitePlans()]) {
    try {
      void client.refetchQueries({type:'active', exact:true, queryKey:getKey()},
        {cancelRefetch:false}).catch(()=>{});
    } catch { /* No matching D1 proof means no certification. */ }
  }
}
