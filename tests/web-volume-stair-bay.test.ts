import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {guestReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-guest-returns';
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

describe('guest wall faces',()=>{
  it('caps the landing jambs at the printed face and centres the skew leaf',()=>{
    const n=make();
    n.guestWallView!.push(line(114,0,114,14),line(114,42,114,47),
      line(64,47,114,47),line(111,47,111,113),line(236,0,236,63),line(144,63,236,63));
    n.doors=[line(113.5,14,114.5,42)];
    const m=stairBay(n,{...frame,ink:(x,y)=>frame.ink(x,y)||Math.abs(x-114)<.1||Math.abs(x-111)<.1});
    const [post,,,back,edge]=m.guestWallView!.slice(-6);
    expect(local(post.a).y).toBeCloseTo(2);
    expect(post.widthPct).toBeGreaterThan(0);
    expect(edge.widthPct).toBeGreaterThan(0);
    expect(m.doors![0].a).toEqual(post.b);
    expect(local(m.doors![0].b).x).toBeCloseTo(local(back.a).x);
    expect(local(m.doors![0].b).y).toBeCloseTo(42);
  });
  const print={...frame,ink:(x:number,y:number)=>Math.abs(x-7)<.55||Math.abs(x-242)<.55||
    Math.abs(y-310)<4||Math.abs(y-398)<1};
  function single(panels:number){
    const n=make();
    n.guestWallView=[line(0,0,0,310),line(250,0,250,310),line(0,310,9,310),line(240,310,250,310)];
    n.sliders=[{...line(240,310,9,310),panels}];
    n.decks=[[P(0,310),P(0,400),P(250,400),P(250,310)]];
    return n;
  }
  for(const count of [5,6])it('fits two banks on '+count+' leaves without splitting the opening',()=>{
    const n=single(count),m=guestReturns(n,print);
    expect(m.sliders).toHaveLength(1);
    const s=m.sliders![0];
    expect(s.panels).toBe(count);
    expect(s.stagger).toBe(1);
    expect(local(s.a).x).toBeCloseTo(7);
    expect(local(s.b).x).toBeCloseTo(242);
    expect(guestReturns(m,print)).toBe(m);
    const rows=[{...s,gauge:s.widthPct}];
    expect(terraceReturns(m.decks![0],rows,1)?.length).toBe(3);
  });
  it('retains the narrow pier between unequal banks',()=>{
    const n=single(5);
    n.guestWallView!.push(line(145,310,150,310),line(147,175,147,310));
    n.sliders=[{...line(9,310,145,310),panels:3},{...line(150,310,240,310),panels:2}];
    const m=guestReturns(n,print);
    expect(m.sliders?.map(s=>s.stagger)).toEqual([1,-1]);
    expect(local(m.sliders![1].a).x-local(m.sliders![0].b).x).toBeCloseTo(5);
    n.guestWallView!.pop();
    expect(guestReturns(n,print)).toBe(n);
  });
  it('requires separate faces, a clear opening and a supported panel count',()=>{
    const n=single(5);
    for(const ink of [()=>false,()=>true,(x:number,y:number)=>x<230&&print.ink(x,y)])
      expect(guestReturns(n,{...print,ink})).toBe(n);
    const short=single(3);
    expect(guestReturns(short,print)).toBe(short);
    n.doors=[line(75,310,105,310)];
    expect(guestReturns(n,print)).toBe(n);
  });
});

describe('projected terrace corners',()=>{
  for(const zoom of [1,8,32])it('keeps the same inside and outside faces at zoom '+zoom,()=>{
    const p=(u:number,v:number)=>({x:120-v*zoom,y:40+u*zoom*.6});
    const deck=[p(0,0),p(.003,30),p(100,30.01),p(100,.01)];
    const rows=[{a:p(3,1),b:p(96,1),gauge:4*zoom,panels:6,stagger:1}];
    const sides=terraceReturns(deck,rows,.6)!;
    expect(sides).toHaveLength(3);
    expect(sides[0].width/zoom).toBeCloseTo(3);
    expect(sides[2].width/zoom).toBeCloseTo(4);
    expect((sides[2].a.y-40)/(.6*zoom)+sides[2].width/(2*zoom)).toBeCloseTo(100);
    expect((sides[2].a.y-40)/(.6*zoom)-sides[2].width/(2*zoom)).toBeCloseTo(96);
    expect(terraceReturns([deck[0],p(1,30),deck[2],deck[3]],rows,.6)).toBeUndefined();
    expect(terraceReturns(deck,[{...rows[0],b:p(96,2)}],.6)).toBeUndefined();
  });
});
