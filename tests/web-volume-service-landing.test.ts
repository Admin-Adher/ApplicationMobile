import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fixtureFinishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixture-finishes';
import {serviceLanding} from '../vercel-app/app/web/plan-reserve-workspace/volume-service-landing';

function layout(rotated=false){
  const width=1200,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(u:number,v:number)=>600.5+(rotated?-v:u),y=(u:number,v:number)=>400.5+(rotated?u:v);
  const p=(u:number,v:number)=>({x:x(u,v)/12,y:y(u,v)/8});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(l,b),p(r,b),p(r,t)];
  const line=(u:number,v:number,r:number,b:number)=>({a:p(u,v),b:p(r,b)});
  const dot=(u:number,v:number,c=0xff000000)=>pixels[Math.floor(y(u,v))*width+Math.floor(x(u,v))]=c;
  const stroke=(u:number,v:number,r:number,b:number)=>{for(let i=0;i<=150;i++)dot(u+(r-u)*i/150,v+(b-v)*i/150);};
  const arc=(u:number,v:number,r:number,t:number)=>{for(let i=0;i<200;i++)dot(u+r*Math.cos(t+i/125),v+r*Math.sin(t+i/125));};
  stroke(-7,-28,-7,-7);stroke(50,153,72,153);stroke(-22,81,2,81);
  arc(-7,-7,21.5,Math.PI);arc(50.5,153,21.3,-Math.PI/2);arc(1.6,81.3,24,Math.PI/2);
  stroke(-57,8,-45,8);stroke(-46,11,-46,68);stroke(-44,22,-6,22);
  stroke(-12,25,-12,55);stroke(-23,54,-11,54);stroke(-22,53,-22,71);
  stroke(-41,35,-13,35);stroke(-34,34,-20,34);stroke(-47,117,-47,157);
  stroke(-22,117,-22,157);stroke(-21,115,49,115);stroke(43,50,43,71);stroke(41,71,52,71);
  stroke(-62,17,-62,68);stroke(-63,117,-63,157);
  for(let i=0;i<8;i++)for(let j=0;j<7;j++){dot(-20+i,118+j);dot(32+i,117+j);}
  const walls=[[-63,-4,-6,-4],[44,50,44,70],[-62,73,-40,73],[-24,73,2,73],[-62,113,-44,113],[-24,113,2,113],
    [-43,9,-43,73],[-4,-10,-4,-6],[-21,113,-21,159],[-47,23,-6,23],[2,73,2,113],[-59,-10,-59,20],
    [-58,93,-58,119],[-58,142,-58,166],[-47,113,-47,159],[47,153,47,157]];
  const base:VolumeLevel={id:'synthetic',label:'',rooms:[],pins:[],width,height,
    structuralWalls:walls.map(([a,b,c,d])=>line(a,b,c,d)),
    liftCars:[[p(0,0),p(44.2,0),p(44.2,44.2),p(0,44.2)]],
    fittings:[{kind:'wcBowl',room:'',ring:rect(-14,39,-26,47)},{kind:'washer',room:'',ring:rect(-41,140,-27,154)}],
    doors:[line(-40,73,-24,73),line(-44,113,-24,113)],
    footprints:[[p(-98,-19),p(52,-19),p(52,34),p(52,50),p(45,50),p(45,72),p(46,72),p(46,115),p(-12,115),p(-12,129),
      p(-19,129),p(-19,156),p(52,156),p(52,159),p(52,210),p(-98,210)],
      [p(-40,24),p(-40,35),p(-14,35),p(-14,24),p(-23,24),p(-23,27),p(-31,27),p(-31,24)],
      [p(-13,48),p(-13,55),p(-15,55),p(-15,70),p(2,70),p(2,48)]]};
  return {sheet:{width,height,pixels},base,line,dot,p};
}
describe('Offset washroom and service landing',()=>{
  for(const rotated of [false,true])it('retains the lift, joins the pier and restores the sink, rotated '+rotated,()=>{
    const {base,sheet,p}=layout(rotated),out=serviceLanding(sheet,base);
    expect(out.liftCars).toBe(base.liftCars);
    expect(out.footprints).toHaveLength(1);
    expect(out.fittings!.map(t=>t.kind)).toEqual(['wcBowl','washer','vanitySingle']);
    expect(out.doors).toHaveLength(5);
    expect(out.doors![4].a.x).toBeCloseTo(p(50.6,131.8).x,8);
    expect(out.doors![4].a.y).toBeCloseTo(p(50.6,131.8).y,8);
    expect(out.walkways).toHaveLength(2);
    expect(out.consoles).toHaveLength(2);
    expect(base.doors).toHaveLength(2);
    expect(serviceLanding(sheet,out)).toBe(out);
  });
  for(const rotated of [false,true])it('continues the finish through access spans without covering shafts, rotated '+rotated,()=>{
    const {base,sheet,p}=layout(rotated),out=serviceLanding(sheet,base);
    const tiles=fixtureFinishes(out).filter(f=>f.finish==='kitchen');
    const covered=(x:number,y:number)=>tiles.some(({points})=>{
      const a=p(x,y),xs=points.map(t=>t.x),ys=points.map(t=>t.y);
      return a.x>Math.min(...xs)&&a.x<Math.max(...xs)&&a.y>Math.min(...ys)&&a.y<Math.max(...ys);
    });
    for(const [x,y] of [[-50,2],[-16,18],[-13,-7],[-59,94],[-26,93],[1,84],[18,120],[-18,133],[51,136]])
      expect(covered(x,y)).toBe(true);
    for(const [x,y] of [[10,10],[45,123],[-9,31],[-12,62],[46,66],[-35,151],[-27,43],[33,112]])
      expect(covered(x,y)).toBe(false);
    expect(base.utilityInsets).toBe(undefined);
  });
  for(const feature of ['swing','floor','basin','another door','well','pier'])it('declines ambiguous evidence for '+feature,()=>{
    const {base,sheet,line,dot}=layout();
    if(feature==='swing')for(let i=54;i<75;i++)for(let j=130;j<152;j++)dot(i,j,0xffffffff);
    if(feature==='floor')base.footprints!.shift();
    if(feature==='basin')for(let i=-42;i< -12;i++)for(let j=32;j<37;j++)dot(i,j,0xffffffff);
    if(feature==='another door')base.doors!.push(line(22,120,40,120));
    if(feature==='well')base.liftCars=[];
    if(feature==='pier')for(let i=30;i<42;i++)for(let j=117;j<128;j++)dot(i,j,0xffffffff);
    expect(serviceLanding(sheet,base)).toBe(base);
  });
});
