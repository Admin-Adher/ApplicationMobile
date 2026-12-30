// Private, read-only transport for a single prepared page. The API server
// checks the live grant before signing and the three layer hashes after GET.
const workerOrigin = /^https:\/\/buildtrack-plan-layers-v1\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const path = '/v1/layers';
const groupPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const headers = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'};
const deny = status => new Response(null, {status, headers});

function bytes(base64) {
  const raw = atob(base64);
  if (btoa(raw) !== base64) throw Error('Encoding');
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

async function authorizedGroup(request, origin, publicKey) {
  const h = request.headers;
  if (typeof origin !== 'string' || !workerOrigin.test(origin) ||
      request.method !== 'POST' || request.url !== origin + path ||
      request.credentials === 'include' || h.has('authorization') || h.has('proxy-authorization') ||
      h.has('cookie') || h.has('cf-access-jwt-assertion') || h.has('cf-access-client-secret') ||
      (h.has('content-length') && h.get('content-length') !== '0')) return;
  const group = h.get('X-BT-Group'), time = h.get('X-BT-Time'), sig = h.get('X-BT-Sig');
  if (!group || !groupPattern.test(group) || !time || !/^[1-9]\d{12}$/.test(time) ||
      Math.abs(Date.now() - Number(time)) > 15000 || !sig || !/^[\w-]{86}$/.test(sig) ||
      typeof publicKey !== 'string' || publicKey.length > 512) return;
  const key = await crypto.subtle.importKey('spki', bytes(publicKey),
    {name:'ECDSA', namedCurve:'P-256'}, false, ['verify']);
  const message = ['buildtrack-layers-v1', origin, 'POST', path, time, group].join('\n');
  const signature = bytes(sig.replace(/-/g, '+').replace(/_/g, '/') + '==');
  if (!await crypto.subtle.verify({name:'ECDSA', hash:'SHA-256'}, key, signature,
    new TextEncoder().encode(message))) return;
  // A zero-byte POST can still have a stream. Never buffer a request body.
  if (request.body) {
    const reader = request.body.getReader();
    if (!(await reader.read()).done) {
      void reader.cancel().catch(() => {});
      return;
    }
  }
  if (Math.abs(Date.now() - Number(time)) <= 15000) return group;
}

export default {
  async fetch(request, env) {
    const group = await authorizedGroup(request, env?.ORIGIN, env?.PUBLIC_KEY).catch(() => undefined);
    if (!group) return deny(403);
    try {
      const base = 'private/plan-v2/' + group + '/';
      const layers = await Promise.all(['image.jpg','geometry.json.gz','detail.json.gz']
        .map(name => env.PARTS.get(base + name, 'arrayBuffer')));
      if (layers.some(layer => layer == null)) return deny(404);
      if (layers.some(layer => !(layer instanceof ArrayBuffer) || !layer.byteLength) ||
          layers[0].byteLength > 1_050_000) return deny(503);
      const size = layers.reduce((sum, layer) => sum + layer.byteLength, 0);
      if (size > 2_000_000) return deny(503);
      const result = new Uint8Array(size);
      let offset = 0;
      for (const layer of layers) {
        result.set(new Uint8Array(layer), offset);
        offset += layer.byteLength;
      }
      return new Response(result, {headers:{...headers, 'Content-Type':'application/octet-stream'}});
    } catch { return deny(503); }
  },
};
