// Server-to-server reads only. The caller verifies the session first.
// The nonce binds this envelope. Every accepted request, even a replay
// inside the short clock window, must check the live projection again.
import { readProjection } from './plan-projection-v3.mjs';

const path = '/private/plan-v3/read';
const limit = 4096;
const encoder = new TextEncoder();
const digestHex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && value.length > 0 && [...value].length <= 255 &&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(value);

function reply(status, body = null) {
  return new Response(body, { status, headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  } });
}

// Bound chunked requests too. The MAC covers the exact received bytes.
async function boundedBody(request, limit) {
  const size = request.headers.get('content-length');
  if (!request.body || (size !== null && (!/^\d+$/.test(size) || Number(size) > limit))) return;
  const reader = request.body.getReader(), buffer = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > limit) return;
      buffer.set(value, length);
      length += value.byteLength;
    }
    if (length && (size === null || Number(size) === length)) return buffer.subarray(0, length);
  } finally { await reader.cancel().catch(() => {}); }
}

function parseBody(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const x = JSON.parse(text);
  if (!record(x) || Object.keys(x).length !== 5 ||
      typeof x.actor !== 'string' || !uuid.test(x.actor) ||
      typeof x.org !== 'string' || !uuid.test(x.org) ||
      !id(x.site) || !id(x.plan) || typeof x.compare !== 'boolean') return;
  // This flat schema permits exactly five members. JSON.parse alone
  // silently discards duplicates, including escaped spellings of a key.
  if (text.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length !== 6) return;
  return x;
}

// Internal helper shared by two separately keyed Worker entry points.
export async function signedBytes(request,secret,path,limit,credential) {
  const url = new URL(request.url);
  const time = request.headers.get('x-bt-time') || '';
  const nonce = request.headers.get('x-bt-nonce') || '';
  const sig = request.headers.get('x-bt-sig') || '';
  if (request.method !== 'POST' || url.protocol !== 'https:' || url.href !== url.origin + path ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') || '') ||
      typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret) ||
      !/^\d{13}$/.test(time) || Math.abs(Date.now() - Number(time)) > 20000 ||
      !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(sig)) return null;
  const body = await boundedBody(request, limit);
  if (!body) return null;
  const sha = digestHex(await crypto.subtle.digest('SHA-256', body));
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const signature = Uint8Array.from(sig.match(/../g), n => parseInt(n, 16));
  const fields = [request.method, url.pathname, time, nonce, sha];
  if (credential !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(credential)) return null;
    fields.push('live-v1',credential);
  }
  const signed = fields.join('\n');
  if (!await crypto.subtle.verify('HMAC', key, signature, encoder.encode(signed))) return null;
  return Math.abs(Date.now()-Number(time))<=20000 ? {body,time} : null;
}

export const createReader=verify=>({
  async fetch(request, env) {
    try {
      const proof=await verify(request,env.PLAN_READER_SECRET,path,limit);
      if(!proof) return reply(403);
      const {body,time}=proof;
      let input;
      try { input = parseBody(body); } catch { return reply(403); }
      const now = Date.now();
      if (!input || Math.abs(now - Number(time)) > 20000) return reply(403);
      if (!env.PLAN_DB) return reply(503);
      const data = await readProjection(env.PLAN_DB, input, now,proof.journalGeneration);
      if (!record(data?.visible) || !record(data?.service)) return reply(403);
      return reply(200, JSON.stringify({ visible: data.visible, service: data.service }));
    } catch { return reply(503); }
  },
});
export default createReader(signedBytes);
