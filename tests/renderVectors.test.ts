import { describe, expect, it } from 'vitest';
import { captureVectors } from '../vercel-app/app/web/copilot/render-vectors';

function stream(fnArray:number[], lastChunk=true) {
  const argsArray:unknown[][]=fnArray.map(op=>op===91 ? [20,[new Float32Array([0,5,8])],[0,0,9,10]] : []);
  const job=captureVectors();
  job.attach({_internalRenderTask:{operatorList:{fnArray,argsArray,lastChunk}}});
  return {argsArray,job};
}

describe('numeric paths from the current drawing', () => {
  it('keeps the original path before painting, ignoring annotation geometry and duplicate dependency callbacks', () => {
    const {argsArray,job}=stream([1,91,80,91,81]);
    for(const i of [0,0,1,2,3,4]) expect(job.collect(i)).toBe(true);
    (argsArray[1][1] as unknown[])[0]={painted:true};
    const result=job.finish();
    expect(result?.fnArray).toEqual([1,91]);
    expect(result?.argsArray[1][1]).toEqual([new Float32Array([0,5,8])]);
    expect(result?.argsArray.length).toBe(2);
  });
  it('falls back when annotations are ambiguous or the render stream is incomplete or optimized',()=>{
    for (const ops of [[91,80],[91,81],[80,81],[91,80,80,81],[91,80,81,91],[84],[87],[88],[89],[94]]) {
      const {job}=stream(ops);
      ops.forEach((_,i)=>expect(job.collect(i)).toBe(true));
      expect(job.finish()).toBeUndefined();
    }
    const missing=stream([91,91]).job;
    missing.collect(1);
    expect(missing.finish()).toBeUndefined();
    const partial=stream([91],false).job;
    partial.collect(0);
    expect(partial.finish()).toBeUndefined();
  });
  it('does not alter rendering when the PDF implementation changes or a buffer is not reusable',()=>{
    const fallback=captureVectors();
    fallback.attach({});
    expect(fallback.collect(0)).toBe(true);
    expect(fallback.finish()).toBeUndefined();
    const {argsArray,job}=stream([91]);
    argsArray[0][1]=[{}];
    expect(job.collect(0)).toBe(true);
    expect(job.finish()).toBeUndefined();
  });
});
