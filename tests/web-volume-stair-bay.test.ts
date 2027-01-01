import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {stairBay} from '../vercel-app/app/web/plan-reserve-workspace/volume-stair-bay';
import {terraceReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-terrace-returns';

const P=(x:number,y:number)=>({x:10+x/24,y:12+y/24});
const local=({x,y}:ReturnType<typeof P>)=>({x:(x-10)*24,y:(y-12)*24});
const frame={P,local,inside:({x,y}:ReturnType<typeof P>)=>x>=-2&&x<=252&&y>=-2&&y<=312,
  scale:1/24,ink:(x:number,y:number)=>[12,60,65,68,6,243].some(i=>Math.abs(x-i)<.2)||
    [2,26,178,184,236,310,315,398].some(i=>Math.abs(y-i)<.2)||
    (y>243&&y<245&&((x>=18&&x<34)||(x>=55&&x<73)))};
const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
const rect=(x:number,y:number,u:number,v:number)=>[P(x,y),P(u,y),P(u,v),P(x,v)];
function make():VolumeLevel{
  return {rooms:[],pins:[],width:1000,height:1000,printScale:100,id:'s',label:'',
    guestWallView:[line(64,0,64,160),{...line(64,160,64,180),widthPct:8/24},line(10,0,10,180),
      line(0,180,67,180),line(67,180,67,240),line(55,0,250,0),line(10,240,100,240),line(10,240,10,296),
      line(6,310,12,310),line(119,310,131,310),line(235,310,243,310),line(125,240,125,310),
      line(0,296,10,296),line(239,296,250,296),line(0,0,0,310),line(250,0,250,310)],
    stairs:[rect(14,25,56,178)],stairRuns:[{arrival:true,inferred:true,steps:18}],
    wingFloors:[{outline:rect(0,0,250,400),patches:[{finish:'living',points:rect(0,180,67,240)},
      {finish:'bath',points:rect(10,240,125,310)}]}],
    insetCounters:[rect(67,160,87,240)],wardrobes:[rect(67,88,87,160)],basins:[rect(73,174,81,186),rect(73,204,81,216)],
    baths:[rect(16,244,36,296)],guestMarks:[{kind:'block',ring:rect(51,282,77,296)}],
    decks:[rect(0,310,250,400)],sliders:[{...line(12,310,119,310),panels:3},{...line(131,310,235,310),panels:3}]};
}
describe('stair and wet return',()=>{
  it('uses the same face on both sides of the end junction',()=>{
    const n=make(),m=stairBay(n,frame);
    expect(m.stairs![0][2]).toEqual(P(60,178));
    expect(m.stairRuns).toBe(n.stairRuns);
    for(const i of [0,1,4]){
      const wall=m.guestWallView![i];
      expect(local(wall.a).x+wall.widthPct!*12).toBeCloseTo(68);
    }
    expect(local(m.wardrobes![0][0]).x).toBeCloseTo(68);
    expect(local(m.insetCounters![0][0]).x).toBeCloseTo(68);
    expect(m.wingFloors![0].patches.map(z=>z.finish)).toEqual(['bath']);
    expect(m.guestMarks?.map(z=>z.kind)).toEqual(['block','shelf','shelf']);
    expect(m.sliders?.map(z=>z.stagger)).toEqual([1,-1]);
    expect(local(m.sliders![0].a).x).toBeCloseTo(6);
    expect(local(m.sliders![1].b).x).toBeCloseTo(243);
  });
  it('follows mirrored runners and a narrower centre post',()=>{
    const m=stairBay(make(),{...frame,ink:(x,y)=>frame.ink(x,y)||
      (y>300&&y<307&&x>123&&x<129)||(y>312&&y<314&&(x<52||x>192))});
    expect(m.sliders?.map(s=>s.stagger)).toEqual([-1,1]);
    const post=m.guestWallView![9],wall=m.guestWallView![11];
    expect(post.widthPct!).toBeLessThan(wall.widthPct!);
    expect(local(post.a).y).toBeCloseTo(local(wall.b).y);
    expect(local(post.a).x-post.widthPct!*12).toBeCloseTo(local(m.sliders![0].b).x);
  });
  it('keeps the paving with a measured projecting pier',()=>{
    const n=make();
    n.posts=[{...line(-2,20,10,20),square:true},{...line(-2,290,10,290),square:true}];
    n.wingFloors![0].patches.push({finish:'terrace',points:rect(0,310,250,400)});
    const m=stairBay(n,{...frame,ink:(x,y)=>Math.abs(x+2)<.1||frame.ink(x,y)});
    expect(local(m.decks![0][0]).x).toBeCloseTo(-2);
    expect(m.wingFloors![0].patches.at(-1)?.points).toEqual(m.decks![0]);
  });
  it('ignores a blank scan, an access and a non-arrival',()=>{
    const n=make();
    expect(stairBay(n,{...frame,ink:()=>false})).toBe(n);
    n.doors=[line(12,180,38,180)];
    expect(stairBay(n,frame)).toBe(n);
    n.doors=[];n.stairRuns=[{steps:18}];
    expect(stairBay(n,frame)).toBe(n);
  });
  it('does not infer glazing or shelves from an incomplete pair',()=>{
    const n=make();n.sliders!.pop();n.guestMarks=[];
    const m=stairBay(n,frame);
    expect(m.sliders).toBe(n.sliders);expect(m.guestMarks).toEqual([]);
  });
  it('fits opposite tracks in a rotated and foreshortened view',()=>{
    const p=(u:number,v:number)=>({x:40-v,y:10+.5*u});
    const deck=[p(0,0),p(0,30),p(100,30),p(100,0)];
    const rows=[{a:p(3,1),b:p(49,1),gauge:4,panels:3,stagger:1},
      {a:p(51,1),b:p(96,1),gauge:4,panels:3,stagger:-1}];
    expect(terraceReturns(deck,rows,.5)?.map(q=>q.width)).toEqual([3,1.8,4]);
    expect(terraceReturns(deck,rows.slice(1),.5)).toBeUndefined();
    rows[1].stagger=1;
    expect(terraceReturns(deck,rows,.5)).toBeUndefined();
  });
});
