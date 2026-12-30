import {describe,expect,it} from 'vitest';
import {bathTap} from '../vercel-app/app/web/plan-reserve-workspace/volume-bath-tap';

function drawing(angle:number,strokes:[number,number][],reach=4){
  const width=196,height=156;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(u:number,v:number)=>({x:50+100*(c*u-s*v)/width,y:50+100*(s*u+c*v)/height});
  const bath=[point(-24,-54),point(24,-54),point(24,54),point(-24,54)];
  for(let i=0;i<pixels.length;i++){
    const dx=i%width+.5-width/2,dy=Math.floor(i/width)+.5-height/2;
    const u=(c*dx+s*dy)/3,v=(c*dy-s*dx)/3;
    const rim=Math.hypot(u,Math.max(0,Math.abs(v)-10));
    const tap=strokes.some(([a,b])=>{
      const x=8-a*u,y=18-b*v;
      return Math.hypot(x,y)<2||Math.abs(x-y)<1.15&&x+y>0&&x+y<2*reach;
    });
    if(tap||Math.abs(rim-8)<.4||Math.hypot(u,v)<1)pixels[i]=0xff090909;
  }
  return {sheet:{width,height,pixels},bath};
}

describe('bath mixer from printed corner spout',()=>{
  it('projects the spout into the same local corner through rotation and reflection',()=>{
    for(const angle of [0,.48,-1.23])for(const a of [-1,1])for(const b of [-1,1]){
      const {sheet,bath}=drawing(angle,[[a,b]]);
      const tip=bathTap(sheet,bath);
      expect(tip?.u).toBeCloseTo(.5+a*.25,1);
      expect(tip?.v).toBeCloseTo(.5+b*(.5-4/36),1);
      const swapped=bathTap(sheet,[bath[0],bath[3],bath[2],bath[1]]);
      expect(swapped?.u).toBeCloseTo(tip!.v,3);
      expect(swapped?.v).toBeCloseTo(tip!.u,3);
    }
  });
  it('ignores a rim, a drain, crossing hatches, competing corners and incomplete footprints',()=>{
    for(const {sheet,bath} of [drawing(0,[]),drawing(.2,[[1,-1]],10),drawing(.38,[[1,-1],[-1,1]])]){
      expect(bathTap(sheet,bath)).toBeUndefined();
      expect(bathTap(sheet,bath.slice(0,3))).toBeUndefined();
    }
  });
});
