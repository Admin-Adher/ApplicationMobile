import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPrivateImage, readPrivatePdf } from '../vercel-app/lib/copilot-file-reader';
import { presignR2Read } from '../vercel-app/lib/r2';

const requireWeb = createRequire(resolve(import.meta.dirname, '../vercel-app/package.json'));
const { PDFDocument } = requireWeb('pdf-lib');
const sharp = requireWeb('sharp');
const origin = 'https://reader-test.supabase.co';
const signed = origin + '/storage/v1/object/sign/private/fixture.pdf?token=test.only.signature';
const fetchFile = vi.fn<typeof fetch>();
const read = (url = signed, page = 1) => readPrivatePdf(url, 'plomberie', new AbortController().signal, page);

// Generated in memory, no real asset, network request or provider credential.
async function fixture(...texts: string[]) {
  const doc = await PDFDocument.create();
  for (const text of texts) {
    const page = doc.addPage([1800, 900]);
    if (text) page.drawText(text, { x: 10, y: 840, size: 4, lineHeight: 8 });
    else page.drawRectangle({ x: 20, y: 40, width: 100, height: 70 });
  }
  const bytes = await doc.save();
  fetchFile.mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } }));
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchFile);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', origin);
  vi.stubEnv('R2_ACCOUNT_ID', 'a'.repeat(32));
  vi.stubEnv('R2_BUCKET', 'test-objects');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'test');
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'local-only');
});
afterEach(() => {
  fetchFile.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Copilot private PDF fallback', () => {
  it('keeps the selected sheet before other passages, including labels past character 25,000', async () => {
    await fixture('plomberie niveau 3', ('A'.repeat(400) + '\n').repeat(65) + 'Chambre 42', 'indifferent');
    const { url } = await presignR2Read('plans/synthetic.pdf');
    const result = await read(url, 2);
    expect(result?.pageCount).toBe(3);
    expect(result?.pages.map(row => row.page)).toEqual([2, 1]);
    expect(result?.pages[0].text.indexOf('Chambre 42')).toBeGreaterThan(25_000);
    expect(result?.pages[1].text).toBe('plomberie niveau 3');
    expect(result?.images).toBeUndefined();
    expect(fetchFile).toHaveBeenCalledOnce();
    expect(fetchFile.mock.calls[0][1]).toMatchObject({ cache: 'no-store', redirect: 'error', credentials: 'omit' });
  }, 15_000);

  it('scans all text pages for surveys even beyond the interactive passage window', async () => {
    await fixture(...Array.from({ length: 19 }, (_, i) => 'Chambre ' + (500+i)));
    const result = await readPrivatePdf(signed, '', new AbortController().signal, 1, true, true);
    expect(result?.pages).toHaveLength(19);
    expect(result?.pages.at(-1)).toEqual({ page: 19, text: 'Chambre 518' });
    expect(result?.images).toBeUndefined();
    expect(fetchFile).toHaveBeenCalledOnce();
  }, 15_000);

  it('renders only the selected textless page as a bounded JPEG', async () => {
    await fixture('', '');
    const result = await read(signed, 2);
    expect(result?.pages).toEqual([{ page: 2, text: '' }]);
    expect(result?.images).toHaveLength(1);
    const image = result!.images![0];
    expect(image.startsWith('data:image/jpeg;base64,/9j/')).toBe(true);
    expect(image.length).toBeLessThanOrEqual(1_400_000);
    const decoded = await requireWeb('@napi-rs/canvas').loadImage(image);
    expect([decoded.width, decoded.height]).toEqual([1200, 600]);
  }, 15_000);

  it('rejects unsigned, cross-host and wrong-bucket URLs before fetching', async () => {
    const { url } = await presignR2Read('plans/synthetic.pdf');
    for (const invalid of [
      signed.replace('https:', 'http:'), signed.replace('.co/', '.co.example.org/'),
      signed.replace('.co/', '.co:9000/'), signed.replace('sign/', 'public/'),
      signed.split('?')[0], signed + '&token=second', 'file:///etc/hosts',
      url.replace('test-objects', 'another-bucket'), url.replace('X-Amz-Signature', 'missing'),
      url.replace('a'.repeat(32), 'b'.repeat(32)), url.split('?')[0],
    ]) expect(await read(invalid)).toBeUndefined();
    expect(await readPrivatePdf(signed, '', AbortSignal.abort(), 1)).toBeUndefined();
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('bounds actual bytes, ignores redirects, bad content and impossible pages', async () => {
    fetchFile.mockResolvedValueOnce(new Response('redirect', { status: 302 }))
      .mockResolvedValueOnce(new Response('html', { headers: { 'content-type': 'application/pdf' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(12 * 1024 * 1024 + 1)));
    await fixture('Chambre 1');
    for (let i = 0; i < 3; i++) expect(await read()).toBeUndefined();
    expect(await read(signed, 2)).toBeUndefined();
    expect(fetchFile).toHaveBeenCalledTimes(4);
  });

  it('cancels a stalled PDF stream when the caller disconnects', async () => {
    const abort = new AbortController();
    const cancel = vi.fn();
    fetchFile.mockResolvedValueOnce(new Response(new ReadableStream({
      pull() { abort.abort(); }, cancel,
    }, { highWaterMark: 0 })));
    expect(await readPrivatePdf(signed, '', abort.signal, 1)).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('Copilot private image fallback', () => {
  const imageURL = signed.replace('fixture.pdf', 'fixture');
  const readImage = (url = imageURL) => readPrivateImage(url, new AbortController().signal);
  const response = (bytes: Uint8Array, mime: string) =>
    new Response(new Uint8Array(bytes), { headers: { 'Content-Type': mime } });

  it('applies EXIF orientation once, strips metadata and returns a bounded JPEG', async () => {
    const bytes = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: 'blue' } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await sharp(bytes).metadata()).exif).toBeDefined();
    fetchFile.mockResolvedValueOnce(response(bytes, 'image/jpeg'));
    const { url } = await presignR2Read('plans/synthetic.jpg');
    const data = await readImage(url);
    expect(data?.startsWith('data:image/jpeg;base64,/9j/')).toBe(true);
    expect(data!.length).toBeLessThanOrEqual(1_400_000);
    const info = await sharp(Buffer.from(data!.split(',')[1], 'base64')).metadata();
    expect(info).toMatchObject({ format: 'jpeg', width: 600, height: 1200 });
    expect(info.exif).toBeUndefined();
    expect(info.orientation).toBeUndefined();
    expect(info.icc).toBeUndefined();
    expect(fetchFile.mock.calls[0][1]).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' });
  });

  it.each(['png', 'webp'])('flattens transparent %s sheets on white without enlarging them', async format => {
    const bytes = await sharp({ create: { width: 30, height: 12, channels: 4, background: '#00000000' } })
      .toFormat(format).toBuffer();
    fetchFile.mockResolvedValueOnce(response(bytes, format === 'png' ? 'image/png' : 'application/octet-stream'));
    const data = await readImage();
    const { data: pixels, info } = await sharp(Buffer.from(data!.split(',')[1], 'base64')).raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([30, 12]);
    expect(Math.min(...pixels)).toBeGreaterThan(245);
  });

  it('refuses videos, animated sheets, wrong signatures, missing authorization and pixel overflows', async () => {
    expect(await readImage(imageURL.split('?')[0])).toBeUndefined();
    expect(await readPrivateImage(imageURL, AbortSignal.abort())).toBeUndefined();
    expect(fetchFile).not.toHaveBeenCalled();
    const png = await sharp({ create: { width: 5, height: 5, channels: 3, background: 'blue' } }).png().toBuffer();
    const oversized = await sharp({ create: { width: 4097, height: 4096, channels: 3, background: 'red' } })
      .jpeg().toBuffer();
    const frames = await sharp(Buffer.concat([Buffer.alloc(12), Buffer.alloc(12, 255)]), {
      raw: { width: 2, height: 4, channels: 3, pageHeight: 2 },
    }).webp({ delay: [50, 50] }).toBuffer();
    expect((await sharp(frames).metadata()).pages).toBe(2);
    for (const invalid of [
      response(png, 'video/mp4'), response(png, 'image/jpeg'), response(frames, 'image/webp'),
      response(Buffer.from('<svg></svg>'), 'image/png'), response(oversized, 'image/jpeg'),
    ]) {
      fetchFile.mockResolvedValueOnce(invalid);
      expect(await readImage()).toBeUndefined();
    }
  });
});
