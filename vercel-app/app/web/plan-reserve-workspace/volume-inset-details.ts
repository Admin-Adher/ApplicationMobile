import {insetFittings} from './volume-inset-fittings';
import {entryPair} from './volume-entry-steps';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Frame={P:(x:number,y:number)=>Point;local:(p:Point)=>Point;inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;faint?:(x:number,y:number)=>boolean;scale:number};
type Wall={a:Point;b:Point;widthPct?:number};
const {abs,min,max}=Math;
const near=(a:number,b:number,d=.7)=>abs(a-b)<d;

// Work in the outline's own axes. All dimensions below are fractions
// of the normalized wing depth. Never add an access from raster marks.
export function insetDetails(n:VolumeLevel,{local,P,inside,ink,faint,scale}:Frame):VolumeLevel{
  if(!n.guestWallView||!n.wingFloors||!(scale>0)||n.rooms.some(r=>r.confirmed))return n;
  const box=(q:Point[])=>{
    const a=q.map(local),l=min(...a.map(p=>p.x)),r=max(...a.map(p=>p.x)),t=min(...a.map(p=>p.y)),b=max(...a.map(p=>p.y));
    return {q,l,t,r,b,w:r-l,h:b-t,x:(l+r)/2,y:(t+b)/2};
  };
  const trace=<T extends Wall>(s:T)=>({...box([s.a,s.b]),s});
  const fixtures=(a?:Point[][])=>(a??[]).filter(q=>q.length===4).map(box).filter(inside);
  const side=n.suiteAccess?.map(trace).find(d=>near(d.x,0,1)&&d.w<.4&&d.h>30&&d.h<65&&inside(d));
  const beds=fixtures(n.beds),wc=fixtures(n.toilets),tubs=fixtures(n.baths);
  if(!side||beds.length!==1||wc.length!==1||tubs.length!==1||tubs[0].w<tubs[0].h||
    wc[0].b>=side.t||wc[0].l>15||!n.swingPairs?.some(s=>inside(trace(s))))return n;
  const doors=n.doors?.map(trace).filter(s=>s.h<.4&&s.l>15&&s.l<32&&s.w>22&&s.w<40&&s.y>side.b&&s.y<side.b+12);
  if(doors?.length!==1)return n;
  const d=doors[0],cases=fixtures(n.bayCabinets);
  const left=cases.find(z=>z.l>=0&&z.l<6&&z.r<d.l&&near(z.r,d.l,6)&&z.t>d.y+12&&z.t<d.y+25);
  const right=cases.find(z=>z.l>d.r&&z.l<d.r+16&&near(z.t,d.y,5));
  if(!left||!right)return n;
  const walls=n.guestWallView.map(trace).filter(inside);
  const cross=walls.filter(z=>z.h<.4),upright=walls.filter(z=>z.w<.4);
  const a=cross.find(z=>near(z.r,d.l)&&near(z.y,d.y)&&z.l<6);
  const b=cross.find(z=>near(z.l,d.r)&&near(z.y,d.y)&&near(z.r,right.r,2));
  if(!a||!b)return n;
  const score=(test:(f:number)=>boolean)=>{
    let hits=0;
    for(let i=0;i<32;i++)if(test((i+.5)/32))hits++;
    return hits;
  };
  const edits=new Map<Wall,Wall>(),extra:Wall[]=[];
  const bar=(l:number,r:number,y:number,width:number)=>({a:P(l,y),b:P(r,y),widthPct:width*scale});
  let result=n;

  // A square column is oblique to the room. Fit its outer corners
  // between the jamb and the case, checking the solid printed core.
  const posts=n.posts?.map(trace).filter(z=>z.s.square&&near(z.x,left.x,8)&&z.y>d.y&&z.y<left.t);
  if(posts?.length===1){
    const z=posts[0],p=local(z.s.a),q=local(z.s.b);
    const u=(q.x-p.x)/2,v=(q.y-p.y)/2,e=abs(u)+abs(v);
    const x=left.l/2+e,y=d.y+e;
    if(e>5&&e<10&&z.x-e<-.5&&z.x-e>-6&&x+e<left.r&&y+e<=left.t&&abs(y-z.y)<5){
      let solid=0;
      for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++)
        if(ink(x+(i*u-j*v)/5,y+(i*v+j*u)/5))solid++;
      if(solid>=76&&score(f=>ink(d.l+3+f*10,y+2))<24)result={...result,posts:n.posts?.map(s=>s===z.s?{...s,a:P(x-u,y-v),b:P(x+u,y+v)}:s)};
    }
  }

  // The wall gap includes a short return. Require both the open
  // leaf and an isolated quarter-circle before moving the far jamb.
  const arc=(r:number)=>score(f=>{
    const theta=.11+f*1.38;
    return ink(d.l+r*Math.cos(theta),d.y+.85+r*Math.sin(theta));
  });
  const peaks:number[]=[];
  for(let r=d.w*.75;r<d.w-1;r+=.25)if(arc(r)>=24)peaks.push(r);
  const radius=(peaks[0]+peaks[peaks.length-1])/2;
  const blocked=[...n.passages??[],...n.openings??[],...n.slidingAccess??[],...n.doors??[]]
    .filter(s=>s!==d.s).map(trace).some(z=>z.r>a.l&&z.l<b.r&&z.b>d.y-1.5&&z.t<d.y+1.5);
  if(!blocked&&peaks.length>=2&&peaks[peaks.length-1]-peaks[0]<2&&d.w-radius>2&&
    arc(radius-2)<14&&arc(radius+2)<14&&score(f=>ink(d.l,d.y+f*radius))>=24){
    const end=d.l+radius;
    const move=(p:Point)=>local(p).x>d.x?P(end,d.y):p;
    result={...result,doors:n.doors?.map(s=>s===d.s?{...s,a:move(s.a),b:move(s.b)}:s)};
    edits.set(a.s,bar(0,d.l,d.y,2.5));
    edits.set(b.s,bar(end,b.r,d.y,2.5));
    // The jamb wraps a square pier. The bottom and the inner cheek
    // are short printed returns, not part of the wardrobe or the door.
    if(result.posts!==n.posts&&left.r<d.l-1.5&&left.l<5){
      const x=left.r-1,y=left.t-1.5;
      if(score(f=>ink(x,d.y+1+f*(y-d.y-1)))>28&&
        score(f=>ink(left.l+(x-left.l)*f,y))>28&&
        !upright.some(z=>near(z.x,x,2)&&z.b>d.y&&z.t<y)&&
        !cross.some(z=>near(z.y,y,2)&&z.r>left.l&&z.l<x)){
        extra.push({a:P(x,d.y+1.25),b:P(x,y-1),widthPct:2*scale},
          bar(left.l,left.r,y,2));
      }
    }
  }

  // Find the inner backing without moving the front. Four leaves
  // require four printed swings in two pairs, not just a long cabinet.
  const closet=fixtures(n.wardrobes).find(z=>z.l<5&&z.w>20&&z.w<27&&z.h>60&&z.h<78&&z.b<wc[0].t);
  if(closet&&Math.round(closet.h/closet.w)===3){
    const c=closet;
    let back=c.l;
    for(let x=c.l+3;x<=c.l+8;x+=.25)if(score(f=>ink(x,c.t+c.h*f))>=27)back=x-1;
    const leaf=(c.h-4)/4;
    const arcs=[0,1,2,3].every(i=>{
      const sign=i%2===0?1:-1;
      const pivot=c.b-4*leaf+(i%2===0?i:i+1)*leaf;
      return score(f=>{
        const angle=.13+1.3*f;
        return [-1,0,1].some(dr=>ink(c.r+(leaf+dr)*Math.cos(angle),pivot+sign*(leaf+dr)*Math.sin(angle)));
      })>=18;
    });
    if(arcs&&score(f=>ink(c.r+leaf+4,c.t+c.h*f))<20&&back>4&&Math.round(c.h/(c.r-back))===4){
      const shape=c.q.map(local).map(p=>P(near(p.x,c.l)?back:p.x,p.y));
      result={...result,wardrobes:n.wardrobes?.map(q=>q===c.q?shape:q)};
      const outer=upright.find(z=>z.x<4&&z.t<c.t&&z.b>c.b&&z.s.widthPct);
      if(outer?.s.widthPct){
        const edge=outer.x+outer.s.widthPct/(2*scale),mid=(edge+back)/2;
        if(back-edge>1&&back-edge<5)extra.push({a:P(mid,c.t-2),b:P(mid,c.b),widthPct:(back-edge)*scale});
      }
    }
  }

  // A rug can inflate the bounding box of an offset end bench.
  // Require a continuous short edge plus both long sides and a base.
  const bed=beds[0];
  const seat=fixtures(n.benches).find(z=>near(z.r,bed.l,5)&&near(z.b,bed.b,3)&&near(z.t,bed.t,5)&&z.w>8&&z.w<18&&z.h>35&&z.h<70);
  if(faint&&seat&&fixtures(n.sofas).some(z=>z.t>bed.b&&z.l>seat.r)){
    const c=seat;
    const edge=(y:number)=>score(f=>faint(c.l+1+(c.w-2)*f,y));
    let top=c.t;
    for(let y=c.t+.32*c.h;y<c.t+.56*c.h;y+=.25){
      if(edge(y)>=29&&edge(y-2)<22&&score(f=>ink(c.l+1+(c.w-2)*f,y))>=10){top=y;break;}
    }
    const sideLine=(x:number)=>score(f=>faint(x,top+(c.b-top)*f))>=27;
    if(top>c.t&&edge(c.b)>=28&&sideLine(c.l+.8)&&sideLine(c.r-.5)){
      const shape=c.q.map(local).map(p=>P(near(p.x,c.l)?c.l+.8:c.r-.5,near(p.y,c.t)?top:c.b));
      result={...result,benches:n.benches?.map(q=>q===c.q?shape:q)};
    }
  }

  // Keep the offset lining on the vestibule side of the WC. Stop
  // at the service void and move the floor edge with the lining.
  const rear=cross.find(z=>z.l<1&&near(z.r,right.r,2)&&z.y>wc[0].b&&z.y<side.t&&near((z.s.widthPct??0)/scale,3));
  if(rear){
    const wall=rear;
    const shaft=upright.find(z=>near(z.t,wall.y)&&near(z.x,right.l,4)&&z.b>d.y);
    const outer=upright.find(z=>near(z.t,wall.y)&&near(z.x,wall.r)&&near(z.b,d.y));
    const wing=n.wingFloors.find(z=>near(box(z.outline).l,0,1)&&near(box(z.outline).t,0,1));
    const tile=wing?.patches.find(p=>p.finish==='living'&&near(box(p.points).t,wall.y)&&near(box(p.points).b,d.y));
    if(shaft&&outer&&wing&&tile&&near(box(tile.points).r,shaft.x)&&shaft.x>35&&shaft.x<wall.r-7){
      const line=(y:number)=>score(f=>ink(7+(shaft.x-14)*f,y));
      let end=wall.y;
      for(let y=wall.y+4;y<=wall.y+9;y+=.25)if(line(y)>=28)end=y-.5;
      const split=wall.y+3;
      if(end>split+2&&end<side.t-1&&line(wall.y)>=27&&line(split+1)>=27&&line(end+2)<23&&
        score(f=>ink(shaft.x+3+(wall.r-shaft.x-6)*f,end-1))<22){
        edits.set(wall.s,bar(0,wall.r,wall.y+1,4));
        extra.push(bar(0,shaft.x,(split+end)/2,end-split));
        // A short landing outside the slab is narrower than its reveal.
        // Leave the threshold line in place and trim only the wall ends.
        const first=upright.find(z=>z.x>0&&z.x<3&&near(z.b,side.t)&&z.t<wall.y-10);
        const last=upright.find(z=>z.x>0&&z.x<3&&near(z.t,side.b)&&z.b>left.b);
        if(first&&last&&edits.has(a.s)&&near(d.y-side.b,side.t-end,2)&&
          score(f=>ink(0,end+f*(d.y-end)))>21&&score(f=>ink(3,end+f*(d.y-end)))<10){
          const pair=entryPair({P,ink},side.t,side.b);
          if(pair&&!n.entrySteps?.some(q=>q.length===4&&near(box(q).t,side.t,2)&&near(box(q).r,0)))
            result={...result,entrySteps:[...n.entrySteps??[],pair]};
          edits.set(first.s,{...first.s,a:P(first.x,first.t),b:P(first.x,end)});
          edits.set(last.s,{...last.s,a:P(last.x,d.y-1.25),b:P(last.x,last.b)});
        }
        const points=tile.points.map(p=>{const z=local(p);return near(z.y,wall.y)?P(z.x,end):p;});
        result={...result,wingFloors:n.wingFloors.map(z=>z===wing?
          {...z,patches:z.patches.map(p=>p===tile?{...p,points}:p)}:z)};
      }
    }
  }
  if(edits.size||extra.length)result={...result,guestWallView:[...n.guestWallView.map(s=>edits.get(s)??s),...extra]};
  return insetFittings(result,{local,P,inside,ink,faint,scale});
}
