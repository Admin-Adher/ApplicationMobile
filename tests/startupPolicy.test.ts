import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { oneProbe } from '../lib/backgroundReads';

it('shares only pending startup checks and never a completed policy', async () => {
  let reads = 0;
  let finish!: (n: number) => void;
  const startup = oneProbe(() => new Promise<number>(resolve => { reads++; finish = resolve; }));
  const first = startup(), second = startup();
  await Promise.resolve();
  assert.equal(reads, 1);
  finish(1);
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  const next = startup();
  await Promise.resolve();
  assert.equal(reads, 2);
  finish(2);
  assert.equal(await next, 2);
});

it('releases pending checks after failure, including a synchronous throw', async () => {
  let reads = 0;
  const startup = oneProbe(() => {
    reads++;
    if (reads === 1) throw Error('offline');
    return Promise.resolve(3);
  });
  const a = startup(), b = startup();
  await Promise.all([assert.rejects(a, /offline/), assert.rejects(b, /offline/)]);
  assert.equal(reads, 1);
  assert.equal(await startup(), 3);
});
