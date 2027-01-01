import {describe,it,expect} from 'vitest';
import {recessCasework} from '../vercel-app/app/web/plan-reserve-workspace/volume-recess-casework';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
function fixture(second=true,drawDoor=false){
 const width=2000,height=1333,pixels=new Uint32Array(width*height).fill(0xffffffff);
 const p=(u:number,v:number)=>({x:(1000-u)*100/width,y:(450+v)*100/height});
 const box=(u:number,v:number,x:number,y:number)=>[p(u,v),p(u,y),p(x,y),p(x,v)];
 const paint=(x:number,y:number,w:number,h:number,t=10)=>{
   for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)pixels[(450+v)*width+1000-u]=0xff000000+t*0x10101;
 };
 const pan=(x:number,y:number,w:number,h:number)=>{
   paint(x,y,w,2);paint(x,y+h-2,w,2);paint(x,y,2,h);paint(x+w-2,y,2,h);
 };
 paint(-1,0,12,11,120);pan(-1,0,12,11);
 paint(11,10,2,22);paint(-1,31,14,2);
 pan(-1,33,18,18);if(second)pan(-1,50,18,19);
 paint(0,76,11,11,120);pan(0,76,11,11);paint(-5,87,22,2);
 if(drawDoor){paint(-5,109,22,1);for(let z=0;z<=100;z++){const angle=z*Math.PI/200;paint(Math.round(-5+20*Math.sin(angle)),Math.round(109-20*Math.cos(angle)),1,1);}}
 const level:VolumeLevel={id:'a',label:'A',width,height,pins:[],rooms:[],
 footprints:[box(-20,-100,130,150)],structuralWalls:[{a:p(-5,-100),b:p(-5,88)},...(drawDoor?[{a:p(-5,110),b:p(-5,150)}]:[])],
 consoles:[box(10,0,0,-60)],beds:[box(70,-40,40,0)],passages:drawDoor?[]:[{a:p(-5,90),b:p(-5,110)}]};
 return {sheet:{pixels,width,height},level};
}
describe('Casework and technical recess next to a verified console',()=>{
 it('distinguishes two enclosed modules from the adjacent shaded piers and does not obstruct the door',()=>{
   const {sheet,level}=fixture(),before=JSON.stringify(level),next=recessCasework(sheet,level);
   expect(next.wardrobes?.length).toBe(2);
   expect(next.passages).toEqual(level.passages);
   expect(JSON.stringify(level)).toBe(before);
 });
 it('recovers the missing passage only from a printed swing and lower jamb',()=>{
   const {sheet,level}=fixture(true,true),next=recessCasework(sheet,level);
   expect(next.wardrobes?.length).toBe(2);
   expect(next.passages?.length).toBe(1);
 });
 it('requires both independently printed modules',()=>{
   const {sheet,level}=fixture(false);
   expect(recessCasework(sheet,level)).toBe(level);
 });
});

function supported(mirror=false){
 const {level,sheet}=fixture();
 const mark=(a:number,b:number,c:number,d:number)=>{
   for(let v=b;v<=d;v++)for(let u=a;u<=c;u++)sheet.pixels[(450+v)*sheet.width+1000-u]=0xff090909;
 };
 mark(-6,-75,0,-1);mark(-6,0,-3,89);mark(-6,0,10,1);mark(-6,31,16,32);
 mark(-6,33,-1,76);mark(-6,75,16,76);mark(15,68,16,87);mark(-6,86,16,88);
 mark(-6,110,-3,130);
 const p=(u:number,v:number)=>({x:(1000-u)/20,y:(450+v)*100/sheet.height});
 level.structuralWalls=[{a:p(-5,-70),b:p(-5,76)},{a:p(-5,114),b:p(-5,150)}];
 if(mirror){
   const flip=(pt:{x:number;y:number})=>{pt.x=100-pt.x;};
   for(const ring of [level.footprints!,level.consoles!,level.beds!])ring.flat().forEach(flip);
   for(const s of [...level.structuralWalls,...level.passages!]){flip(s.a);flip(s.b);}
   for(let y=0;y<sheet.height;y++)sheet.pixels.subarray(y*sheet.width+1,(y+1)*sheet.width).reverse();
 }
 return {level,sheet};
}
describe('Joined casework and recess',()=>{
 for(const mirrored of [false,true])it('fits three backs, a closed pocket and both jambs, reflected '+mirrored,()=>{
   const {level,sheet}=supported(mirrored),source=JSON.stringify(level);
   const fit=recessCasework(sheet,level),walls=fit.structuralWalls!;
   expect(fit.posts?.length).toBe(2);
   expect(fit.wardrobes?.length).toBe(2);
   expect(fit.passages).toEqual(level.passages);
   const [a,b]=fit.wardrobes!,c=fit.consoles![0];
   expect(a[1]).toEqual(b[0]);expect(a[2]).toEqual(b[3]);
   for(const p of [c[0],c[1],a[2],a[3],b[2],b[3]]){
     expect(walls.some(w=>w.widthPct&&Math.abs(Math.abs(w.a.x-p.x)-w.widthPct/2)<1e-6&&
       Math.abs(w.a.x-w.b.x)<1e-7&&Math.min(w.a.y,w.b.y)<=p.y+1e-6&&Math.max(w.a.y,w.b.y)>=p.y-1e-6)).toBe(true);
   }
   const door=fit.passages![0];
   for(const p of [door.a,door.b])expect(walls.some(w=>w.a===p||w.b===p)).toBe(true);
   expect(walls.some(w=>Math.max(w.a.y,w.b.y)>door.a.y&&Math.min(w.a.y,w.b.y)<door.b.y)).toBe(false);
   const [pier]=fit.posts!;
   const front=walls.find(w=>w.widthPct&&Math.abs(w.a.x-w.b.x)<1e-6&&
      Math.abs(w.a.x-pier.b.x)<.09&&w.a.y<pier.a.y&&w.b.y>pier.a.y);
   expect(front).toBeDefined();
   for(const p of [front!.a,front!.b])expect(walls.some(w=>Math.abs(w.a.y-p.y)<1e-6&&Math.abs(w.b.y-p.y)<1e-6&&
     Math.min(w.a.x,w.b.x)<=p.x&&Math.max(w.a.x,w.b.x)>=p.x)).toBe(true);
   expect(JSON.stringify(level)).toBe(source);
   expect(recessCasework(sheet,fit)).toBe(fit);
 });
 it('does not connect a return across an independent opening',()=>{
   const {level,sheet}=supported();
   level.openings=[{a:{x:50.25,y:35},b:{x:50.25,y:35.5}}];
   const fit=recessCasework(sheet,level);
   expect(fit.structuralWalls).toEqual(level.structuralWalls);
   expect(fit.openings).toEqual(level.openings);
 });
});
