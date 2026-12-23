import {test} from 'vitest';
import assert from 'node:assert/strict';
import {snapAim,exactAim,aimPreview} from '../lib/plan-progress/editor/aim-geometry.js';
const p=(x,y)=>({x,y}),bounds={width:1000,height:700};
const approx=(a,b)=>assert.ok(Math.abs(a-b)<1e-8, a+' != '+b);
const snap=(points,point,alignment='auto',tol=3)=>snapAim(points,point,alignment,tol,bounds);
const a=p(200,100),b=p(240,130);
test('first point, free and auto snap',()=>{
 assert.deepEqual(snap([],a),{point:a,guide:''});
 assert.deepEqual(snap([a],p(245,102),'off'),{point:p(245,102),guide:''});
 assert.deepEqual(snap([a],p(245,102)),{point:p(245,100),guide:'Horizontal'});
 assert.deepEqual(snap([a],p(202,180)),{point:p(200,180),guide:'Vertical'});
 assert.deepEqual(snap([a],p(248,104)),{point:p(248,104),guide:''});
 assert.deepEqual(snap([a,b],p(210,172)).guide,'90°');
 const q=snap([a,b],p(210,172)).point;
 approx((q.x-b.x)*40+(q.y-b.y)*30,0);
});
test('square from first position, inclined reference after first',()=>{
 assert.deepEqual(snap([a],p(247,141),'square'),{point:p(247,100),guide:'Horizontal'});
 assert.deepEqual(snap([a],p(198,180),'square'),{point:p(200,180),guide:'Vertical'});
 assert.deepEqual(snap([a,b],p(210,170),'square'),{point:p(210,170),guide:'90°'});
 assert.deepEqual(snap([a,b],p(280,160),'square'),{point:p(280,160),guide:'Parallèle'});
 const q=snap([a,b],p(0,700),'square').point;
 approx(q.x,0);approx(q.y,450);
});
test('exact length: 3-4-5, direction, edge, overflow, unscaled',()=>{
 assert.deepEqual(exactAim([a],b,2.5/.05,bounds),b);
 assert.deepEqual(exactAim([a],a,800,bounds),p(1000,100));
 assert.equal(exactAim([a],a,800.001,bounds),null);
 assert.deepEqual(exactAim([a],p(197,96),125,bounds),p(125,0));
 for(const d of [126,0,-1,NaN,Infinity,'10'])assert.equal(exactAim([a],p(197,96),d,bounds),null);
 assert.equal(exactAim([],a,1,bounds),null);
});
test('segment, duct, calibration and incomplete measurements',()=>{
 assert.deepEqual(aimPreview('line','segment',[a],.03),{segment:null,total:null,shape:[a]});
 const ps=[a,b,p(180,210)];
 assert.deepEqual(aimPreview('line','path',ps,.05),{segment:5,total:7.5,shape:ps});
 assert.deepEqual(aimPreview('calibrate','',[a,b],.05),{segment:2.5,total:2.5,shape:[a,b]});
 for(const scale of [null,undefined,0,-.01,NaN,Infinity])assert.deepEqual(aimPreview('calibrate','',[a,b],scale),{segment:null,total:null,shape:[a,b]});
});
test('polygon, box and oriented surfaces',()=>{
 assert.deepEqual(aimPreview('area','polygon',[a,b],.05),{segment:2.5,total:null,shape:[a,b]});
 assert.deepEqual(aimPreview('area','polygon',[a,b,p(180,210)],.05).total,6.25);
 assert.deepEqual(aimPreview('area','rectangle',[a,b],.05),{segment:2.5,total:3,shape:[a,p(240,100),b,p(200,130)]});
 const angled=[a,b,p(220,240)];
 const shape=[a,b,p(180,210),p(140,180)];
 assert.deepEqual(aimPreview('area','rotated',angled,.05),{segment:5,total:12.5,shape});
 assert.deepEqual(aimPreview('area','rotated',angled,0),{segment:null,total:null,shape});
});
test('10000 deterministic random checks of viewport edges & exact dimensions',()=>{
 let seed=5;const uniform=()=>((seed=seed*16807%2147483647)/2147483647);
 const point=()=>p(1000*uniform(),700*uniform());
 for(let i=0;i<10000;i++){
  const a=point(),b=point(),c=point(),d=point();
  const s=snap([a,b,c],d,'square').point;
  assert.ok(s.x>=0&&s.x<=1000&&s.y>=0&&s.y<=700);
  const x=b.x-a.x,y=b.y-a.y,dx=s.x-c.x,dy=s.y-c.y;
  approx(Math.min(Math.abs(dx*x+dy*y),Math.abs(dx*y-dy*x)),0);
  const e=exactAim([a],b,Math.hypot(x,y),bounds);
  approx(e.x,b.x);approx(e.y,b.y);
 }
});
