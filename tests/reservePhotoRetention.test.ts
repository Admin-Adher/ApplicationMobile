import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import { it } from 'vitest';
import { createReservePhotoRetention } from '../lib/reservePhotoRetention';

const root = 'file:///private/documents/';
const dir = root + 'photos/';
const file = (i: number) => 'reserve_v2_1700000000000_abcd' + i + '.jpg';
const disk = () => {
  const keys: string[] = [];
  return { keys, async setItem(k: string, value: string) { assert.equal(value, '1'); keys.push(k); } };
};

// Exercise the real cleanup loop with an in-memory directory. No native file IO.
const source = readFileSync('lib/storage.ts', 'utf8');
const start = source.indexOf('export async function purgeOrphanedPhotoFiles');
const transpile = (text: string) => ts.transpileModule(text, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
const cleanup = transpile(source.slice(start, source.indexOf('\n}', start) + 2).replace(/^export /, ''));
function setup(files: string[]) {
  const held = createReservePhotoRetention();
  const deleted: string[] = [];
  const checked: string[] = [];
  const storage = disk();
  const fs = {
    documentDirectory: root,
    readDirectoryAsync: async () => files,
    getInfoAsync: async (uri: string) => {
      checked.push(uri);
      return { exists: true, isDirectory: false, modificationTime: 123 };
    },
    deleteAsync: async (uri: string) => { deleted.push(uri); },
  };
  const purge = runInNewContext(cleanup + '\npurgeOrphanedPhotoFiles', {
    FileSystem: fs, reservePhotoRetention: held, Platform: { OS: 'android' },
  });
  return { held, deleted, checked, fs, storage, purge };
}

it('keeps three old independent cover files even on cold start with no references in the queue', async () => {
  const names = ['reserve_1700000000000_bc123.jpeg', 'reserve_1700000001000_ac123.webp',
    'reserve_1700000002000_bc124.jpeg', 'reserve_legacy.jpg', 'reserve_123456_01.jpg', 'reserve-old.jpg'];
  const x = setup([...names, '../' + file(2), file(1), file(2), 'visit_1.jpg', 'photo_2.png']);
  await x.purge(new Set());
  assert.deepEqual(x.deleted, []);
  x.held.restore([]);
  await x.purge(new Set([dir + file(1), dir + 'photo_2.png']));
  assert.deepEqual(x.deleted, [dir + file(2), dir + 'visit_1.jpg']);
  assert.deepEqual(x.checked.filter(uri => uri !== dir), [dir + file(2), dir + 'visit_1.jpg']);
  assert.match(source, /const destUri = .*reserve_v2_/);

});

it('preserves covers separately from remote gallery images, across cache cleaning and restart', async () => {
  const first = createReservePhotoRetention();
  const x = setup([file(1), file(2), file(3)]);
  const row = { photoUri: dir + file(1), photos: [{ uri: 'btmedia://other' }, { uri: dir + file(2) }] };
  const hook = readFileSync('hooks/queries/useReserves.ts', 'utf8');
  const begin = hook.indexOf('function stripOrphanedLocalPhotoRefs');
  const strip = runInNewContext(transpile(hook.slice(begin, hook.indexOf('\n}', begin) + 2)) +
    '\nstripOrphanedLocalPhotoRefs', {
    reservePhotoRetention: first, AsyncStorage: x.storage, isLocalUri: (uri: string) => uri.startsWith('file://'),
  });
  const clean = strip(row);
  assert.equal(clean.photoUri, undefined);
  assert.equal(clean.photos.length, 1);
  assert.equal(clean.photos[0].uri, 'btmedia://other');
  first.observe(row, x.storage);
  first.observe({ photoUri: 'https://other.invalid/photos/' + file(3) }, x.storage);
  assert.equal(x.storage.keys.length, 2);
  assert.ok(x.storage.keys.every(key => !key.includes('/') && !key.includes('private')));
  x.held.restore(x.storage.keys);
  await x.purge(new Set());
  assert.deepEqual(x.deleted, [dir + file(3)]);
});

it('keeps the original during storage failure and a concurrent refresh, then retries the marker', async () => {
  const x = setup([file(1), file(2), file(3), file(4)]);
  const row = { photoUri: dir + file(1) };
  x.held.restore([]);
  x.held.observe(row, { async setItem() { throw Error('storage full'); } });
  x.fs.getInfoAsync = async uri => {
    if (uri === dir + file(2)) x.held.observe({ photoUri: uri }, x.storage);
    return { exists: true, isDirectory: uri === dir + file(3), modificationTime: uri === dir + file(4) ? NaN : 123 };
  };
  await x.purge(new Set());
  assert.deepEqual(x.deleted, []);
  x.held.observe(row, x.storage);
  assert.equal(x.storage.keys.length, 2);
});

it('registers incoming and cleaned local references and restores their holds before cleanup', () => {
  const hook = readFileSync('hooks/queries/useReserves.ts', 'utf8');
  assert.match(hook, /stripOrphanedLocalPhotoRefs\(reserve: Reserve\)[\s\S]*?reservePhotoRetention\.observe\(reserve, AsyncStorage\);[\s\S]*?photoUri: nextPhotoUri/);
  assert.match(hook, /\.map\(toReserve\) as Reserve\[\]\)[\s\S]*?reservePhotoRetention\.observe\(reserve, AsyncStorage\);/);
  const network = readFileSync('context/NetworkContext.tsx', 'utf8');
  assert.match(network, /reservePhotoRetention\.restore\(allKeys\);[\s\S]*?collectOps\(queueRef.current\);[\s\S]*?await purgeOrphanedPhotoFiles\(referencedUris\);/);
});
