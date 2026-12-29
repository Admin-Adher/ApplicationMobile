import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { comparisonOverviews } from '../vercel-app/lib/copilot-comparison-images';

const sharp = createRequire(resolve(import.meta.dirname,'../vercel-app/package.json'))('sharp');
const prefix='data:image/jpeg;base64,';

async function sheet(index:number){
  const width=1800,height=1200;
  const pixels=Buffer.alloc(width*height*3,255);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const off=3*(y*width+x);
    if((x+index)%23===0||y%31===0||((x+y*index)%97===0))pixels.fill(0,off,off+3);
    if(x<100&&y<100){pixels[off]=240;pixels[off+1]=12;pixels[off+2]=20;}
  }
  const data=await sharp(pixels,{raw:{width,height,channels:3}}).jpeg({quality:86}).toBuffer();
  return prefix+data.toString('base64');
}
describe('Bounded comparison overviews',()=>{
  it('leaves small pairs and the single-sheet path untouched',async()=>{
    for(const input of [[],['one','two'],['x'.repeat(500_000)]]){
      expect(await comparisonOverviews(input)).toBe(input);
    }
  });
  it('rejects duplicate or empty views even when no resize is necessary',async()=>{
    expect(await comparisonOverviews(['one','one'])).toBeUndefined();
    expect(await comparisonOverviews(['one',''])).toBeUndefined();
  });
  it('keeps both complete, distinct colour sheets in order without changing originals',async()=>{
    const originals=await Promise.all([sheet(1),sheet(2)]);
    const saved=[...originals];
    expect(originals[0].length+originals[1].length).toBeGreaterThan(320_000);
    const views=await comparisonOverviews(originals);
    expect(originals).toEqual(saved);
    expect(views).toHaveLength(2);
    expect(views![0]).not.toBe(views![1]);
    for(const view of views!){
      expect(view.length).toBeLessThanOrEqual(160_000);
      const meta=await sharp(Buffer.from(view.slice(prefix.length),'base64')).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.channels).toBe(3);
      expect(meta.width/meta.height).toBeCloseTo(1.5,2);
      expect(meta.exif).toBeUndefined();
    }
    expect(await comparisonOverviews([...originals].reverse())).toEqual([...views!].reverse());
    expect(await comparisonOverviews([originals[0],originals[0]])).toBeUndefined();
  },15000);
  it('does not silently forward malformed, remote or oversized images',async()=>{
    for(const value of [prefix+'/9j/'+'a'.repeat(350000),'https://invalid.test/'+'x'.repeat(350000),prefix+'/9j/'+'a'.repeat(1400000)]){
      expect(await comparisonOverviews([value,'small'])).toBeUndefined();
    }
  });
});
