import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { createInspectionReload, inspectionRows } from '../lib/inspectionReload';
import type { InspectionSummary, LocalRecording } from '../lib/videoInspection';

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

it('does not discard a valid list that resolves after several polling ticks', async () => {
  const request = gate();
  let calls = 0;
  let received = false;
  const reader = createInspectionReload(async current => {
    calls++;
    await request.wait;
    if (current()) received = true;
  });
  const slow = reader.run();
  await Promise.resolve();
  for (let i=0; i<10; i++) assert.equal(reader.run(), slow);
  request.release();
  await slow;
  assert.equal(calls, 1);
  assert.equal(received, true);
});

it('collects receipt notifications into a single trailing read after a slow list', async () => {
  const request = gate();
  let calls = 0;
  const reader = createInspectionReload(async () => { calls++; await request.wait; });
  const first = reader.run();
  await Promise.resolve();
  for (let i=0; i<8; i++) reader.run(true);
  assert.equal(calls, 1);
  request.release();
  await first;
  assert.equal(calls, 2);
});

it('isolates late responses after a session or network change', async () => {
  const request = gate();
  const result: number[] = [];
  let generation = 0;
  const reader = createInspectionReload(async current => {
    const n = ++generation;
    if (n === 1) await request.wait;
    if (current()) result.push(n);
  });
  const old = reader.run();
  await Promise.resolve();
  reader.run(true);
  reader.cancel();
  await reader.run();
  request.release();
  await old;
  assert.deepEqual(result, [2]);
});

it('preserves local drafts and presents each confirmed recording as a single openable server row', () => {
  const owner = 'user/organization', planId = 'villa';
  const base = { planId, language: 'fr', duration: 17, revision: 'A' } as const;
  const local = (id: string, queued = true): LocalRecording => ({
    owner, capturedAt: 1, queued, start: { ...base, id, zones: [], mime:'video/mp4', size: 6400000, allowAI:false },
  });
  const remote = (id: string, status: InspectionSummary['status']): InspectionSummary => ({
    ...base, id, status, count: 0, createdAt: '2026-12-21T18:00:00Z',
  });
  const saved = [local('a'), local('b'), local('c',false), local('d'), { ...local('e'), owner:'other' }];
  const rows = inspectionRows(owner, planId, saved, [remote('a','ready'), remote('b','uploading'),
    remote('c','review'), remote('d','failed'), { ...remote('f','review'), planId:'other' }]);
  assert.deepEqual(rows.local.map(row=>row.start.id), ['b','c']);
  assert.deepEqual(rows.remote.map(row=>row.id), ['a','c','d']);
  assert.equal(rows.remote[0].status, 'ready');
  assert.deepEqual([...rows.copies], ['a','d']);
  assert.equal(saved.length, 5);
  assert.equal(inspectionRows(owner,planId,saved,[]).local.length,4);
});
