import type { Operators } from '../../../../lib/copilot/plan-extract-vector';

// PDF.js 6.2 turns its numeric paths into browser Path2D objects as it paints.
// Its operationsFilter runs just *before* each draw. Keep the numbers in this
// read only. The filter must never skip an operation or change the painting.
type RenderList = { fnArray:number[]; argsArray:unknown[][]; lastChunk?:boolean };
type Render = { _internalRenderTask?:{ operatorList?:RenderList } };
export function captureVectors() {
  let list:RenderList|undefined;
  const args:unknown[][]=[];
  let next=0;
  let inAnnotation=false;
  let points=0;
  function collect(i:number) {
    if (!list) return true;
    try {
      // A PDF dependency can yield and then repeat the same index.
      if (i===next-1 && i>=0) return true;
      const op=list.fnArray[i];
      if (i!==next || i>=300_000 || !Number.isInteger(op)) {
        list=undefined;
        return true;
      }
      // Render annotations as usual but never feed them to the extractor.
      // Only accept a well-formed annotation suffix. Fall back on any
      // interleaved page operators or unbalanced markers.
      if (op===80 || op===81 || inAnnotation) {
        if ((op===80 && inAnnotation) || (op===81 && !inAnnotation)) list=undefined;
        inAnnotation=op!==81;
        next++;
        return true;
      }
      // Repeated image groups and optimized fills need the original operators.
      if (args.length!==i || op===84 || op===87 || op===88 || op===89 || op===94) {
        list=undefined;
        return true;
      }
      const a=list.argsArray[i];
      if (op===91) {
        const path=Array.isArray(a?.[1]) ? a[1][0] : undefined;
        if (!(path instanceof Float32Array) || (points+=path.length)>4_000_000) {
          list=undefined;
          return true;
        }
        args.push([a[0],[path],a[2]]);
      } else args.push(a);
      next++;
    } catch { list=undefined; }
    return true;
  }
  return {
    collect,
    attach(task:unknown) {
      // The render list is optional and version-specific. Fall back to the
      // public, annotation-free API if any required field becomes unavailable.
      try { list=(task as Render)?._internalRenderTask?.operatorList; }
      catch { list=undefined; }
    },
    finish():Operators|undefined {
      if (list?.lastChunk && !inAnnotation && args.length>0 && list.fnArray.length===next && list.argsArray.length===next) {
        return {fnArray:list.fnArray.slice(0,args.length),argsArray:args};
      }
    },
  };
}
