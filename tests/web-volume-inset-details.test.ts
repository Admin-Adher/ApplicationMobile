import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {insetDetails} from '../vercel-app/app/web/plan-reserve-workspace/volume-inset-details';

const P=(x:number,y:number)=>({x:60-y/16,y:20+x/16});
const local=({x,y}:ReturnType<typeof P>)=>({x:(y-20)*16,y:(60-x)*16});
const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
const rect=(x:number,y:number,u:number,v:number)=>[P(x,y),P(u,y),P(u,v),P(x,v)];
const ink=(x:number,y:number)=>
  (x>1&&x<18&&y>=241&&y<257)||
  (x>=22&&y>=241&&(Math.abs(Math.hypot(x-22,y-241.85)-28)<.7||x===22))||
  (y>60&&y<128&&x>5&&x<8)||
  (x>=26&&[64,96,128].some(v=>Math.abs(Math.hypot(x-26,y-v)-16)<.6))||
  (x<=55&&(Math.abs(y-170)<1||y>=173&&y<=177))||
  (x>=100&&x<=112&&(Math.abs(y-140)<.4||y===170||y>=140&&(x<101||x>111)));
const frame={P,local,inside:({x,y}:ReturnType<typeof P>)=>x>=-2&&x<=215&&y>=0&&y<320,scale:1/16,ink,faint:ink};
function fixture():VolumeLevel{
  return {id:'x',width:1000,height:1000,label:'',rooms:[],pins:[],
    wingFloors:[{outline:rect(0,0,215,400),patches:[{finish:'living',points:rect(0,170,55,241)}]}],
    guestWallView:[line(3,241,22,241),line(55,241,70,241),line(55,170,55,280),
      line(70,170,70,241),{...line(0,170,70,170),widthPct:3/16}],
    posts:[{...line(-1,245,11,249),square:true}],suiteAccess:[line(0,182,0,236)],
    swingPairs:[line(79,35,79,51)],doors:[line(55,241,22,241)],
    bayCabinets:[rect(2,259,20,293),rect(58,243,70,280)],
    toilets:[rect(7,143,23,156)],baths:[rect(85,10,140,32)],beds:[rect(114,120,175,169)],
    sofas:[rect(147,201,180,254)],wardrobes:[rect(26,60,2,128)],benches:[rect(100,120,112,170)]};
}
describe('recessed vestibule in a rotated wing',()=>{
  it('keeps the pivot, matches both jambs and fits the square inside the edge',()=>{
    const n=fixture(),m=insetDetails(n,frame);
    const d=m.doors![0];
    expect(d.b).toEqual(P(22,241));
    expect(local(d.a).x).toBeCloseTo(50,0);
    expect(m.guestWallView![1].a).toEqual(d.a);
    expect(m.guestWallView![0].b).toEqual(d.b);
    expect(m.posts![0].a).toEqual(P(3,247));
    expect(m.suiteAccess).toBe(n.suiteAccess);
    expect(m.swingPairs).toBe(n.swingPairs);
    expect(insetDetails(m,frame)).toEqual(m);
  });
  it('wraps a solid post only where both short returns are printed',()=>{
    const n=fixture();
    const marked=(x:number,y:number)=>ink(x,y)||(x===19&&y>241&&y<258)||(x>=2&&x<=20&&y===257.5);
    const m=insetDetails(n,{...frame,ink:marked});
    const returns=m.guestWallView!.filter(s=>s.widthPct===2/16);
    expect(returns.some(s=>local(s.a).x===19&&local(s.b).y===256.5)).toBe(true);
    expect(returns.some(s=>local(s.a).y===257.5&&local(s.b).x===20)).toBe(true);
    expect(m.suiteAccess).toBe(n.suiteAccess);
    expect(insetDetails(m,{...frame,ink:marked})).toEqual(m);
  });
  it('uses the printed backing, short edge and stepped floor boundary',()=>{
    const n=fixture(),m=insetDetails(n,frame);
    const [front,back]=m.wardrobes![0].map(local);
    expect(front.x).toBe(26);
    expect(Math.round(68/(front.x-back.x))).toBe(4);
    expect(local(m.benches![0][0]).y).toBeCloseTo(140,0);
    expect(m.beds).toBe(n.beds);
    expect(local(m.wingFloors![0].patches[0].points[0]).y).toBe(176.5);
    expect(local(m.guestWallView!.at(-1)!.b).x).toBe(55);
  });
  it('skips missing, uniformly dark, unrelated and conflicting evidence',()=>{
    const n=fixture();
    for(const test of [()=>true,()=>false])expect(insetDetails(n,{...frame,ink:test,faint:test})).toBe(n);
    for(const other of [{...n,suiteAccess:[]},{...n,baths:[]},{...n,swingPairs:[]}])
      expect(insetDetails(other,frame)).toBe(other);
    expect(insetDetails({...n,passages:[line(54,235,54,247)]},frame).doors).toBe(n.doors);
  });
});
