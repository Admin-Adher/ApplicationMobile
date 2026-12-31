import {describe,expect,it} from 'vitest';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

type Kind='toilets'|'bidets'|'baths';
function plan(kind:Kind,reverse=false,swap=false,detail=true,tap?:{u:number;v:number}){
  const n=300,data=new Uint8ClampedArray(n*n*4);
  const x=swap?80:30,y=swap?30:80,w=n-2*x,h=n-2*y;
  const point=(u:number,v:number)=>({x:x+w*(reverse?1-u:u),y:y+h*v});
  const read=(u:number,v:number)=>{
    const p=point(u,v),j=4*(Math.floor(p.x)+n*Math.floor(p.y));
    return Array.from(data.subarray(j,j+4));
  };
  const q=[point(0,0),point(1,0),point(1,1),point(0,1)];
  const mesh=lightBuffer(n,n,data,.001,Math.PI/2,false,detail);
  mesh.fixture(q,kind,tap);
  let outside=0;
  for(let i=0;i<n*n;i++){
    const a=i%n,b=Math.floor(i/n);
    if(data[4*i+3]&&(a<x||a>=x+w||b<y||b>=y+h))outside++;
  }
  return {read,outside};
}

describe('Rounded sanitary fixtures',()=>{
  it('keeps the complete bath and the corner mount inside the drawing in both axis orders',()=>{
    for(const reverse of [false,true])for(const swap of [false,true])for(const detail of [false,true]){
      for(const u of [.16,.84])for(const v of [.25,.75]){
        const {read,outside}=plan('baths',reverse,swap,detail,{u,v});
        expect(outside).toBe(0);
        expect(read(.5,.5)).toEqual([175,196,202,255]);
        const x=u>.5?.91:.09,y=v>.5?.91:.09;
        expect(read(x,y)[3]).toBe(255);
        expect(read(x,y)[0]).toBeGreaterThan(180);
        expect(read(u,v)[3]).toBe(255);
      }
    }
  });
  it('keeps a clear toilet opening, a cistern button, and a separate bidet drain',()=>{
    for(const detail of [false,true]){
      const wc=plan('toilets',false,true,detail),bidet=plan('bidets',true,true,detail);
      expect(wc.outside+bidet.outside).toBe(0);
      expect(wc.read(.5,.615)).toEqual([175,196,202,255]);
      expect(wc.read(.1,.615)[0]).toBeGreaterThan(210);
      expect(wc.read(.5,.13)[0]).toBeLessThan(wc.read(.25,.13)[0]);
      expect(bidet.read(.5,.62)).toEqual([175,196,202,255]);
      expect(bidet.read(.5,.417)).not.toEqual(bidet.read(.5,.62));
      expect(bidet.read(.5,.105)[3]).toBe(255);
    }
  });
  it('keeps the tank above the seat, and the bidet mixer below the cistern',()=>{
    const first=(kind:Kind)=>{
      const w=260,h=320,pixels=new Uint8ClampedArray(w*h*4);
      const mesh=lightBuffer(w,h,pixels,600,.18,false,true);
      mesh.fixture([{x:60,y:260},{x:200,y:260},{x:200,y:295},{x:60,y:295}],kind);
      return (x:number)=>Array.from({length:h},(_,i)=>i).find(i=>pixels[4*(i*w+x)+3])??h;
    };
    const wc=first('toilets'),bidet=first('bidets');
    expect(wc(130)).toBeLessThan(100);
    expect(wc(64)).toBeGreaterThan(165);
    expect(bidet(130)).toBeGreaterThan(125);
    expect(bidet(130)).toBeLessThan(bidet(80));
  });
});
