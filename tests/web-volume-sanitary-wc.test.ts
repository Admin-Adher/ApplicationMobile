import {describe,expect,it} from 'vitest';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';

const slab=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
type Shape='pan'|'tap'|'urinal'|'box'|'empty';
function row(shapes:Shape[],angle=0,wall=true){
  const pixels=new Uint32Array(240*240).fill(0xffffffff);
  const u=Math.cos(angle),v=Math.sin(angle);
  for(let y=0;y<240;y++)for(let x=0;x<240;x++){
    const t=(x-120)*u+(y-120)*v;
    const d=(y-120)*u-(x-120)*v;
    const ink=shapes.some((shape,i)=>{
      if(shape==='empty')return false;
      const a=Math.abs(d-(i-1)*36);
      const shell=t>=-11&&t<=2&&Math.abs(a-6)<.8;
      const arc=t>=2&&Math.abs(Math.hypot(a,t-2)-6)<.8;
      const tank=a<=6&&Math.abs(t+7)<.8;
      if(shape==='box')return shell||tank||(a<=6&&Math.abs(t-8)<.8)||
        (t>=2&&t<=8&&Math.abs(a-6)<.8);
      if(shape==='urinal')return shell||arc;
      if(shape==='tap'&&Math.hypot(t,a)<2.4)return true;
      return shell||arc||tank;
    });
    if(wall&&Math.abs(t+12)<=1.2)pixels[y*240+x]=0xff292929;
    else if(ink)pixels[y*240+x]=0xff959595;
  }
  return {pixels,width:240,height:240};
}
describe('Closed pans in repeated stalls',()=>{
  it.each([0,Math.PI/2,.12])('fits the open front away from the support at %s radians',angle=>{
    const fittings=traceSanitary(row(['pan','pan','pan'],angle),[slab]);
    expect(fittings.toilets).toHaveLength(3);
    for(const [a,,,b] of fittings.toilets){
      const axis=Math.atan2(b.y-a.y,b.x-a.x);
      expect(Math.cos(axis-angle)).toBeGreaterThan(.999);
    }
    expect(fittings.bidets).toEqual([]);
  });
  it.each(['tap','urinal','box','empty'] as const)('does not fill an adjacent %s stall',shape=>{
    const fittings=traceSanitary(row(['pan','pan',shape]),[slab]);
    expect(fittings.toilets).toHaveLength(2);
  });
  it('rejects a lone pan without bathroom context, a missing wall and a clipped pair',()=>{
    expect(traceSanitary(row(['pan']),[slab]).toilets).toEqual([]);
    expect(traceSanitary(row(['pan','pan'],0,false),[slab]).toilets).toEqual([]);
    const hole=[{x:44,y:43},{x:55,y:43},{x:55,y:57},{x:44,y:57}];
    expect(traceSanitary(row(['pan','pan']),[slab,hole]).toilets).toEqual([]);
  });
});
