import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';
import { afterEach, it, vi } from 'vitest';
import { createReviewBack } from '../components/inspection/reviewBack';
import { parseReviewMessage, reviewUrl } from '../lib/videoInspection';

const origin = 'https://app.example.test';
const id = '71000000-0000-4000-8000-000000000001';
const first = '71000000-0000-4000-8000-000000000002';
const second = '71000000-0000-4000-8000-000000000003';
const target = reviewUrl(origin, id, 'fr');
afterEach(() => { vi.useRealTimers(); });

function fixture(android = true) {
  vi.useFakeTimers();
  const scripts: string[] = [];
  const messages: string[] = [];
  const page = Object.assign(new EventTarget(), {
    ReactNativeWebView: { postMessage: (data: string) => messages.push(data) },
    top: null as EventTarget | null,
  });
  page.top = page;
  const back = createReviewBack(target, android);
  let prompts = 0;
  const fallback = () => { prompts++; };
  const press = (nonce = first) => back.request(nonce, script => scripts.push(script), fallback);
  const run = (href = target) =>
    runInNewContext(scripts.at(-1)!, { window: page, location: { href }, CustomEvent, Date });
  return { page, back, press, run, messages, scripts, fallback, prompts: () => prompts };
}

it('gives the editor control over back, once, without granting an API action or closing', async () => {
  const { page, back, press, run, messages, scripts, prompts } = fixture();
  let events = 0;
  page.addEventListener('inspection.back', event => {
    events++;
    assert.equal(event.cancelable, true);
    event.preventDefault();
  });
  press();
  press(second);
  assert.equal(scripts.length, 1);
  run();
  assert.equal(events, 1);
  assert.equal(messages.length, 1);
  assert.equal(parseReviewMessage(target, target, messages[0], id), null);
  assert.equal(back.receive(origin + '/', messages[0]), true);
  assert.equal(back.receive(origin, messages[0]), false);
  press(second);
  run();
  assert.equal(back.receive(origin, messages[0]), false);
  assert.equal(back.receive(origin, messages[1]), true);
  await vi.advanceTimersByTimeAsync(3000);
  assert.equal(prompts(), 0);
});

it('prompts explicitly on legacy pages and broken injection, and ignores stale acknowledgements', async () => {
  const { back, press, run, messages, fallback, prompts } = fixture(false);
  press();
  run();
  assert.equal(back.receive(origin, messages[0]), false);
  assert.equal(back.receive(target, messages[0]), true);
  assert.equal(prompts(), 1);
  assert.equal(back.receive(target, messages[0]), false);
  back.request(second, () => { throw Error('renderer unavailable'); }, fallback);
  assert.equal(prompts(), 2);
  await vi.advanceTimersByTimeAsync(3000);
  assert.equal(prompts(), 2);
});

it('does not deliver to other documents, frames, or a suspended editor after the fallback', async () => {
  const { page, back, press, run, messages, prompts } = fixture();
  press();
  run(origin);
  for (const url of [origin + '.other', target + '#other', target.replace(id, second)]) {
    run(url);
    assert.equal(back.receive(url, 'inspection.handled:' + first), false);
  }
  page.top = new EventTarget();
  run();
  page.top = page;
  await vi.advanceTimersByTimeAsync(2001);
  run();
  assert.equal(messages.length, 0);
  assert.equal(prompts(), 1);
  assert.equal(back.receive(target, 'inspection.handled:' + first), false);
});

it('cancels the timer on close, ignores unrelated traffic and will not inject invalid tokens', async () => {
  const { back, press, prompts, scripts } = fixture();
  press('";window.close();//');
  assert.equal(scripts.length, 0);
  assert.equal(prompts(), 1);
  press();
  assert.equal(back.receive(target, JSON.stringify({ type: 'inspection.close', committed: false, id })), false);
  assert.equal(back.receive(target, 'inspection.handled:' + second), false);
  back.cancel();
  await vi.advanceTimersByTimeAsync(3000);
  assert.equal(prompts(), 1);
});
