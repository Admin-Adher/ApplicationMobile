import { inside, type SheetPixels } from './plan-extract-raster';
import { repeatedCell } from './plan-grid';
import { nonRoomSymbol } from './plan-symbols';
import type { Candidate } from './plan-proposals';
import type { Point } from './plan-intelligence';

// q is the existing contour model's quality estimate, before admission.
// No site ID, stored example or adjacent sheet is needed.
type Ranked = Candidate & {q:number};
type Match = {poly:Point[],score:number,q:number,alpha:number,beta:number,wall:number,minWall:number};

function describe(item:Ranked,w:number,h:number){
 const poly=item.poly.map(p=>({x:p.x*w/100,y:p.y*h/100}));
 let along=0,across=0;
 for(let i=0;i<poly.length;i++){
   const a=poly[i],b=poly[(i+1)%poly.length],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy),theta=4*Math.atan2(dy,dx);
   along+=len*Math.cos(theta);across+=len*Math.sin(theta);
 }
 const angle=Math.atan2(across,along)/4,u=Math.cos(angle),v=Math.sin(angle);
 const xx=poly.map(p=>p.x*u+p.y*v),yy=poly.map(p=>p.y*u-p.x*v);
 const l=Math.min(...xx),r=Math.max(...xx),t=Math.min(...yy),b=Math.max(...yy);
 const width=r-l,height=b-t;
 const x=((r+l)*u-(b+t)*v)/2,y=((r+l)*v+(b+t)*u)/2;
 return {item,poly,u,v,x,y,width,height};
}
type Patch=ReturnType<typeof describe>;
type Motion=(p:Point)=>Point;
function mapPatch(a:Patch,b:Patch,sx:number,sy:number):Motion{
 return (p:Point)=>{
  const x=p.x-a.x,y=p.y-a.y,dx=(a.u*x+a.v*y)*sx,dy=(-a.v*x+a.u*y)*sy;
  return {x:b.x+dx*b.u-dy*b.v,y:b.y+dx*b.v+dy*b.u};
 };
}
// Repeated modules often contain the same opening even when the ink
// threshold closed only one of them. Require visual agreement both around
// the anchor and at the predicted position of its immediate neighbour.
// The result is a review candidate only, never a printed or confirmed room.
export function repeatedShapes(sheet:SheetPixels,pool:Ranked[],lines:[number,number,string][]=[]):Match[] {
 const {width:w,height:h,pixels}=sheet,size=Math.max(w,h);
 if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<32||w*h>4_000_000||
    size>8192||pixels.length!==w*h||pool.length<3||pool.length>200)return [];
 const candidates=pool.filter(p=>p.q>.15 && p.q<=1 && p.poly.length>=3 && p.poly.length<=32 &&
    !repeatedCell(p.poly,pool) && !nonRoomSymbol(sheet,p.poly,lines)).map(p=>describe(p,w,h));
 const anchors=candidates.filter(p=>p.item.score>.7 && p.item.area>w*h*.00055);
 const matches:Match[]=[];
 if(anchors.length<2||!candidates.some(c=>c.item.q>=.6))return matches;
 // A summed-area table makes all local ink queries constant time.
 const stride=w+1,ink=new Uint32Array((h+1)*stride);
 for(let y=0;y<h;y++){
   let total=0;
   for(let x=0;x<w;x++){
     const px=pixels[y*w+x],i=y*stride+x+1;
     if(px>>>24)total+=255-(((px&255)+((px>>>8)&255)+((px>>>16)&255))/3|0);
     ink[i+stride]=ink[i]+total;
   }
 }
 function tone(p:Point,r:number){
   const x0=Math.max(0,Math.floor(p.x-r)),x1=Math.min(w,Math.ceil(p.x+r)),y0=Math.max(0,Math.floor(p.y-r)),y1=Math.min(h,Math.ceil(p.y+r));
   if(x0>=x1||y0>=y1)return 0;
   return (ink[y1*stride+x1]+ink[y0*stride+x0]-ink[y0*stride+x1]-ink[y1*stride+x0])/(255*(x1-x0)*(y1-y0));
 }
 // Normalized cross-correlation of a 13 × 13 stencil. Cache each
 // source stencil once and sample its rotated or mirrored counterpart.
 const samples=new Map<Patch,Array<Point & {t:number}>>();
 function similarity(a:Patch,map:Motion){
  let xx=0,yy=0,xy=0,dx=0,dy=0;
  const r=Math.max(a.width,a.height)/15;
  let stencil=samples.get(a);
  if(!stencil){
   stencil=[];
   for(let i=-6;i<=6;i++)for(let j=-6;j<=6;j++){
    const x=(a.width*.55+r*2)*i/6,y=(a.height*.55+r*2)*j/6;
    const p={x:a.x+x*a.u-y*a.v,y:a.y+y*a.u+x*a.v};
    stencil.push({...p,t:tone(p,r*.55)});
   }
   samples.set(a,stencil);
  }
  for(const p of stencil){
    const t=p.t,s=tone(map(p),r*.55);
    xx+=t*t;yy+=s*s;xy+=t*s;dx+=t;dy+=s;
  }
  return (xy-dx*dy/169)/Math.sqrt((xx-dx*dx/169)*(yy-dy*dy/169)+1e-8);
 }
 function edgeScore(poly:Point[]){
   const counts=[0,0,0,0],walls=[0,0,0,0];
   let all=0,ok=0;
   for(let i=0;i<poly.length;i++){
     const p=poly[i],q=poly[(i+1)%poly.length],dx=q.x-p.x,dy=q.y-p.y;
     const side=Math.round(Math.atan2(dy,dx)*2/Math.PI+4)%4,n=Math.max(1,Math.round(Math.hypot(dx,dy)/3));
     for(let j=0;j<n;j++){
      const s=tone({x:p.x+dx*(j+.5)/n,y:p.y+dy*(j+.5)/n},Math.max(size*.00125,1.5));
      counts[side]++;all++;
      if(s>.10){walls[side]++;ok++;}
     }
   }
   return {wall:ok/all,minWall:Math.min(...walls.map((n,i)=>n/(counts[i]||1)))};
 }
 let budget=12000;
 outer:for(const a of anchors){
   const near=candidates.filter(c=>c!==a&&c.item.q>=.6&&Math.hypot(c.x-a.x,c.y-a.y)<Math.sqrt(a.item.area)*2.2&&
    Math.hypot(c.x-a.x,c.y-a.y)>Math.min(c.width+c.height,a.width+a.height)*.23&&c.item.score>=.56&&c.item.area<a.item.area*3);
   if(!near.length)continue;
   for(const b of anchors){
    if(a===b||a.item.q*b.item.q<.075||Math.abs(b.width/a.width-1)>.075||Math.abs(b.height/a.height-1)>.075||Math.hypot(a.x-b.x,a.y-b.y)<a.width*.5)continue;
    for(const sx of [1,-1])for(const sy of [1,-1]){
     if(--budget<0)break outer;
     const map=mapPatch(a,b,sx,sy);
     const alpha=similarity(a,map);
     if(!(alpha>=.7))continue;
     for(const c of near){
       const center=map(c);
       if(center.x<c.width*.5||center.x>w-c.width*.5||center.y<c.height*.5||center.y>h-c.height*.5||Math.hypot(center.x-c.x,center.y-c.y)<c.width*.5)continue;
       if(--budget<0)break outer;
       const beta=similarity(c,map);
       if(!(beta>=.65))continue;
       const poly=c.poly.map(map);
       if(poly.some(p=>p.x<=w*.02||p.x>=w*.98||p.y<=h*.02||p.y>=h*.98))continue;
       const {wall,minWall}=edgeScore(poly);
       if(wall<.75 || minWall<.36)continue;
       const score=.20*alpha+.30*beta+.30*wall+.20*c.item.q;
       if(!(score>=.8))continue;
       const zone=poly.map(p=>({x:Math.round(p.x*100000/w)/1000,y:Math.round(p.y*100000/h)/1000}));
       if(sx!==sy)zone.reverse();
       matches.push({poly:zone,q:c.item.q,alpha,beta,wall,minWall,score});
     }
    }
   }
 }
 const selected:typeof matches=[];
 for(const c of matches.sort((a,b)=>b.score-a.score)){
   const xs=c.poly.map(p=>p.x),ys=c.poly.map(p=>p.y),x=(Math.min(...xs)+Math.max(...xs))*.5,y=(Math.min(...ys)+Math.max(...ys))*.5;
   if(!selected.some(t=>inside({x,y},t.poly)) && !repeatedCell(c.poly,pool) &&
      !nonRoomSymbol(sheet,c.poly,lines))selected.push(c);
   if(selected.length>=96)break;
 }
 // Prefer a nearly coincident native contour at the destination. It
 // follows local changes in the walls that a rigid copy cannot express.
 return selected.map(m=>{
    const xs=m.poly.map(p=>p.x),ys=m.poly.map(p=>p.y);
    const x=Math.min(...xs),y=Math.min(...ys),u=Math.max(...xs),v=Math.max(...ys);
    const area=Math.abs(m.poly.reduce((sum,p,i)=>{
      const q=m.poly[(i+1)%m.poly.length];
      return sum+p.x*q.y-q.x*p.y;
    },0))*w*h/20000;
    let best=.80,chosen=m.poly;
    for(const {item,poly} of candidates){
      if(item.q<.4||item.score<.75||Math.min(area,item.area)<.8*Math.max(area,item.area))continue;
      const dx=Math.min(item.u,u)-Math.max(item.x,x),dy=Math.min(item.v,v)-Math.max(item.y,y);
      if(dx<=0||dy<=0)continue;
      const agreement=dx*dy/((u-x)*(v-y)+(item.u-item.x)*(item.v-item.y)-dx*dy);
      if(agreement>best){
        const native=edgeScore(poly);
        if(native.wall>m.wall&&native.minWall>=.36){best=agreement;chosen=item.poly;}
      }
    }
    return {...m,poly:chosen};
 });
}

