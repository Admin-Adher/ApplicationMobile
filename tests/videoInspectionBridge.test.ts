import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';
import { afterEach, it, vi } from 'vitest';
import { parseReviewMessage, reviewResponseScript, reviewUrl } from '../lib/videoInspection';
import { nativeReview } from '../vercel-app/app/inspection/native';

const origin = 'https://app.example.test';
const id = '71000000-0000-4000-8000-000000000001';
const proof = '71000000-0000-4000-8000-000000000002';
const target = reviewUrl(origin, id, 'fr');
const read = { action: 'get', id };
const request = (body: Record<string, unknown>, key?: string) =>
  JSON.stringify({ type: 'inspection.request', requestId: 'req-1', body, proof: key });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function documentBridge() {
  const outgoing: string[] = [];
  const page = Object.assign(new EventTarget(), {
    ReactNativeWebView: { postMessage: (raw: string) => outgoing.push(raw) },
    top: null as EventTarget | null,
  });
  page.top = page;
  vi.stubGlobal('window', page);
  const inject = (detail: Record<string, unknown>, href = target) =>
    runInNewContext(reviewResponseScript(target, detail), { window: page, location: { href }, CustomEvent });
  const session = nativeReview(id);
  return { ...session, outgoing, inject, page };
}

it('opens an Android origin-only inspection and sends each subsequent action exactly once', async () => {
  const { call, outgoing, inject, onClose } = documentBridge();
  const pending = call(read);
  const first = parseReviewMessage(origin, target, outgoing[0], id, proof);
  assert.ok(first?.type === 'inspection.challenge');
  const requestId = first.requestId;
  inject({ requestId: 'wrong', challenge: proof });
  assert.equal(outgoing.length, 1);
  inject({ requestId, challenge: proof });
  inject({ requestId, challenge: proof });
  assert.equal(outgoing.length, 2);
  const second = parseReviewMessage(origin + '/', target, outgoing[1], id, proof);
  assert.ok(second?.type === 'inspection.request');
  assert.deepEqual(second.body, read);
  inject({ requestId, ok: true, data: { id, status: 'ready' } });
  assert.equal((await pending as { id:string }).id, id);
  const save = call({ action: 'save', id, version: 1, items: [] });
  const next = parseReviewMessage(origin, target, outgoing[2], id, proof);
  assert.ok(next?.type === 'inspection.request' && next.body.action === 'save');
  inject({ requestId: next.requestId, challenge: proof });
  assert.equal(outgoing.length, 3);
  inject({ requestId: next.requestId, ok: true, data: { version: 2 } });
  await save;
  onClose(false);
  assert.equal(parseReviewMessage(origin, target, outgoing[3], id, proof)?.type, 'inspection.close');
});

it('blocks missing or stale proof, cross-origin messages, changed ids, disallowed actions and absent consent', () => {
  assert.equal(parseReviewMessage(origin, target, request(read), id), null);
  assert.equal(parseReviewMessage(origin, target, request(read, id), id, proof), null);
  assert.equal(parseReviewMessage(origin, target, request({ id, action: 'commit' }), id, proof), null);
  for (const url of [origin + '.evil', target + '#other', origin + '/inspection', origin + '/other', 'about:blank']) {
    assert.equal(parseReviewMessage(url, target, request(read, proof), id, proof), null);
  }
  for (const body of [{ ...read, id: proof }, { id, action: 'discard' }, { id, action: 'analyze', allowAI: false }]) {
    assert.equal(parseReviewMessage(origin, target, request(body, proof), id, proof), null);
  }
});

it('does not deliver the challenge to a different document or frame', async () => {
  vi.useFakeTimers();
  const { page, outgoing, inject, call } = documentBridge();
  const failed = assert.rejects(call(read), { message: 'BRIDGE' });
  const { requestId } = JSON.parse(outgoing[0]);
  inject({ requestId, challenge: proof }, target + '&other=1');
  page.top = new EventTarget();
  inject({ requestId, challenge: proof });
  assert.equal(outgoing.length, 1);
  await vi.advanceTimersByTimeAsync(35_001);
  await failed;
});

it('supports legacy full URLs, rejects a failed read and ignores its late response on retry', async () => {
  const { call, outgoing, inject } = documentBridge();
  const failed = assert.rejects(call(read), { message: 'NETWORK' });
  const first = parseReviewMessage(target, target, outgoing[0], id);
  assert.ok(first?.type === 'inspection.request');
  inject({ requestId: first.requestId, ok: false, data: { code: 'NETWORK' } });
  await failed;
  const retry = call(read);
  const next = parseReviewMessage(target, target, outgoing[1], id);
  assert.ok(next?.type === 'inspection.request');
  assert.notEqual(next.requestId, first.requestId);
  inject({ requestId: first.requestId, ok: true, data: 'stale' });
  inject({ requestId: next.requestId, ok: true, data: 'fresh' });
  assert.equal(await retry, 'fresh');
});
