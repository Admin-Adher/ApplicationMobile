import { strict as assert } from 'node:assert';
import { describe, it } from 'vitest';
import {
  allowedUploadUrl, MAX_BYTES, ownerKey, parseReviewMessage, pin, recordingPath, reviewUrl,
  uploadRecording, validRecording, zonesForClip, type LocalRecording,
} from '../lib/videoInspection';

const user = '12000000-0000-4000-8000-000000000001';
const tenant = '12000000-0000-4000-8000-000000000002';
const id = '12000000-0000-4000-8000-000000000003';
const owner = ownerKey(user, tenant);
const base = 'https://storage.example.test';
const uploadUrl = base + '/storage/v1/object/upload/sign/inspection-videos/' + tenant + '/' + user + '/' + id + '/video?token=sample';
const row: LocalRecording = {
  owner, capturedAt: 1234, queued: true,
  start: {
    id, planId: 'SPA', revision: 'R04', duration: 60, mime: 'video/mp4',
    zones: [pin(12.345, 90, 0), pin(93, 46, 22.8, ' Local 4 ')],
    size: 100, language: 'es', allowAI: false,
  },
};

describe('Inspection video on mobile', () => {
  it('pins each zone from its timestamp, keeping only changes inside the recording', () => {
    assert.deepEqual(row.start.zones[0], { x: 12.345, y: 90, at: 0, label: '' });
    assert.deepEqual(row.start.zones[1], { x: 93, y: 46, at: 22, label: 'Local 4' });
    assert.equal(zonesForClip(row.start.zones, 24).length, 2);
    assert.equal(zonesForClip(row.start.zones, 22).length, 1);
    assert.throws(() => pin(-1, 21, 0));
    assert.throws(() => pin(45, Infinity, 4));
    assert.throws(() => pin(45, 50, 90));
  });

  it('isolates captures by both account and organization, including on disk', () => {
    assert.equal(recordingPath('file:///docs/', owner, id), 'file:///docs/inspection-video/v1/' + owner + '/' + id + '/');
    assert.throws(() => recordingPath('file:///docs/', owner + '/../', id));
    assert.throws(() => recordingPath('file:///docs/', owner, '../'));
    assert.equal(validRecording(row, owner, id, 100), true);
    assert.equal(validRecording(row, ownerKey(id, tenant), id, 100), false);
    assert.equal(validRecording(row, ownerKey(user, id), id, 100), false);
    assert.equal(validRecording(row, owner, id, 101), false);
    assert.equal(validRecording({ ...row, start: { ...row.start, size: MAX_BYTES + 1 } }, owner, id, MAX_BYTES + 1), false);
    assert.equal(validRecording({ ...row, queued: false, start: { ...row.start, allowAI: true } }, owner, id, 100), false);
    assert.equal(validRecording({ ...row, start: { ...row.start, zones: [...row.start.zones].reverse() } }, owner, id, 100), false);
  });

  it('only uses signed uploads to the configured storage origin', () => {
    assert.equal(allowedUploadUrl(uploadUrl, base, owner, id), true);
    for (const bad of [base + '/storage/v1/object/public/x', uploadUrl.replace(base, base + '.other'),
      uploadUrl.replace('inspection-videos', 'documents'), uploadUrl.replace('https:', 'http:'), uploadUrl.split('?')[0], uploadUrl.replace(tenant, user), uploadUrl.replace(id, user)]) {
      assert.equal(allowedUploadUrl(bad, base, owner, id), false);
    }
  });

  it('does not send unapproved drafts and reuses the same id after losing the server acknowledgement', async () => {
    const ids: string[] = [];
    let writes = 0;
    const transport = {
      base, current: () => true,
      start: async (start: typeof row.start) => {
        ids.push(start.id);
        assert.equal(start.allowAI, false);
        return { id, status: 'uploading', uploadUrl: writes ? undefined : uploadUrl };
      },
      put: async () => { writes++; return 200; },
      complete: async () => {
        if (ids.length === 1) throw new Error('Connection interrupted');
        return { id, status: 'review' };
      },
    };
    await assert.rejects(uploadRecording({ ...row, queued: false }, transport));
    assert.equal(ids.length, 0);
    await assert.rejects(uploadRecording(row, transport));
    const result = await uploadRecording(row, transport);
    assert.equal(result.status, 'review');
    assert.deepEqual(ids, [id, id]);
    assert.equal(writes, 1);
  });

  it('blocks cross-account completion, wrong draft ids and invalid receipts', async () => {
    let current = true;
    let completions = 0;
    const transport = {
      base, current: () => current, start: async () => ({ id, status: 'uploading', uploadUrl }),
      put: async () => { current = false; return 200; },
      complete: async () => { completions++; return { id, status: 'uploading' }; },
    };
    await assert.rejects(uploadRecording(row, transport));
    assert.equal(completions, 0);
    current = true;
    await assert.rejects(uploadRecording(row, { ...transport, start: async () => ({ id: user, status: 'ready' }) }));
    assert.equal(current, true);
    await assert.rejects(uploadRecording(row, { ...transport, put: async () => 409 }));
    assert.equal(completions, 1);
  });

  it('restricts the native review bridge to the current URL, id and actions', () => {
    const url = reviewUrl('https://buildtrack.example.test', id, 'fr');
    assert.equal(url, 'https://buildtrack.example.test/inspection?id=' + id + '&native=1&lang=fr');
    const req = (action: string, current = id, allowAI = false) => JSON.stringify({
      type: 'inspection.request', requestId: 'rv-15', body: { id: current, action, allowAI },
    });
    assert.ok(parseReviewMessage(url, url, req('get'), id));
    assert.ok(parseReviewMessage(url, url, req('analyze', id, true), id));
    assert.equal(parseReviewMessage(url + '&other=1', url, req('get'), id), null);
    assert.equal(parseReviewMessage(url, url, req('commit', tenant), id), null);
    assert.equal(parseReviewMessage(url, url, req('analyze'), id), null);
    assert.equal(parseReviewMessage(url, url, req('discard'), id), null);
    assert.equal(parseReviewMessage(url, url, req('start'), id), null);
    assert.equal(parseReviewMessage(url, url, '{', id), null);
  });
});
