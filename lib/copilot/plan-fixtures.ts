import type { WaterSymbols } from './plan-water-symbol';
import { compose, type Operators } from './plan-extract-vector';

type Point={x:number;y:number};
type Matrix=ArrayLike<number>;
// Wall endpoints and weights use hundredths of the displayed width.
export type Wall={a:Point;b:Point;weight:number};
type View={width:number;height:number;transform:number[]};
// Fixture coordinates are percentages of each page dimension.
// The longest dimension (size) remains in hundredths of the page width.
export type Fixture=Point & {size:number;kind:'bed'|'wc'|'bath'|'basin'|'door';hinge?:Point;edge?:Point};
type Line={a:Point;b:Point;length:number};
type Arc={a:Point;b:Point;center:Point;r:number};

const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const add=(a:Point,b:Point,k=1)=>({x:a.x+k*b.x,y:a.y+k*b.y});
const difference=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const middle=(a:Point,b:Point)=>({x:(a.x+b.x)*.5,y:(a.y+b.y)*.5});
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;

// Radius vectors for a 90° arc are parallel to the opposite control handles.
function turn(a:Point,u:Point,v:Point,b:Point):Arc|undefined {
  const d=dist(a,b);
  if(!(d>.12&&d<13))return;
  const r=d*Math.SQRT1_2,k=1/.552285;
  const p=add(a,difference(b,v),k),q=add(b,difference(a,u),k);
  if(dist(p,q)>.04*r || Math.abs(dist(p,a)-r)>.03*r || Math.abs(dist(q,b)-r)>.03*r)return;
  return {a,b,center:middle(p,q),r};
}

// CAD exporters also flatten curves into a regular fan of chords. Confirm
// radius, smooth angular steps and turn direction, not just the end points.
function fan(points:Point[],arcs:Arc[],bowls:Arc[]) {
  if(points.length<5||points.length>96)return;
  // A single outline may encode short straight legs, the curved nose
  // of a fixture and smaller mounting details. Split uneven runs.
  let start=0,prior=dist(points[0],points[1]);
  for(let i=2;i<points.length;i++){
    const d=dist(points[i-1],points[i]);
    if(d>prior*2.7||prior>d*2.7) {
      if(i-start>=5)fit(points.slice(start,i),arcs,bowls);
      start=i-1;
    }
    prior=d;
  }
  if(points.length-start>=5)fit(start?points.slice(start):points,arcs,bowls);
}
function fit(points:Point[],arcs:Arc[],bowls:Arc[]) {
  if(points.length<5||points.length>65)return;
  let lo=0,hi=points.length-1;
  const step=dist(points[hi>>1],points[(hi>>1)+1]);
  if(!step)return;
  // A short final leg can share the path with one of the circular ends.
  while(hi-lo>=4 && dist(points[lo],points[lo+1])>step*2.5)lo++;
  while(hi-lo>=4 && dist(points[hi],points[hi-1])>step*2.5)hi--;
  if(hi-lo<4)return;
  const a=points[lo],b=points[hi],d=dist(a,b);
  if(!(d>.14&&d<12))return;
  const mid=middle(a,b),x=b.x-a.x,y=b.y-a.y;
  const p=points[(lo+hi)>>1];
  const sag=((p.x-mid.x)*y-(p.y-mid.y)*x)/(d*d);
  const half=Math.abs(Math.abs(sag)-.5)<.055;
  if(!half&&Math.abs(Math.abs(sag)-.2071)>.022)return;
  const k=half?0:Math.sign(sag)*.5;
  const center={x:mid.x-y*k,y:mid.y+x*k},r=dist(a,center);
  for(let i=lo+1;i<=hi;i++) {
    const t=points[i],u=points[i-1];
    if(Math.abs(dist(t,center)-r)>.026*r || Math.abs(dist(t,u)-step)>.32*step ||
       ((t.x-center.x)*(u.y-center.y)-(t.y-center.y)*(u.x-center.x))*sag>=0)return;
  }
  (half?bowls:arcs).push({a,b,center,r});
}

// Some CAD exports use two narrowly nested dashed outlines around a bed.
// Reconstruct collinear dashes in draw order and look for the inset along
// consecutive edges. Never treat a generic (solid or dashed) box as a bed.
function mattress(lines:Line[],span:number,emit:(p:Point,size:number)=>void){
  if(!(span>0))return;
  const runs:Line[]=[];
  for(let i=0;i<lines.length;i++){
    const {a,b,length:l}=lines[i];
    if(l<span*.055||l>span*.62)continue;
    let dx=(b.x-a.x)/l,dy=(b.y-a.y)/l;
    const offset=(p:Point)=>Math.abs((p.x-a.x)*dy-(p.y-a.y)*dx);
    let j=i,end=b;
    while(j+1<lines.length&&j-i<32){
      const t=lines[j+1];
      if(t.length<l*.43||t.length>l*2.15||offset(t.b)>l*.18||offset(t.a)>l*.18)break;
      const gap=(t.a.x-end.x)*dx+(t.a.y-end.y)*dy;
      if(gap<l*.16||gap>l*2.2||(t.b.x-t.a.x)*dx+(t.b.y-t.a.y)*dy<0)break;
      j++;end=t.b;const size=dist(a,end);dx=(end.x-a.x)/size;dy=(end.y-a.y)/size;
    }
    const length=dist(a,end);
    if(j-i>=2&&length>=span*.88&&length<=span*3.25)runs.push({a,b:end,length});
    if(j-i>=2)i=j;
  }
  for(let i=0;i+6<runs.length;i++){
    const p=runs[i],q=runs[i+1],s=runs[i+2];
    const v=difference(p.b,p.a),w=difference(q.b,q.a);
    const length=Math.max(p.length,q.length),short=Math.min(p.length,q.length);
    if(length<span*1.68||length>span*3.16||short<length*.53||Math.abs(s.length-p.length)>length*.17||
       Math.abs(dot(v,w))>p.length*q.length*.04)continue;
    const t=length*.125;
    const endpoint=(r:Line,a:Point)=>Math.min(dist(r.a,a),dist(r.b,a));
    const at=(r:Line,a:Point,b:Point,e:number)=>endpoint(r,a)<e&&endpoint(r,b)<e;
    const a=endpoint(p,q.a)<t?q.a:q.b,b=a===q.a?q.b:q.a;
    if(endpoint(p,a)>=t||endpoint(s,b)>=t)continue;
    const c=dist(s.a,b)>t?s.a:s.b,d=dist(p.a,a)>t?p.a:p.b;
    if(dist(add(b,difference(d,a)),c)>t)continue;
    // Require a second contour, with at least three matching edges set
    // slightly apart. Merely redrawing coincident segments is insufficient.
    const corners=[a,b,c,d],match=new Set<number>();
    for(let j=i+3;j<Math.min(i+10,runs.length);j++){
      const r=runs[j];
      for(let m=0;m<4;m++){
        const start=corners[m],end=corners[(m+1)%4];
        if(!at(r,start,end,length*.115))continue;
        const u=difference(end,start),d=dist(end,start);
        const sep=(p:Point)=>((p.x-start.x)*u.y-(p.y-start.y)*u.x)/d/length;
        if(Math.abs(sep(r.a))>.005&&Math.abs(sep(r.a))<.035&&Math.abs(sep(r.a)-sep(r.b))<.009)match.add(m);
      }
    }
    if(match.size>=3)emit(middle(a,c),length);
  }
}

// A pair of aligned vanity basins has matching side rails and a narrow
// central break for each tap. Reject isolated sinks (e.g. a kitchen).
function washPair(lines:Line[],emit:(p:Point,size:number)=>void){
  const basins:Line[]=[];
  for(let i=4;i<lines.length&&basins.length<96;i++){
    const {a,b,length:l}=lines[i];
    if(l<.24||l>2.9)continue;
    const t=lines[i-3],u=lines[i-2],p=lines[i-4],q=lines[i-1];
    if(t.length<.42*l||t.length>.51*l||Math.abs(t.length-u.length)>.066*l||
       p.length<.52*l||p.length>.84*l||Math.abs(p.length-q.length)>.02*l)continue;
    const axis=difference(b,a),from=(r:Line,e:Point)=>dist(r.a,e)<dist(r.b,e)?r:{a:r.b,b:r.a};
    const one=dist(p.a,a)<.09*l||dist(p.b,a)<.09*l;
    const x=from(one?p:q,a),y=from(one?q:p,b);
    if(dist(x.a,a)>.09*l||dist(y.a,b)>.09*l||Math.abs(dot(axis,difference(x.b,x.a)))>.02*l*l||
       dist(add(x.b,axis),y.b)>.14*l)continue;
    const first=dist(t.a,x.b)<.09*l||dist(t.b,x.b)<.09*l;
    const h=from(first?t:u,x.b),k=from(first?u:t,y.b);
    if(dist(h.a,x.b)>.09*l||dist(k.a,y.b)>.09*l||dist(h.b,k.b)>.14*l||dist(h.b,k.b)<.015*l)continue;
    const center=middle(middle(h.b,k.b),middle(a,b));
    for(const other of basins) {
      const delta=difference(center,other.a);
      if(Math.abs(l-other.length)<.03*l&&dist(center,other.a)>1.24*l&&dist(center,other.a)<2.8*l&&
         Math.abs(dot(axis,other.b))>.97*l*other.length&&Math.abs(dot(delta,difference(x.b,x.a)))<.03*l*l){
        emit(center,l);emit(other.a,other.length);
      }
    }
    basins.push({a:center,b:axis,length:l});
  }
}

// Work in hundredths of the displayed page width (isotropic across both axes).
// Retain only visible, stroked linework and decline oversized operator lists.
export function planFixtures(view:View,ops:Operators,walls?:Wall[],water?:WaterSymbols):Fixture[] {
  const {width,height}=view, {fnArray,argsArray}=ops;
  if(!(width>0&&height>0&&height/width<=100) || !Number.isFinite(width) || fnArray.length>1200000)return [];
  const pageH=height*100/width;
  let m=view.transform.map(x=>x*100/width),visible=true,opaque=true,dashed=false,thickness=1;
  const stack:{m:number[];visible:boolean;opaque:boolean;dashed:boolean;thickness:number}[]=[];
  const lines:Line[]=[], arcs:Arc[]=[], bowls:Arc[]=[];
  let budget=1_000_000;
  for(let i=0;i<fnArray.length;i++){
    const op=fnArray[i],args=argsArray[i];
    if(op===10||op===74||op===76) {
      if(stack.length>=256)return [];
      stack.push({m,visible,opaque,dashed,thickness});
      if(op===74&&args[0])m=compose(m,args[0] as Matrix);
    }else if(op===11||op===75||op===77){
      const state=stack.pop();
      if(state)({m,visible,opaque,dashed,thickness}=state);
    }else if(op===12)m=compose(m,args as number[]);
    else if(op===58||op===92)visible=op===58&&args[0]!=='#ffffff';
    else if(op===9){
      for(const [key,value] of args[0] as [string,number][]){
        if(key==='CA')opaque=value>0;
        else if(key==='LW')thickness=value;
      }
    }
    else if(op===2)thickness=args[0] as number;
    else if(op===6)dashed=Boolean((args[0] as Matrix)?.length);
    else if(op===91&&visible&&opaque){
      const [paint,paths]=args as [number,Matrix[]];
      if(!(paint>=20&&paint<28)||paint===22||paint===23)continue;
      for(const path of paths){
        if(!path||path[0]!==0||path.length<3)continue;
        if((budget-=path.length)<0)return [];
        const at=(k:number)=>({x:m[0]*path[k]+m[2]*path[k+1]+m[4],y:m[1]*path[k]+m[3]*path[k+1]+m[5]});
        let a=at(1),origin=a;
        const pts:Point[]=[a];
        for(let j=3;j<path.length;){
          const cmd=path[j++];
          if(cmd===0){fan(pts,arcs,bowls);a=origin=at(j);pts.length=0;pts.push(a);j+=2;continue}
          if(cmd===1||cmd===4){
            const b=cmd===1?at(j):origin,length=dist(a,b);
            if(cmd===1)j+=2;
            if(!dashed)water?.stroke(a,b,length);
            if(walls&&!dashed&&length>.15&&length<70&&walls.length<20000&&
               Math.max(a.x,b.x)>0&&Math.max(a.y,b.y)>0&&Math.min(a.x,b.x)<100&&Math.min(a.y,b.y)<pageH)
              walls.push({a,b,weight:thickness*Math.sqrt(Math.abs(m[0]*m[3]-m[1]*m[2]))});
            if(length>.002)pts.push(b);
            if(length>.09&&length<12)lines.push({a,b,length});
            a=b;
          }else if(cmd===2){
            const b=at(j+4),arc=turn(a,at(j),at(j+2),b);
            if(arc){
              const prev=arcs[arcs.length-1];
              if(prev&&dist(prev.center,arc.center)<arc.r*.03&&dist(prev.b,a)<arc.r*.03)
                bowls.push({...arc,a:prev.a});
              arcs.push(arc);
            }
            j+=6;a=b;
          }else if(cmd===3){a=at(j+2);j+=4}
          else break;
          if(lines.length>72000||arcs.length>12000||bowls.length>6000)return [];
        }
        fan(pts,arcs,bowls);
      }
    }
  }
  const found:Fixture[]=[];
  const point=({x,y}:Point)=>({x:Math.round(x*10000)/10000,y:Math.round(y*1000000/pageH)/10000});
  const inside=({x,y}:Point)=>x>0&&x<100&&y>0&&y<pageH;
  const addOne=(kind:Fixture['kind'],p:Point,size:number,hinge?:Point,edge?:Point)=>{
    if(!inside(p)||found.length>=256)return;
    const q=point(p);
    if(found.some(f=>f.kind===kind&&Math.hypot(f.x-q.x,(f.y-q.y)*pageH/100)<size*.25))return;
    if(hinge&&edge) {
      if(inside(hinge)&&inside(edge))found.push({...q,kind,size,hinge:point(hinge),edge:point(edge)});
    }else found.push({...q,kind,size});
  };
  // Endpoints are indexed locally. A finite budget avoids quadratic work
  // on drawings containing many repeated symbols in a small area.
  const bins=new Map<number,Line[]>(),cell=(x:number)=>Math.floor(x*4);
  function put(p:Point,l:Line){
    const key=cell(p.x)+4096*cell(p.y),bin=bins.get(key);
    if(!bin)bins.set(key,[l]);
    else if(bin.length<128)bin.push(l);
  }
  for(const l of lines){put(l.a,l);put(l.b,l)}
  let checks=1_000_000;
  function near(p:Point,d:number) {
    if(!inside(p)||checks<=0)return [];
    const out:Line[]=[];
    for(let i=cell(p.x-d);i<=cell(p.x+d);i++)for(let j=cell(p.y-d);j<=cell(p.y+d);j++) {
      const group=bins.get(i+j*4096);
      if(!group)continue;
      if((checks-=group.length)<0)return [];
      for(const l of group){
        if(dist(p,l.a)<d)out.push(l);
        else if(dist(p,l.b)<d)out.push({a:l.b,b:l.a,length:l.length});
      }
    }
    return out;
  }

  for(const {a,b,center:c,r} of arcs){
    if(!(r>.28&&r<7&&inside(c)))continue;
    const nearby=near(c,r*.11);
    // When both radii are drawn, the closed leaf is often drawn twice
    // with an offset for the panel thickness. Do not guess on a tie.
    function radial(p:Point) {
      const lines=nearby.filter(l=>dist(p,l.b)<r*.105);
      if(!lines.some(l=>dist(p,l.b)<r*.025&&dist(c,l.a)<r*.025))return 0;
      const axis=difference(p,c);
      const offset=(v:Point)=>((v.x-c.x)*axis.y-(v.y-c.y)*axis.x)/r/r;
      return lines.some(l=>Math.abs(offset(l.a))>.013&&Math.abs(offset(l.a)-offset(l.b))<.018)?2:1;
    }
    const u=radial(a),v=radial(b);
    if(u!==v){
      // A callout circle split into quadrants may also have a radius.
      // Decline a swing when another arc completes the opposite half.
      if((checks-=arcs.length)<0)break;
      if(arcs.some(t=>dist(t.center,c)<r*.025&&Math.abs(t.r-r)<r*.025&&
         dist(middle(a,b),middle(t.a,t.b))>r*1.3))continue;
      const edge=u===2?a:v===2?b:u>v?b:a;
      addOne('door',middle(c,edge),r,c,edge);
    }
  }

  for(const arc of bowls){
    const {a,b,center:c,r}=arc;
    if(!(r>.07&&r<2.8&&inside(c)))continue;
    const axis=difference(b,a);
    const rails=(p:Point)=>near(p,.085*r).filter(l=>l.length>r*1.35&&l.length<r*3.9&&
      Math.abs(dot(axis,difference(l.b,l.a)))<.08*r*l.length);
    const left=rails(a),right=rails(b);
    if(checks<=0)break;
    if(left.length>64||right.length>64)continue;
    // Freestanding tub: two rounded ends, long rail and concentric rim.
    const rail=r>.18&&[...left,...right].find(l=>{
      if(l.length<2*r)return false;
      const opposite=add(c,difference(l.b,l.a));
      if((checks-=bowls.length)<0)return false;
      const rim=near(l.a,.28*r).some(t=>t.length>l.length&&t.length<l.length*1.18&&dist(t.b,l.b)<r*.28&&
        Math.abs(dot(axis,difference(t.b,t.a)))<.08*r*t.length&&dist(t.a,l.a)>.05*r);
      return rim&&(bowls.some(other=>Math.abs(other.r-r)<r*.08&&dist(opposite,other.center)<r*.1)||
        near(add(l.a,axis),.42*r).some(t=>dist(t.b,add(l.b,axis))<r*.42&&
        Math.abs(dot(axis,difference(t.b,t.a)))<.08*r*t.length));
    });
    if(rail){
      addOne('bath',add(c,difference(rail.b,rail.a),.5),rail.length+2*r);
      continue;
    }
    // A WC bowl has a round front, two straight sides of similar length
    // and a short back running across the pan. Never infer one from a circle.
    for(const l of left){
      if(l.length>r*2.4)continue;
      const end=add(l.b,axis);
      if(!right.some(t=>dist(t.b,end)<r*.1))continue;
      if((checks-=bowls.length)<0)break;
      if(!near(l.b,.12*r).some(t=>dist(t.b,end)<r*.12)&&
         !bowls.some(q=>q!==arc&&dist(q.center,c)<r*.065&&Math.abs(q.r/r-1)<.08&&
           Math.min(dist(q.a,a),dist(q.a,b))<r*.08))continue;
      addOne('wc',add(c,difference(l.b,l.a),.25),r+l.length);
    }
  }
  const spans=found.filter(f=>f.kind==='door').map(f=>f.size).sort((a,b)=>a-b);
  if(spans.length) mattress(lines,spans[spans.length>>1],(p,size)=>addOne('bed',p,size));
  washPair(lines,(p,size)=>addOne('basin',p,size));
  return found;
}
