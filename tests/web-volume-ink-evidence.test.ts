import {describe,expect,it} from 'vitest';
import {restoreNotches,sharedBacking} from '../vercel-app/app/web/plan-reserve-workspace/volume-ink-evidence';

function sample(mode:string,turns=0){
  const n=220,slab=new Uint8Array(n*n),pixels=new Uint32Array(n*n).fill(0xffffffff);
  function rotate(x:number,y:number,edge:number){
    for(let i=0;i<turns;i++)[x,y]=[edge-y,x];
    return {x,y};
  }
  const index=(x:number,y:number)=>{const p=rotate(x,y,n-1);return p.x+p.y*n;};
  for(let y=40;y<180;y++)for(let x=50;x<180;x++){
    if(x>=130||y<88||y>=100)slab[index(x,y)]=1;
    const wall=y>=100&&y<104&&mode!=='thin';
    const end=(x===50||x===130)&&mode!=='open';
    const dash=y===88&&(x%12<9||mode==='solid')&&mode!=='blank';
    const crossing=x>=70&&x<=73&&y>=85&&y<=94&&mode!=='empty';
    if(wall||end||dash||crossing)pixels[index(x,y)]=0xff000000;
  }
  if(mode==='split')for(let y=40;y<100;y++)slab[index(91,y)]=0;
  const ring=[[50,40],[180,40],[180,180],[50,180],[50,100],[130,100],[130,88],[50,88]].map(([x,y])=>{
    const p=rotate(x,y,n);return {x:p.x*100/n,y:p.y*100/n};
  });
  const result=restoreNotches({width:n,height:n,pixels},slab,[mode==='hole'?ring.reverse():ring]);
  return [result,slab[index(72,92)],slab[index(49,92)]];
}

describe('local wall evidence',()=>{
  it('distinguishes a crossed annotation from the facade after rotation',()=>{
    for(let i=0;i<4;i++)expect(sample('closed',i)).toEqual([true,1,0]);
  });
  it('keeps voids, continuous edges, missing returns and blank gaps intact',()=>{
    for(const mode of ['thin','open','blank','solid','empty','split','hole'])
      expect(sample(mode)).toEqual([false,0,0]);
  });
  it('requires a common thick stroke behind two separately observed bowls',()=>{
    const wall=(t:number,d:number)=>t>=-10&&t<=-7&&d>=-22&&d<=6?0:255;
    expect(sharedBacking(wall,8,-16)).toBe(true);
    expect(sharedBacking(wall,8,0)).toBe(false);
    expect(sharedBacking(wall,8,16)).toBe(false);
    expect(sharedBacking((t,d)=>d<-4&&d>-12?255:wall(t,d),8,-16)).toBe(false);
    expect(sharedBacking(t=>Math.abs(t+8)<.4?0:255,8,-16)).toBe(false);
  });
});
