import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom,type VolumeLevel } from './volume-geometry';

const good=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const sub=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const len=(a:Point)=>Math.hypot(a.x,a.y);
const unit=(a:Point)=>({x:a.x/len(a),y:a.y/len(a)});
const mid=(q:Point[])=>({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});

// Separate hand wash stations have a wide empty well and a tap on the
// wall side. A WC across the aisle, the backing and the local drawing
// axes must all agree. Don't infer a vanity or turn a hatch into a basin.
export function handBasins(sheet:SheetPixels,level:VolumeLevel){
  const basins=[...level.basins??[]],basinFaces:(Point[]|undefined)[]=basins.map(()=>undefined);
  const out={basins,basinFaces};
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],wc=level.toilets??[],rings=level.footprints??[];
  const fixed=[level.doors,level.passages,level.halls,level.openings,level.slidingAccess,
    level.sideAccess,level.suiteAccess,level.thresholds,level.sliders,level.posts].flatMap(a=>a??[]);
  if(!basins.length||!wc.length||!rings.length||!(scale>=.75&&scale<=1.2&&w>0&&h>0&&pixels.length===w*h)||
    basins.length>96||wc.length>96||walls.length>512||fixed.length>512||rings.length>128||
    rings.reduce((n,r)=>n+r.length,0)>4096||rings.some(r=>r.length<3||!r.every(good))||
    [...basins,...wc].some(q=>q.length!==4||!q.every(good))||[...fixed,...walls].some(l=>!good(l.a)||!good(l.b)))return out;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const direction=(q:Point[])=>unit(sub(px(q[3]),px(q[0])));
  for(const [index,source] of basins.entries()){
    const origin=mid(source),o=px(origin),normal=direction(source);
    if(level.insetCounters?.some(r=>insideRoom(origin,r))||
      basins.some(q=>q!==source&&len(sub(o,px(mid(q))))<26))continue;
    const ring=rings.filter(r=>insideRoom(origin,r));
    if(ring.length!==1)continue;
    const across=wc.filter(q=>{
      const delta=sub(px(mid(q)),o),d=dot(delta,normal);
      return d>=25&&d<=35&&Math.abs(delta.y*normal.x-delta.x*normal.y)<4&&
        dot(normal,direction(q))<-.996&&insideRoom(mid(q),ring[0]);
    });
    if(across.length!==1)continue;
    // A long independent edge gives a less noisy bearing than the
    // twelve-pixel ceramic symbol. Preserve the tap end of the quad.
    let axis:Point|undefined,best=0;
    for(const [i,p] of ring[0].entries()){
      const edge=sub(px(ring[0][(i+1)%ring[0].length]),px(p)),n=len(edge);
      if(n<50||n<=best)continue;
      for(const v of [unit(edge),unit({x:-edge.y,y:edge.x})]){
        const u=dot(normal,v)>0?v:{x:-v.x,y:-v.y};
        if(dot(normal,u)>.998&&dot(direction(across[0]),u)<-.9995){best=n;axis=u;}
      }
    }
    if(!axis)continue;
    const u=axis,v={x:-u.y,y:u.x};
    const x=(p:Point)=>dot(sub(px(p),o),u),y=(p:Point)=>dot(sub(px(p),o),v);
    const at=(s:number,t:number)=>({x:(o.x+s*u.x+t*v.x)*100*scale/w,y:(o.y+s*u.y+t*v.y)*100*scale/h});
    const dark=(s:number,t:number)=>{
      const p=at(s,t),i=Math.floor(p.x*w/100),j=Math.floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return false;
      const z=pixels[j*w+i];
      return (z&255)+(z>>>8&255)+(z>>>16&255)<465;
    };
    const sides=walls.filter(({a,b})=>Math.min(y(a),y(b))< -10&&Math.max(y(a),y(b))>10&&
      [a,b].every(p=>x(p)<-6&&x(p)>-13)&&Math.abs(x(a)-x(b))<.055*Math.abs(y(a)-y(b)));
    if(sides.length!==1)continue;
    const {a,b}=sides[0];
    const back=(t:number)=>x(a)+(x(b)-x(a))*(t-y(a))/(y(b)-y(a));
    const ends=walls.flatMap(({a,b})=>Math.abs(y(a)-y(b))<1.9&&Math.min(x(a),x(b))<-4&&
      Math.max(x(a),x(b))>-.5&&Math.abs(x(b)-x(a))>5?[y(a)+(y(b)-y(a))*(-4-x(a))/(x(b)-x(a))]:[]);
    const lo=Math.max(...ends.filter(t=>t< -10)),hi=Math.min(...ends.filter(t=>t>10));
    if(lo< -24||hi>24||lo<Math.min(y(a),y(b))-2||hi>Math.max(y(a),y(b))+2)continue;
    if(fixed.some(({a,b})=>Math.min(x(a),x(b))<-3&&Math.max(x(a),x(b))>-10&&
      Math.min(y(a),y(b))<hi-1&&Math.max(y(a),y(b))>lo+1))continue;
    const count=(r:number,test:(i:number)=>boolean)=>{
      let n=0;
      for(let i=-r;i<=r;i++)if(test(i))n++;
      return n;
    };
    // Two clear pockets beside the tap and a full set of independently
    // supported rim edges. The outer and inner lines merge at this scale.
    if([-1,1].some(k=>count(1,j=>!dark(j,k*2.5))<2)||count(1,j=>dark(-1,j*.5))<2)continue;
    const rim=(start:number,end:number,test:(d:number)=>boolean)=>{
      const positions:number[]=[];
      for(let d=start;d<=end;d+=.25)if(test(d))positions.push(d);
      return (positions[0]+positions[positions.length-1])/2;
    };
    const edge=(sign:number)=>rim(3.75,7,d=>count(2,j=>dark(j,sign*d))>=4);
    const left=edge(-1),right=edge(1);
    const front=rim(2,5.25,d=>count(3,j=>dark(d,j))>=6);
    if(!(left+right>8.5&&left+right<11.75&&Math.abs(left-right)<2&&front>=2.6&&front<=4.6))continue;
    const width=len(sub(px(source[1]),px(source[0]))),height=len(sub(px(source[3]),px(source[0])));
    if(Math.abs(width-12)>.6||Math.abs(height-8)>.6)continue;
    // The detected well includes the outer stroke on both short sides.
    // Centre it between the observed rim bands and retain the outside lip.
    const t=(right-left)/2,depth=height+.4,half=(width-1)/2;
    const rear=front+.4-depth;
    if(count(5,j=>dark(rear,t+j))<9||count(3,j=>!dark(front+2,j))<5||
      [-1,1].some(k=>count(2,j=>dark(rear,k*(10+j))||dark(rear-.75,k*(10+j)))<4))continue;
    const q=[at(rear,t-half),at(rear,t+half),at(rear+depth,t+half),at(rear+depth,t-half)];
    // The inside face runs to the transverse returns. The other two
    // points are on the existing wall axis, not another wall.
    const facing=[at(rear,lo),at(rear,hi),at(back(hi),hi),at(back(lo),lo)];
    if(!q.every(p=>good(p)&&insideRoom(p,ring[0]))||!facing.every(good)||
      len(sub(px(mid(q)),o))>1.3||[lo,hi].some(t=>rear-back(t)<2||rear-back(t)>7))continue;
    basins[index]=q;
    basinFaces[index]=facing;
  }
  return out;
}
