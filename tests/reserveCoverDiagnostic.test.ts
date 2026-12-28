import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { it, vi } from 'vitest';
import { coverManager, createCoverDiagnostic } from '../lib/reserveCoverDiagnostic';

const directory = 'file:///data/user/0/com.buildtrack.app/files/';
const name = (n: number) => 'reserve_1700000000000_abcd' + n + '.jpeg';
const row = (n: number) => ({
  id: 'r' + n, version: 3, organization_id: 'org', chantier_id: 'site', deleted_at: null, archived_at: null,
  photo_uri: directory + 'photos/' + name(n), photos: n === 3 ? [] : [{ uri: 'btmedia://other' }],
});
function fixture() {
  const owner = { id: 'user', role: 'admin' as const, organizationId: 'org' };
  const profile = { id: owner.id, role: owner.role, organization_id: owner.organizationId, permissions_override: {} };
  const visible = [1,2,3].map(i => ({ id: 'r' + i, chantierId: 'site', version: 3 }));
  const d = createCoverDiagnostic();
  d.remember(owner, [row(1), row(2), row(3)]);
  const list = vi.fn(async (_: string) => [name(1), name(1), name(3), name(9)]);
  const io = { current: () => true, profile: async () => [profile], documentDirectory: directory, list };
  const run = () => d.check(owner, visible, d.revision(), io);
  return { owner, d, visible, profile, io, list, run };
}

it('counts distinct local covers on loaded issues even after UI cleanup, without using the gallery or returning names', async () => {
  const { run, list } = fixture();
  assert.deepEqual(await run(), { matched: 2, total: 3 });
  assert.deepEqual(list.mock.calls, [[directory + 'photos/']]);
});

it('filters inactive, cross-organization, superseded and invisible issues and malformed or remote paths', async () => {
  const { owner, d, visible, io, list } = fixture();
  d.remember(owner, [{ ...row(1), organization_id: 'other' }, { ...row(2), archived_at: 'then' },
    { ...row(3), deleted_at: 'then' }, row(4)]);
  assert.deepEqual(await d.check(owner, visible, d.revision(), io), { matched: 0, total: 0 });
  for (const uri of ['https://example.org/photos/' + name(1), directory + 'photos/' + name(1) + '?x',
    directory + 'photos/../' + name(1), directory + 'photos/other.jpg', 'file:///tmp/photos/' + name(1),
    directory.replace('com.buildtrack.app', 'different.app') + 'photos/' + name(1)]) {
    d.remember(owner, [{ ...row(1), photo_uri: uri }]);
    assert.deepEqual(await d.check(owner, visible, d.revision(), io), { matched: 0, total: 0 });
  }
  d.remember(owner, [row(1), row(2), row(3)]);
  assert.deepEqual(await d.check(owner, [{ ...visible[0], version: 4 }, { ...visible[1], deletedAt: 'then' },
    { ...visible[2], chantierId: 'other' }], d.revision(), io), { matched: 0, total: 0 });
  assert.equal(list.mock.calls.length, 0);
});

it('requires a current manager and a matching active membership before listing anything', async () => {
  const { owner, d, visible, io, list, profile } = fixture();
  for (const role of ['chef_equipe', 'observateur', 'magasinier', 'sous_traitant'] as const)
    assert.equal(coverManager({ ...owner, role }), false);
  assert.equal(coverManager({ ...owner, organizationId: undefined }), false);
  assert.equal(coverManager({ ...owner, role: 'conducteur' }), true);
  assert.equal(coverManager({ ...owner, permissionsOverride: { canEditChantier: false } }), false);
  for (const patch of [{ id: 'other' }, { role: 'conducteur' }, { organization_id: 'other' },
    { permissions_override: { canEdit: false } }, { permissions_override: null }]) {
    const next = { ...io, profile: async () => [{ ...profile, ...patch }] };
    assert.equal(await d.check(owner, visible, d.revision(), next), 'unavailable');
  }
  assert.equal(await d.check({ ...owner }, visible, d.revision(), io), 'unavailable');
  assert.equal(await d.check(owner, visible, d.revision(), { ...io, documentDirectory: 'file:///tmp/' }), 'unavailable');
  assert.equal(list.mock.calls.length, 0);
});

it('discards late profile and directory results on logout, refresh or expiry and redacts errors', async () => {
  const { owner, d, visible, io, list, profile, run } = fixture();
  assert.equal(await d.check(owner, visible, d.revision(), {
    ...io, profile: async () => { d.forget(owner); return [profile]; },
  }), null);
  assert.equal(list.mock.calls.length, 0);
  d.remember(owner, [row(1)]);
  list.mockImplementationOnce(async () => { d.remember(owner, [row(2)]); return [name(1)]; });
  assert.equal(await run(), null);
  list.mockImplementationOnce(async () => { throw Error('private path'); });
  assert.equal(await run(), 'unavailable');
  list.mockImplementationOnce(async () => { io.current = () => false; return [name(2)]; });
  assert.equal(await run(), null);
});

it('keeps the Android check outside the clipboard report and exposes only localized aggregates', () => {
  const settings = readFileSync('app/settings.tsx', 'utf8');
  const label = readFileSync('lib/i18n/resources.ts', 'utf8');
  const ui = readFileSync('components/AndroidCoverDiagnostic.tsx', 'utf8');
  for (const key of ['checkCovers', 'coverMatches', 'noCovers', 'coversUnavailable'])
    assert.equal(label.split(key + ':').length, 4);
  assert.match(settings, /Platform.OS === 'android' && user && coverManager[\s\S]*?diag.sessionUserId === user.id[\s\S]*?<AndroidCoverDiagnostic/);
  assert.doesNotMatch(settings.slice(settings.indexOf('const copyDiagnosticToClipboard'), settings.indexOf('const queueErrorText')), /coverDiagnostic|coverMatches|AndroidCoverDiagnostic/);
  assert.doesNotMatch(readFileSync('lib/syncDiagnosticExport.ts','utf8'), /coverDiagnostic|coverMatches|AndroidCoverDiagnostic/);
  assert.match(ui, /state\?\.scope === scope/);
  assert.match(ui, /supabaseRestRpc\('get_profile_for_current_user', \{\},/);
  assert.deepEqual(ui.match(/FileSystem\.\w+/g), ['FileSystem.documentDirectory', 'FileSystem.readDirectoryAsync']);
  assert.doesNotMatch(ui, /Clipboard|console\.|fetch\(|\.message/);
});
