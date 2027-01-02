import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitSofaBack} from '../vercel-app/app/web/plan-reserve-workspace/volume-sofa-backing';
import {insetFittings} from '../vercel-app/app/web/plan-reserve-workspace/volume-inset-fittings';

const P=(x:number,y:number)=>({x:55-y/16,y:8+x/16});
const local=({x,y}:ReturnType<typeof P>)=>({x:(y-8)*16,y:(55-x)*16});
const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
const rect=(x:number,y:number,u:number,v:number)=>[P(u,y),P(u,v),P(x,v),P(x,y)];
const empty:VolumeLevel={id:'a',label:'',pins:[],rooms:[],width:1000,height:1000,guestWallView:[]};
const frame={P,local,inside:({x,y}:ReturnType<typeof P>)=>x>=0&&y>=0&&x<240&&y<350,scale:1/16};
const dark=(x:number,y:number)=>
  (x>8&&x<71&&(Math.abs(y-80)<.8||Math.abs(y-85)<.8))||
  (y>85&&y<116&&[10,27,54,67].some(v=>Math.abs(x-v)<.65))||
  (Math.abs(y-101)<4&&x>24&&x<26);
function booth():VolumeLevel{
  return {...empty,doors:[line(50,80,26,80)],basins:[rect(56,108,67,94)],
    insetCounters:[rect(54,118,74,80)],toilets:[rect(9.5,96,24,106).reverse()],
    guestWallView:[line(0,80,26,80),line(50,80,74,80),line(7,80,7,118),
      {...line(0,119,78,119),widthPct:4/16},{...line(75,60,75,118),widthPct:8/16},
      line(60,118,60,148)]};
}
describe('Recessed fittings on rotated sheets',()=>{
  it('joins both jambs, preserves facing, and clips the counter to the compartment',()=>{
    const n=booth(),f={...frame,ink:dark,faint:dark},m=insetFittings(n,f);
    const [a,b]=m.guestWallView!,d=m.doors![0];
    expect(a.b).toEqual(d.b);
    expect(b.a).toEqual(d.a);
    expect(local(d.b).x).toBeCloseTo(27);
    expect(local(d.b).y).toBeGreaterThan(82);
    const [rear,,nose]=m.toilets![0].map(local);
    expect(nose.x).toBeGreaterThan(24);
    expect(nose.x).toBeLessThan(local(d.b).x);
    expect(rear.x).toBeLessThan(nose.x);
    const top=m.insetCounters![0].map(local);
    expect(top[0]).toEqual({x:71,y:117});
    expect(top[2].y).toBeGreaterThan(84);
    expect(local(m.basins![0][0]).x).toBe(67);
    expect(local(m.guestWallView![5].a).y).toBe(119);
    expect(insetFittings(m,f)).toEqual(m);
  });
  it('leaves conflicts, solid ink, missing rails and reversed pans alone',()=>{
    const n=booth(),f={...frame,ink:dark,faint:dark};
    for(const ink of [()=>false,()=>true,(x:number,y:number)=>y<84&&dark(x,y)])
      expect(insetFittings(n,{...f,ink})).toBe(n);
    for(const other of [{...n,passages:[line(12,86,20,86)]},{...n,toilets:[rect(9,96,24,106)]}])
      expect(insetFittings(other,f)).toBe(other);
  });
  it('keeps the short section and restores only a bounded second module',()=>{
    const n={...empty,beds:[rect(90,110,150,160)],benches:[rect(76,129,87,161)],
      nightstands:[rect(140,80,154,103),rect(140,166,154,200)],
      rugs:[rect(84,84,140,104),rect(84,166,140,260)]};
    const ink=(x:number,y:number)=>(x>74&&x<88&&[108,129,161].some(k=>Math.abs(y-k)<.6))||
      (y>107&&y<130&&(Math.abs(x-75)<.6||Math.abs(x-87.5)<.6));
    const f={...frame,ink,faint:ink};
    const m=insetFittings(n,f);
    expect(m.benches).toHaveLength(2);
    expect(local(m.benches![0][1]).y).toBe(local(m.benches![1][0]).y);
    expect(m.beds).toBe(n.beds);
    expect(insetFittings(m,f)).toBe(m);
    expect(insetFittings(n,{...f,faint:(x,y)=>x>76&&ink(x,y)})).toBe(n);
  });
  it('uses the exposed rug edges and keeps each reading light on its own stand',()=>{
    const n={...empty,beds:[rect(90,110,150,160)],benches:[rect(76,129,87,161)],
      nightstands:[rect(140,80,154,103),rect(140,166,154,200)],
      bedsideLights:[rect(142,91,152,101),rect(142,167,152,177)],
      rugs:[rect(84,84,140,104),rect(84,166,140,260)],sofas:[rect(126,210,153,249)]};
    const ink=(x:number,y:number)=>x>=139&&x<=155&&(
      [80,104,165,199].some(k=>Math.abs(y-k)<.6)||Math.abs(x-140)<.6);
    const faint=(x:number,y:number)=>x>82&&x<143&&(
      [83,105,165,259].some(k=>Math.abs(y-k)<.6)||Math.abs(x-83)<.6);
    const m=insetFittings(n,{...frame,ink,faint});
    expect(local(m.rugs![0][0]).y).toBeCloseTo(105);
    expect(local(m.rugs![1][0]).y).toBeCloseTo(259);
    expect(m.sofas).toBe(n.sofas);
    expect(m.bedsideLights).toHaveLength(2);
    for(const [i,lamp] of m.bedsideLights!.entries()){
      const ys=m.nightstands![i].map(p=>local(p).y);
      expect(Math.min(...lamp.map(p=>local(p).y))).toBeGreaterThan(Math.min(...ys));
      expect(Math.max(...lamp.map(p=>local(p).y))).toBeLessThan(Math.max(...ys));
      expect(Math.max(...ys)).toBeCloseTo(i?199:104);
    }
  });
  it('extends only the rear edge to an uninterrupted lining with two cushion seams',()=>{
    const couch=rect(111,245,143,195);
    const n:VolumeLevel={...empty,printScale:50,beds:[rect(90,110,150,160)],
      benches:[rect(76,129,87,161)],nightstands:[rect(140,80,147,103),rect(140,166,147,191)],
      rugs:[rect(84,84,140,104),rect(84,166,140,260)],sofas:[couch],
      guestWallView:[{...line(149,100,149,270),widthPct:4/16}]};
    const print=(x:number,y:number)=>Math.abs(x-147)<.6||Math.abs(x-110)<.6||
      Math.abs(y-195)<.6||Math.abs(y-245)<.6||
      (x>134&&[212.5,227.5].some(t=>Math.abs(y-t)<.6));
    const f={...frame,ink:print,faint:print};
    const m=fitSofaBack(n,f);
    const fitted=m.sofas![0];
    expect(fitted[0]).toEqual(P(147,245));
    expect(fitted[1]).toEqual(P(147,195));
    expect(fitted.slice(2)).toEqual(couch.slice(2));
    expect(m.threePanelBacks).toEqual([fitted[0]]);
    expect(m.guestWallView).toBe(n.guestWallView);
    expect(fitSofaBack(m,f)).toEqual(m);
    for(const other of [{...n,doors:[line(149,196,149,218)]},{...n,sofas:[couch,couch]},
      {...n,sofas:[couch.slice().reverse()]},{...n,printScale:undefined}]){
      expect(fitSofaBack(other,f).sofas).toBe(other.sofas);
    }
    const broken=(x:number,y:number)=>Math.abs(y-212.5)>2&&print(x,y);
    expect(fitSofaBack(n,{...f,ink:broken,faint:broken}).sofas).toBe(n.sofas);
  });
  it('uses the room-facing edge of a partition on either side without a rug or a bedside',()=>{
    for(const mirror of [false,true]){
      const x=(u:number)=>mirror?200-u:u;
      const sofa=rect(x(81),60,x(117),120);
      const wall={...line(x(123),48,x(123),160),widthPct:4/16};
      const n:VolumeLevel={...empty,printScale:50,sofas:[sofa],guestWallView:[wall]};
      const ink=(u:number,v:number)=>Math.abs(x(u)-121)<.7||Math.abs(x(u)-80)<.7||
        Math.abs(v-60)<.7||Math.abs(v-120)<.7||x(u)>107&&[81,99].some(k=>Math.abs(k-v)<.7);
      const f={...frame,ink,faint:ink};
      const m=fitSofaBack(n,f);
      const expected=mirror?[P(x(121),60),P(x(121),120),sofa[2],sofa[3]]:
        [P(x(121),120),P(x(121),60),sofa[3],sofa[2]];
      expect(m.sofas![0]).toEqual(expected);
      expect(m.threePanelBacks).toEqual([expected[0]]);
      const reversed={...n,sofas:[[sofa[1],sofa[0],sofa[3],sofa[2]]]};
      expect(fitSofaBack(reversed,f).sofas).toEqual(m.sofas);
      expect(fitSofaBack(m,f)).toBe(m);
      const obstacle=rect(x(118),74,x(120),98);
      for(const other of [{...n,consoles:[obstacle]},{...n,wardrobes:[obstacle]},
        {...n,sliders:[line(x(123),90,x(123),143)]},
        {...n,guestWallView:[wall,line(x(124),40,x(124),130)]},
        {...n,guestWallView:[line(x(123),48,x(123),99)]}]){
        expect(fitSofaBack(other,f)).toBe(other);
      }
      for(const solid of [true,false]){
        expect(fitSofaBack(n,{...frame,ink:()=>solid,faint:()=>solid})).toBe(n);
      }
    }
  });
});
