import {describe,expect,it} from 'vitest';
import {tracePassage} from '../vercel-app/app/web/plan-reserve-workspace/volume-passage';

const extent=800;
const point=(x:number,y:number)=>({x:x/8,y:y/8});
const segment=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
const cross=segment(140,400,220,400);
const flanks=[segment(148,400,148,160),segment(212,400,212,160)];
const walls=[cross,...flanks];
const sliders=[segment(34,336,144,336),segment(256,336,350,336)];
const shapes=[[point(10,110),point(510,110),point(510,400),point(10,400)]];
function sketch(exclude='',rotate=false) {
  const pixels=new Uint32Array(extent*extent).fill(0xffffffff);
  function stroke(x:number,y:number,u:number,v:number){
    for(let i=x;i<=u;i++)for(let j=y;j<=v;j++)pixels[rotate?i*extent+j:j*extent+i]=0;
  }
  stroke(140,400,220,400);
  if(exclude!=='tread')stroke(148,407,212,407);
  if(exclude!=='flanks')for(const x of [148,212])stroke(x,160,x,407);
  if(exclude!=='mark')stroke(180,390,180,407);
  if(exclude==='blocked')stroke(148,308,212,311);
  return {pixels,width:extent,height:extent};
}

describe('Exterior passage threshold',()=>{
  it('retains the two ends of the measured outline and the side walls',()=>{
    const result=tracePassage(sketch(),walls,shapes,sliders);
    expect(result.thresholds).toEqual([segment(148,400,212,400)]);
    expect(result.walls).toEqual([segment(140,400,148,400),segment(212,400,220,400),...flanks]);
  });
  it('handles a vertical entrance and reversed stroke',()=>{
    const transpose=({x,y}:{x:number;y:number})=>({x:y,y:x});
    const turn=(line:typeof cross)=>({a:transpose(line.b),b:transpose(line.a)});
    const result=tracePassage(sketch('',true),walls.map(turn),shapes.map(r=>r.map(transpose)),sliders.map(turn));
    expect(result.thresholds).toEqual([turn(segment(148,400,212,400))]);
  });
  it('requires an exterior step with two returns, a mark and a clear passage',()=>{
    for(const missing of ['tread','flanks','mark','blocked']){
      const result=tracePassage(sketch(missing),walls,shapes,sliders);
      expect(result.thresholds).toEqual([]);
      expect(result.walls).toBe(walls);
    }
  });
  it('never treats an interior wall, misaligned facade or isolated gap as an entrance',()=>{
    const full=[[point(10,110),point(510,110),point(510,510),point(10,510)]];
    expect(tracePassage(sketch(),walls,full,sliders).thresholds).toEqual([]);
    expect(tracePassage(sketch(),walls,shapes,[sliders[0],segment(256,365,350,365)]).thresholds).toEqual([]);
    expect(tracePassage(sketch(),[cross],shapes,sliders).thresholds).toEqual([]);
    expect(tracePassage(sketch(),walls,shapes,[]).thresholds).toEqual([]);
  });
  it('rejects invalid rasters or traces without changing source geometry',()=>{
    expect(tracePassage({...sketch(),width:0},walls,shapes,sliders).walls).toBe(walls);
    expect(tracePassage(sketch(),walls,shapes,[...sliders,segment(-1,240,240,240)]).walls).toBe(walls);
  });
});
