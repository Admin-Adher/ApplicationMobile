import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

let prepare: (bytes:Uint8Array)=>Promise<unknown>;
let access: (method:string,url:string)=>string;
const web='https://buildtrack-mobile.vercel.app';

beforeAll(async()=>{
  // The headless browser dependencies belong to the Next server, not Expo.
  const moduleUrl=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/plan-prepare-engine.ts')).href;
  ({preparePage:prepare,planRenderRequest:access}=await import(/* @vite-ignore */ moduleUrl));
});

describe('Isolated first-page preparation',()=>{
  it('only serves the exact virtual PDF from the in-memory buffer',()=>{
    expect(access('GET',web+'/__plan_source.pdf')).toBe('source');
    expect(access('GET',web+'/__plan_source.pdf?version=2')).toBe('deny');
    expect(access('POST',web+'/__plan_source.pdf')).toBe('deny');
  });
  it('accepts the production reader and public, versioned Next assets',()=>{
    expect(access('GET',web+'/copilot-reader')).toBe('public');
    for (const path of ['chunks/abc.js','media/pdf.worker.abcd.mjs','media/openjpeg.wasm','css/abc.css','media/abc.woff2']) {
      expect(access('GET',web+'/_next/static/'+path+'?dpl=build')).toBe('public');
    }
  });
  it.each([
    web+'/api/copilot/file', web+'/copilot-reader?file=private',
    web+'/_next/static/../../private.js', web+'/_next/static/unknown.json',
    web+'.invalid/_next/static/entry.js','https://unrelated.invalid/__plan_source.pdf',
    'https://other@buildtrack-mobile.vercel.app/_next/static/app.js',
    'http://buildtrack-mobile.vercel.app/_next/static/app.js','file:///tmp/private','malformed',
  ])('does not contact %s',url=>{
    expect(access('GET',url)).toBe('deny');
  });
  it('rejects empty or non-PDF input before launching Chromium',async()=>{
    await expect(prepare(new Uint8Array())).rejects.toThrow('INPUT');
    await expect(prepare(new TextEncoder().encode('<html></html>'))).rejects.toThrow('INPUT');
  });
});
