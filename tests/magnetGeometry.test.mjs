import {test} from 'vitest';
import assert from 'node:assert/strict';
import {buildMagnet} from '../lib/plan-progress/editor/magnet-geometry.js';

const p=(x,y)=>({x,y}),bounds={width:1000,height:700};
const line=(x,y,u,v,kind)=>({a:p(x,y),b:p(u,v),kind});
const build=lines=>buildMagnet(lines,bounds);
const near=(a,b)=>assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<1e-7,JSON.stringify([a,b]));

test('end, middle and projection are distinct options with a caller supplied capture radius',()=>{
  const m=build([line(50,10,110,90),line(110,90,50,10)]);
  assert.equal(m.query(p(49,10),2)[0].kind,'end');
  assert.equal(m.query(p(80.25,50),2)[0].kind,'middle');
  const hits=m.query(p(64.2,30.6),1,{types:['line']});
  assert.equal(hits.length,1);
  near(hits[0].point,p(65,30));
  assert.deepEqual(m.query(p(64.2,30.6),.99),[]);
  assert.deepEqual(m.query(p(50,10),1,{before:[p(50,10)]}),[]);
  assert.deepEqual(m.query(p(80,50),1,{types:[]}),[]);
  assert.equal(m.query(p(80,50),1,{types:new Set(['line'])})[0].kind,'line');
});

test('differentiate a corner, two crossing lines and a T, never extend a segment',()=>{
  const m=build([line(0,20,80,20),line(80,20,80,70),line(50,30,50,0),
    line(20,0,20,20),line(90,10,90,30)]);
  const q=(x,types)=>m.query(p(x,20),.3,{types});
  assert.equal(q(80)[0].kind,'corner');
  assert.equal(q(80,['end'])[0].kind,'end');
  assert.equal(q(80,['corner']).length,1);
  assert.deepEqual(q(80,['cross']),[]);
  for(const x of [50,20]){
    assert.equal(q(x).length,1);
    assert.equal(q(x)[0].kind,'cross');
    assert.deepEqual(q(x,['corner']),[]);
  }
  assert.deepEqual(q(90,['cross']),[]);
  const diag=build([line(110,200,210,300),line(200,110,100,310)]);
  const hit=diag.query(p(140.1,229.9),1)[0];
  assert.equal(hit.kind,'cross');
  near(hit.point,p(140,230));
});

test('repair small scan gaps only on two corresponding raster endpoints, adapting to ink width',()=>{
  const first=line(25,60,100,60),second=line(102,58,102,0);
  const scan=(l,inkWidth)=>({...l,raster:true,inkWidth});
  const corner=lines=>build(lines).query(p(102,60),1,{types:['corner']});
  assert.deepEqual(corner([first,second]),[]);
  assert.deepEqual(corner([scan(first),second]),[]);
  near(corner([scan(first),scan(second)])[0].point,p(102,60));
  const wide=line(25,60,96,60);
  assert.deepEqual(corner([scan(wide),scan(second)]),[]);
  near(corner([scan(wide),scan(second,10)])[0].point,p(102,60));
  assert.deepEqual(corner([scan(line(25,60,90,60)),scan(second,30)]),[]);
  const stem=scan(line(70,0,70,58)),bar=scan(line(10,60,130,60));
  assert.equal(build([stem,bar]).query(p(70,60),.1)[0].kind,'cross');
  assert.deepEqual(build([stem,bar]).query(p(70,60),.1,{types:['corner']}),[]);
  assert.deepEqual(first.b,p(100,60));
});

test('prefer the closest stroke under the pointer when zoomed out and allow finer placement',()=>{
  const m=build([line(0,20,100,20),line(0,30,100,30)]);
  assert.equal(m.query(p(39,20),40)[0].kind,'line');
  assert.equal(m.query(p(39,25),40)[0].kind,'axis');
  assert.equal(m.query(p(.4,20.2),2)[0].kind,'end');
  assert.equal(m.query(p(.4,20.2),2,{precision:true})[0].kind,'line');
  const x=build([line(0,20,100,20),line(50,0,50,40)]);
  assert.equal(x.query(p(50,20),0)[0].kind,'cross');
});

test('clip at the page boundary, ignore malformed and outside paths, retain fractional points',()=>{
  const lines=[line(-20,-20,1020,1020),line(-8,100,-8,300),line(0,-9,100,-1),
    line(NaN,10,2,10),null,line(2,2,2,2),line(0,3,Infinity,9),line(930,75,999.99,48.775)];
  const m=build(lines);
  for(const pos of [p(0,0),p(700,700),p(999.99,48.775)])near(m.query(pos,0,{types:['end']})[0].point,pos);
  assert.deepEqual(m.query(p(0,200),10),[]);
  assert.deepEqual(m.query(p(NaN,200),10),[]);
  for(const r of [-1,NaN,Infinity])assert.deepEqual(m.query(p(2,2),r),[]);
  assert.deepEqual(buildMagnet(lines,{width:0,height:300}).query(p(0,0),5),[]);
});

test('standalone work targets, vertices and AI axes respect independent filters',()=>{
  const m=build([line(60,40,60,40,'work'),line(60,60,120,60,'work'),
    line(20,61,180,61,'ai'),line(40,40,120,40),line(80,0,80,100)]);
  assert.equal(m.query(p(60,40),2)[0].kind,'work');
  assert.equal(m.query(p(60,40),2,{types:['line']})[0].kind,'line');
  assert.deepEqual(m.query(p(59,60.2),3,{types:['work']})[0].point,p(60,60));
  const ai=m.query(p(80,61),3,{types:['ai']})[0];
  assert.equal(ai.kind,'ai');
  assert.deepEqual(m.next(ai,p(70,61)).map(h=>h.point),[p(180,61)]);
  assert.deepEqual(m.query(p(80,61),3,{types:['cross','axis']}),[]);
});

test('infer a duct centre in either edge direction and follow a mitred elbow',()=>{
  const m=build([line(0,90,110,90),line(100,100,0,100),
    line(100,100,100,210),line(110,210,110,90),line(60,80,60,120)]);
  const hit=m.query(p(40,94.8),6)[0];
  assert.equal(hit.kind,'axis');
  near(hit.point,p(40,95));
  assert.equal(m.query(p(40,90),6)[0].kind,'line');
  assert.deepEqual(m.query(p(40,95),2,{types:['line']}),[]);
  const turn=m.next(hit,p(10,95));
  assert.equal(turn.length,1);
  assert.equal(turn[0].kind,'axis');
  assert.equal(turn[0].corner,true);
  near(turn[0].point,p(105,95));
  near(m.next(turn[0],hit.point)[0].point,p(105,210));
  near(m.query(p(105,130),2,{types:['axis']})[0].point,p(105,130));
  const rotated=build([line(20,40,100,100),line(106,92,26,32)]);
  near(rotated.query(p(53,58.5),1,{types:['axis']})[0].point,p(53,58.5));
});

test('do not invent axes from repeated hatching, character strokes, disjoint lines or different runs',()=>{
  for(const lines of [
    [line(0,0,110,0),line(0,10,110,10),line(0,20,110,20)],
    [line(0,0,6,0),line(0,2,6,2)],
    [line(0,0,40,0),line(45,5,85,5)],
    [line(0,0,100,0),line(0,5,40,5)],
    [line(0,0,100,0),line(0,5,100,7)],
    [line(0,0,100,0,'work'),line(0,5,100,5)],
  ])assert.deepEqual(build(lines).query(p(50,5),100,{types:['axis']}),[]);
});

test('only infer across a small split with an intact matching edge, leave the original ink gap open',()=>{
  const first=line(20,0,20,50),second=line(20,102,20,52),opposite=line(38,102,38,0);
  const axis=lines=>build(lines).query(p(29,51),.5,{types:['axis']});
  const m=build([first,second,opposite]);
  near(m.query(p(29,40),1,{types:['axis']})[0].point,p(29,40));
  assert.deepEqual(m.query(p(20,51),.5,{types:['line']}),[]);
  assert.deepEqual(axis([first,second]),[]);
  assert.deepEqual(axis([first,second,line(38,0,38,50),line(38,52,38,102)]),[]);
  assert.deepEqual(axis([first,line(20,55,20,102),opposite]),[]);
  assert.deepEqual(axis([first,line(20.3,52,20.3,102),opposite]),[]);
  assert.deepEqual(axis([first,second,opposite,line(2,0,2,102)]),[]);
});

test('prefer two aligned borders over a competing, shorter pair of apparent mitres',()=>{
  const m=build([line(0,0,0,60),line(10,60,10,0),line(19,10,19,51.25)]);
  near(m.query(p(5,35),1,{types:['axis']})[0].point,p(5,35));
});

test('next stops at the first junction, offers all forward branches and never backtracks',()=>{
  const m=build([line(10,0,10,110),line(0,30,30,30),line(10,80,40,80)]);
  const hit=m.query(p(10,20),0)[0];
  assert.deepEqual(m.next(hit,null).map(h=>h.point),[p(10,30),p(10,0)]);
  const [junction]=m.next(hit,p(10,15));
  assert.equal(junction.kind,'cross');
  const options=m.next(junction,hit.point);
  assert.deepEqual(options.map(h=>h.point),[p(10,80),p(0,30),p(30,30)]);
  assert.deepEqual(m.next(options[1],junction.point),[]);
  assert.deepEqual(m.next(null,null),[]);
});

test('sparse index agrees with brute-force projections on a tall page',()=>{
  let seed=5;
  const random=()=>((seed=seed*16807%2147483647)/2147483647);
  const point=()=>p(1000*random(),2350*random());
  const lines=Array.from({length:300},()=>({a:point(),b:point()}));
  const m=buildMagnet(lines,{width:1000,height:2350});
  for(let i=0;i<500;i++){
    const q=point(),r=25*random();
    let best=Infinity;
    for(const {a,b} of lines){
      const x=b.x-a.x,y=b.y-a.y;
      const t=Math.max(0,Math.min(1,((q.x-a.x)*x+(q.y-a.y)*y)/(x*x+y*y)));
      best=Math.min(best,Math.hypot(q.x-a.x-t*x,q.y-a.y-t*y));
    }
    const hits=m.query(q,r,{types:['line']});
    if(best>r)assert.deepEqual(hits,[]);
    else assert.ok(Math.abs(hits[0].distance-best)<1e-7);
  }
});
