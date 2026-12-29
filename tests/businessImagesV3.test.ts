import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { presignR2Upload } from '../vercel-app/lib/r2';
import { uploadRegisteredWebFile } from '../vercel-app/lib/private-media-client';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), head: vi.fn(), sign: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/server-auth', () => ({
  authenticateRequest: mocks.auth, createServiceClient: vi.fn(), enforcePrivateMediaClient: async () => ({ allowed: true }),
}));
vi.mock('@/lib/rateLimit', () => ({ checkRateLimit: () => ({ allowed: true }) }));
vi.mock('@/lib/r2', () => ({ isR2Configured: () => true, presignR2Upload: mocks.sign, headR2Object: mocks.head }));
vi.mock('../vercel-app/lib/supabase-browser', () => ({
  supabaseBrowser: { auth: { getSession: async () => ({ data: { session: { access_token: 'fixture' } } }) } },
}));
vi.mock('../vercel-app/lib/supabase-public-config', () => ({ supabaseUrl: '', supabaseAnonKey: '' }));

type Route = { POST: (request: Request) => Promise<Response> };
const presign = await vi.importActual<Route>('../vercel-app/app/api/storage/presign/route');
const complete = await vi.importActual<Route>('../vercel-app/app/api/storage/complete/route');
const request = (body: object) => new Request('https://fixture.invalid', { method: 'POST', body: JSON.stringify(body) });
const org = '00000000-0000-4000-8000-000000000001', id = '00000000-0000-4000-8000-000000000002';
const session = '00000000-0000-4000-8000-000000000003', user = '00000000-0000-4000-8000-000000000004';
const key = org + '/photo/' + id + '/business-v3-00000000-0000-4000-8000-000000000005';
const image = { kind: 'photo', destination: 'messages', filename: '../p.pdf', contentType: 'image/jpeg', size: 12 };
const asset = { asset_id: id, organization_id: org, owner_user_id: user, media_ref: 'btmedia://' + id,
  bucket: 'photos', object_key: key, provider: 'r2', content_type: image.contentType };
const claims = { sub: user, session_id: session, role: 'authenticated', exp: Math.floor(Date.now()/1000) + 600 };
const auth = { token: 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture',
  authority: { userId: user, organizationId: org, membershipStatus: 'active' }, supabase: { rpc: mocks.rpc } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('External call'); }));
  for (const name of ['BUSINESS_IMAGES','MEDIA','WRITES','READER']) vi.stubEnv('PLAN_' + name + '_V3_MODE', 'active');
  vi.stubEnv('PLAN_READER_V3_ORG', org);
  vi.stubEnv('PLAN_READER_V3_SITE', 'site');
  mocks.auth.mockResolvedValue(auth);
  mocks.head.mockResolvedValue({ ok: true, size: 12, contentType: image.contentType, etag: 'etag' });
  mocks.sign.mockResolvedValue({ uploadUrl: 'https://fixture.invalid', expiresIn: 600 });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('binds a new upload and completion to the verified account, site and session', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: asset }).mockResolvedValueOnce({ data: [asset] }).mockResolvedValueOnce({ data: true });
  const result = await presign.POST(request({ ...image, p_session: 'other', p_org: 'other' }));
  expect(await result.json()).toMatchObject({ createOnly: true, objectKey: key });
  const actor = { p_org: org, p_site: 'site', p_user_id: user, p_session: session, p_size: 12 };
  expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'server_business_image_v3', {
    ...actor, p_destination: 'messages', p_content_type: 'image/jpeg',
  });
  expect(mocks.sign).toHaveBeenCalledWith(key, 'image/jpeg', true);
  expect((await complete.POST(request({ assetId: id }))).status).toBe(200);
  expect(mocks.rpc).toHaveBeenLastCalledWith('server_business_image_v3', { ...actor, p_asset: id, p_etag: 'etag' });
});

it('refuses missing sessions, wrong object keys and ambiguous candidates without fallback', async () => {
  mocks.auth.mockResolvedValueOnce({ ...auth, token: 'invalid' });
  expect((await presign.POST(request(image))).status).toBe(409);
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({ data: { ...asset, object_key: 'private/plan-v2/p' } });
  expect((await presign.POST(request(image))).status).toBe(409);
  expect(mocks.sign).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({ data: [asset, asset] });
  expect((await complete.POST(request({ assetId: id }))).status).toBe(409);
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
});

it.each([{ destination: undefined }, { destination: 'reserves' }, { kind: 'document' }])(
  'keeps other purposes on the fenced registry path', async fields => {
    mocks.rpc.mockResolvedValueOnce({ error: { message: 'PLAN_V3_AUTHORITY_FENCED' } });
    expect((await presign.POST(request({ ...image, ...fields }))).status).toBe(400);
    expect(mocks.rpc).toHaveBeenCalledWith('server_begin_media_upload', expect.anything());
    expect(mocks.sign).not.toHaveBeenCalled();
  });

it('preserves ordinary reservations outside the configured tenant', async () => {
  vi.stubEnv('PLAN_READER_V3_ORG', id);
  mocks.rpc.mockResolvedValueOnce({ data: [asset] });
  expect((await presign.POST(request(image))).status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledWith('server_begin_media_upload', expect.anything());
  expect(mocks.sign).toHaveBeenCalledWith(key, 'image/jpeg', false);
});

function pinSource(source: string) {
  const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
  vi.stubEnv('PLAN_SOURCE_R2_KEYS', sha(source));
  vi.stubEnv('PLAN_SOURCE_R2_PIN', sha(sha(source)));
}

it('blocks missing or mismatched manifests and never signs over a source even with create-only', async () => {
  vi.stubEnv('PLAN_SOURCE_R2_KEYS', undefined);
  vi.stubEnv('PLAN_SOURCE_R2_PIN', undefined);
  await expect(presignR2Upload(key, 'image/jpeg', true)).rejects.toThrow('R2_WRITE_GUARD');
  pinSource(key);
  await expect(presignR2Upload(key, 'image/jpeg', true)).rejects.toThrow('R2_WRITE_GUARD');
  vi.stubEnv('PLAN_SOURCE_R2_KEYS', '0'.repeat(64));
  await expect(presignR2Upload(key, 'image/jpeg', true)).rejects.toThrow('R2_WRITE_GUARD');
  expect(fetch).not.toHaveBeenCalled();
});

it('uses the real offline signer to bind the create-only condition and the MIME type', async () => {
  for (const name of ['ACCOUNT_ID','ACCESS_KEY_ID','SECRET_ACCESS_KEY','BUCKET']) vi.stubEnv('R2_' + name, 'fixture');
  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  const original = org + '/document/' + id + '/original.pdf';
  vi.stubEnv('PLAN_SOURCE_R2_KEYS', digest(original));
  vi.stubEnv('PLAN_SOURCE_R2_PIN', digest(digest(original)));
  await expect(presignR2Upload(original, 'application/pdf', true)).rejects.toThrow('R2_WRITE_GUARD');
  const signed = await presignR2Upload(key, 'image/jpeg', true);
  expect(new URL(signed.uploadUrl).searchParams.get('X-Amz-SignedHeaders')?.split(';'))
    .toEqual(expect.arrayContaining(['content-type', 'if-none-match']));
  expect(fetch).not.toHaveBeenCalled();
});

it('sends the signed condition and explicit purpose from the web uploader', async () => {
  const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
    assetId: id, mediaRef: asset.media_ref, provider: 'r2', uploadUrl: 'https://fixture.invalid', createOnly: true,
  })).mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal('fetch', mock);
  const file = new File(['image'], 'photo.jpg', { type: 'image/jpeg' });
  await uploadRegisteredWebFile('photos', file, 'prefix', { destination: 'inventory_products' });
  expect(JSON.parse(String(mock.mock.calls[0][1]?.body)).destination).toBe('inventory_products');
  expect(mock.mock.calls[1][1]?.headers).toMatchObject({ 'If-None-Match': '*' });
});
