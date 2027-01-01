import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wcReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-wc-returns';

function fixture(){
  const width=2000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(400.5-x)/20,y:(350.5+y)/10});
  const line=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
  const ring=(x:number,y:number,u:number,v:number)=>[p(x,y),p(x,v),p(u,v),p(u,y)];
  const fill=(x:number,y:number,u:number,v:number,color=0xff000000)=>{
    for(let i=x;i<=u;i++)for(let j=y;j<=v;j++)pixels[(350+j)*width+400-i]=color;
  };
  fill(0,-85,0,7);fill(-5,-80,-5,-12);
  fill(41,-12,41,14);fill(52,-12,52,14);
  fill(5,-11,23,-11);fill(38,-11,53,-11);fill(6,11,41,11);
  fill(49,-56,49,-45);fill(49,-25,49,-12);fill(44,-4,49,1,0xff888888);
  const base:VolumeLevel={id:'suite',label:'',width,height,pins:[],rooms:[],
    footprints:[ring(-10,-110,100,80)],
    structuralWalls:[line(0,-58,0,-6.5),line(0,6.5,0,70),line(-3,-85.5,-3,-6.5),
      line(54,14,-5,14),line(51,-49,51,3),line(42,-12,42,14),
      line(49,-57,38,-57),line(24,-57,-3,-57),line(23,-11,-5,-11)],
    doors:[line(38,-11,23,-11),line(38,-57,24,-57)],
    openings:[{...line(0,-6.5,0,6.5),casement:true},{...line(-2.5,-98.5,-2.5,-85.5),casement:true}],
    fittings:[{kind:'wcBowl',room:'',ring:ring(6.3,6,19.3,-2.8)},
      {kind:'vanityDouble',room:'',ring:ring(1.8,-12.4,13.3,-55.5)}]};
  return {base,sheet:{width,height,pixels},fill};
}

describe('Window-backed WC returns',()=>{
  it('joins both jambs without sealing the light, restores the shaft and aligns both doors',()=>{
    const {base,sheet}=fixture(),out=wcReturns(sheet,base);
    expect(out.serviceVoids).toHaveLength(2);
    expect(out.posts).toHaveLength(1);
    expect(out.posts![0].square).toBe(true);
    expect(out.bathInsets).toHaveLength(2);
    expect(out.slidingAccess).toHaveLength(1);
    expect(out.thresholds).toEqual(out.slidingAccess);
    const [window,next]=out.openings!;
    expect(window.deepReveal).toBe(true);
    expect(next).toEqual(base.openings![1]);
    const walls=out.structuralWalls!;
    const jambs=walls.filter(w=>w.a.x===window.a.x&&w.b.x===window.b.x);
    expect(jambs).toHaveLength(2);
    expect(jambs[0].b).toEqual(window.a);
    expect(jambs[1].a).toEqual(window.b);
    expect(jambs[0].widthPct).toBeCloseTo(jambs[1].widthPct!,8);
    const [wc,bath]=out.doors!;
    expect(wc.a.x).toBeCloseTo(bath.a.x,8);
    expect(wc.b.x).toBeCloseTo(bath.b.x,8);
    for(const door of [wc,bath]){
      expect(walls.some(w=>w.a.x===door.a.x&&Math.abs(w.a.y-door.a.y)<1e-8)).toBe(true);
      expect(walls.some(w=>w.b.x===door.b.x&&Math.abs(w.b.y-door.b.y)<1e-8)).toBe(true);
    }
    expect(wcReturns(sheet,out)).toBe(out);
  });
  it('leaves the trace alone without a side wall or when a passage conflicts',()=>{
    const {base,sheet,fill}=fixture();
    const conflict={...base,passages:base.doors};
    expect(wcReturns(sheet,conflict)).toBe(conflict);
    fill(52,-9,52,9,0xffffffff);
    expect(wcReturns(sheet,base)).toBe(base);
  });
});
