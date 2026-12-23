import {test} from 'vitest';
import assert from 'node:assert/strict';
import {createAimPortion} from '../lib/plan-progress/editor/aim-portion.js';
import {portionChange,lineProgress} from '../lib/plan-progress/editor/mep-calculations.js';
import {distance} from '../lib/plan-progress/editor/geometry.js';
const p=(x,y)=>({x,y});
const approx=(a,b)=>assert.ok(Math.abs(a-b)<1e-8, a+' != '+b);
const xy=(a,b)=>{approx(a.x,b.x);approx(a.y,b.y)};
const points=[p(20,40),p(120,40),p(120,90),p(30,90),p(30,140)];
function fixture(path=points,scale=.1){
 let hits=[],previous=null;
 const api=createAimPortion({
 points:path,scale,
 getHits:()=>hits,setHits:q=>{hits=q;return true},
 hint:()=>'',canFinish:()=>hits.length===2,finish:()=>previous=hits.map(hit=>hit.fraction),cancel:()=>{}
 });
 return api;
}
test('projection follows an elbow, no snap pocket close to endpoints',()=>{
 const api=fixture();
 xy(api.start(),points[0]);xy(api.project(p(20.1,50)),p(20.1,40));
 const a=api.project(p(80,38));
 assert.deepEqual(api.preview(a),{segment:null,total:29,shape:[a]});
 assert.ok(api.place(a));assert.deepEqual(api.points(),[a]);
 const before=api.project(p(118,39)),at=api.project(p(121,39)),after=api.project(p(121,42));
 for(const [target,meters] of [[before,3.8],[at,4],[after,4.2]])approx(api.preview(target).segment,meters);
 const b=api.project(p(102,88)),q=api.preview(b);
 approx(q.segment,10.8);approx(q.total,29);assert.equal(q.shape.length,4);
 [a,points[1],points[2],b].forEach((v,i)=>xy(v,q.shape[i]));
 assert.ok(api.place(b)); assert.deepEqual(api.preview(api.start()),q);assert.equal(api.place(api.start()),false);
 assert.ok(api.canFinish());const [x,y]=api.finish();
 const updated=portionChange({kind:'line',status:'todo'},[x,y],false);approx(updated.progressPercent,10.8/29*100);
 assert.deepEqual(lineProgress(updated),{ranges:[[x,y]],estimated:false});
});
test('exact and 1cm steps from both ends of a short section, respecting bends',()=>{
 const api=fixture();assert.equal(api.exact(points[0],1),null);
 api.place(api.start());
 const a=api.exact(points[1],.01);xy(a,p(20.1,40));approx(api.preview(a).segment,.01);
 const b=api.exact(points[1],10.01);xy(b,p(120,40.1));approx(api.preview(b).segment,10.01);
 const c=api.step(b,-.02);xy(c,p(119.9,40));approx(api.preview(c).segment,9.99);
 assert.equal(api.step(api.start(),-.01),null);
 assert.equal(api.exact(points[1],29.01),null);
 assert.equal(api.exact(points[1],0),null);
 assert.equal(api.exact(points[1],Infinity),null);
 const end=api.exact(points[1],29);xy(end,points.at(-1));assert.equal(api.step(end,.01),null);
 api.place(api.step(end,-.01));approx(api.preview(a).segment,28.99);
 assert.deepEqual(api.finish(),[0,28.99/29]);
 assert.ok(api.place(end,1));assert.deepEqual(api.finish(),[0,1]);
 assert.ok(api.undo());assert.deepEqual(api.points(),[points[0]]);
});
test('walking backward, replacing either vertex, preserving path order',()=>{
 const api=fixture();api.place(points.at(-1));const target=api.exact(points[0],16);
 xy(target,p(120,70));const q=api.preview(target);approx(q.segment,16);
 [points.at(-1),points[3],points[2],target].forEach((v,i)=>xy(v,q.shape[i]));
 api.place(target);const first=api.exact(points[3],2,0);
 xy(first,points[2]);approx(api.preview(first,0).segment,2);
 api.place(first,0);approx(api.preview(points[0]).segment,2);
 const second=api.exact(points[0],8,1);xy(second,p(90,40));
 api.place(second,1);approx(api.preview(points[0]).segment,8);
});
test('unscaled or empty path',()=>{
 const api=fixture(points,0);api.place(points[0]);assert.equal(api.exact(points[1],1),null);
 assert.equal(api.step(points[1],1),null);const q=api.preview(points[1]);assert.equal(q.segment,null);assert.equal(q.total,null);assert.deepEqual(q.shape,points.slice(0,2));
 const zero=fixture([p(10,20),p(10,20)]);assert.equal(zero.start(),null);assert.equal(zero.place(p(10,20)),false);
});
test('exact station at self-crossing and closed route does not jump to first branch',()=>{
 const route=[p(10,10),p(210,10),p(210,110),p(110,110),p(110,0),p(10,0),p(10,10)];
 const api=fixture(route,1);api.place(api.start());
 const cross=api.exact(route[1],500);xy(cross,p(110,10));api.place(api.project(cross));
 approx(api.preview(cross).segment,500);api.undo();
 const end=api.exact(route[1],620);xy(end,route[0]);api.place(end);
 assert.deepEqual(api.finish(),[0,1]);approx(api.preview(end).segment,620);
});
test('100 curved routes, 10,000 exact stations: travelled length, reversal, and step',()=>{
 let seed=5;const uniform=()=>((seed=seed*16807%2147483647)/2147483647);
 for(let i=0;i<100;i++){
 const path=Array.from({length:10},()=>p(1000*uniform(),700*uniform()));
 const api=fixture(path),a=api.start();
 api.place(a);
 for(let j=0;j<100;j++){
 const m=api.preview(a).total*(.05+.9*uniform());
 const b=api.exact(a,m);const q=api.preview(b);
 approx(q.segment,m);
 approx(q.shape.slice(1).reduce((s,p,i)=>s+distance(p,q.shape[i]),0)*.1,m);
 const c=api.step(b,.01);approx(api.preview(c).segment,m+.01);xy(api.step(c,-.01),b);
 }
 }
});
