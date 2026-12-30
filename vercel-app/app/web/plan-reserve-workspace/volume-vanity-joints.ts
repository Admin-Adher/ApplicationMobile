import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Pier=WallTrace & {square:true};
const length=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const same=(a:Point,b:Point)=>length(a,b)<1e-7;
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const ends=(l:WallTrace)=>[l.a,l.b];
const touches=(l:WallTrace,p:Point)=>same(l.a,p)||same(l.b,p);
const other=(l:WallTrace,p:Point)=>same(l.a,p)?l.b:l.a;
const bounds=(q:Point[],coord:(p:Point)=>number)=>[Math.min(...q.map(coord)),Math.max(...q.map(coord))];

// A refined sill can land on the other face of a partition. Fit both
// returns in the measured sill frame, preserving the two jambs exactly.
// Only consider a pair of bowls between two independently found doors.
export function vanityJoints(sheet:SheetPixels,level:VolumeLevel){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const source=level.structuralWalls??[],doors=level.doors??[],rings=level.footprints??[];
  const sinks=level.basins??[],baths=level.baths??[],stairs=level.stairs??[];
  const locked=[doors,level.passages,level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,
    level.rails,level.openings,level.sliders,level.thresholds,level.jambs,level.posts,level.panelTracks,
    level.swingPairs].flatMap(a=>a??[]);
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||!rings.length||
     !source.length||source.length>512||doors.length<2||locked.length>768||
     sinks.length<2||sinks.length>96||baths.length>96||stairs.length>96)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const bowls=sinks.filter(q=>q.length===4).map(q=>{
    const [a,,c,d]=q.map(px),depth=length(a,d);
    return {center:mid(a,c),u:(d.x-a.x)/depth,v:(d.y-a.y)/depth,depth};
  }).filter(b=>b.depth>=5&&b.depth<=12);
  const added:Pier[]=[];
  let walls=source;
  for(const [index,bowl] of bowls.entries()){
    const mates=bowls.filter(b=>{
      const dx=b.center.x-bowl.center.x,dy=b.center.y-bowl.center.y;
      return b.u*bowl.u+b.v*bowl.v>.998&&Math.abs(dx*bowl.u+dy*bowl.v)<2&&
        Math.abs(dx*bowl.v-dy*bowl.u)>16&&Math.abs(dx*bowl.v-dy*bowl.u)<27;
    });
    if(mates.length!==1||bowls.indexOf(mates[0])<index)continue;
    const c=mid(bowl.center,mates[0].center);
    const nearby=doors.filter(l=>{
      const a=px(l.a),b=px(l.b),d=length(a,b),m=mid(a,b);
      const x=(m.x-c.x)*bowl.u+(m.y-c.y)*bowl.v,y=(m.y-c.y)*bowl.u-(m.x-c.x)*bowl.v;
      return d>=12&&d<=24&&x>12&&x<28&&Math.abs(y)>20&&Math.abs(y)<34&&
        Math.abs((b.x-a.x)*bowl.v-(b.y-a.y)*bowl.u)<.045*d;
    });
    if(nearby.length!==2)continue;
    for(const door of nearby){
      // Positive x faces away from the counter, positive y through this door.
      const [a,b]=ends(door).sort((p,q)=>length(px(p),c)-length(px(q),c));
      const p=px(a),q=px(b),span=length(p,q),u=(q.x-p.x)/span,v=(q.y-p.y)/span;
      const sign=Math.sign((p.y-c.y)*u-(p.x-c.x)*v);
      const X=(r:Point)=>(px(r).x-p.x)*u+(px(r).y-p.y)*v;
      const Y=(r:Point)=>((px(r).y-p.y)*u-(px(r).x-p.x)*v)*sign;
      if(!sign||!ends(nearby.find(d=>d!==door)!).every(r=>Y(r)<-39))continue;
      const at=(x:number,y:number)=>({x:(p.x+x*u-y*v*sign)*scale*100/w,y:(p.y+x*v+y*u*sign)*scale*100/h});
      const tone=(x:number,y:number)=>{
        const i=Math.floor((p.x+x*u-y*v*sign)*scale),j=Math.floor((p.y+x*v+y*u*sign)*scale);
        if(i<0||j<0||i>=w||j>=h)return 255;
        const k=pixels[j*w+i];
        return ((k&255)+(k>>>8&255)+(k>>>16&255))/3;
      };
      // Look for a single uninterrupted stroke. Nearby hatching or a
      // staggered series of dashes must not be joined into a new wall.
      const ink=(x:number,y:number,to:number,vertical=false,radius=1.5)=>{
        const n=Math.ceil(Math.abs(to-(vertical?y:x))*1.5);
        if(n<2||n>420)return false;
        for(let shift=-radius;shift<=radius;shift+=.5){
          let hits=0,miss=0;
          for(let i=0;i<=n;i++){
            const t=i/n,dark=vertical?tone(x+shift,y+(to-y)*t):tone(x+(to-x)*t,y+shift);
            if(dark<145){hits++;miss=0;}else if(++miss>2)break;
          }
          if(hits>=.9*(n+1)&&miss<=2)return true;
        }
        return false;
      };
      const left=walls.filter(l=>touches(l,a)),right=walls.filter(l=>touches(l,b));
      if(left.length!==1||right.length!==1)continue;
      const near=left[0],far=right[0],start=other(near,a),end=other(far,b);
      if(X(start)>-10||X(start)<-95||X(end)<span+1||X(end)>span+14||
         Math.abs(Y(start))>3||Math.abs(Y(end))>2.5)continue;
      const order=(l:WallTrace)=>Y(l.a)<Y(l.b)?[l.a,l.b]:[l.b,l.a];
      const cross=(l:WallTrace,y:number)=>X(l.a)+(X(l.b)-X(l.a))*(y-Y(l.a))/(Y(l.b)-Y(l.a));
      const uprights=walls.filter(l=>Math.abs(X(l.a)-X(l.b))<.09*Math.abs(Y(l.a)-Y(l.b)));
      const edits=new Map<WallTrace,WallTrace[]>();
      const replace=(l:WallTrace,old:Point,next:Point)=>{
        if(!same(old,next))edits.set(l,[same(l.a,old)?{a:next,b:l.b}:{a:l.a,b:next}]);
      };
      const fixed=locked.filter(l=>l!==door);
      const blocked=(x:number,y:number,x2:number,y2:number,margin=1)=>{
        const box=(line:WallTrace)=>{
          const [l,r]=bounds(ends(line),X),[lo,hi]=bounds(ends(line),Y);
          return r>=Math.min(x,x2)-margin&&l<=Math.max(x,x2)+margin&&
            hi>=Math.min(y,y2)-margin&&lo<=Math.max(y,y2)+margin;
        };
        return fixed.some(box)||added.some(box);
      };
      const meeting=(point:Point,line:WallTrace)=>{
        const x=X(point),y=Y(point);
        const adjacent=walls.filter(l=>l!==line&&touches(l,point));
        const supports=uprights.filter(l=>{
          const [lo,hi]=order(l);
          return Y(lo)<=3&&Y(hi)>=-3&&Math.abs(cross(l,0)-x)<5.5;
        });
        if(adjacent.length>1||adjacent.some(l=>!supports.includes(l)))return;
        const support=adjacent[0]??(supports.length===1?supports[0]:undefined);
        if(!support&&supports.length>1)return;
        let target=support?cross(support,0):x;
        if(Math.abs(y)<1e-5)return point;
        if(support){
          const [lo,hi]=order(support);
          // A long upright between the two sills may itself have a
          // one-pixel skew. Keep the facade end fixed and verify the
          // whole perpendicular run before seating it on its centreline.
          if(point===end&&Y(lo)<-42&&Y(hi)>8&&
             level.slidingAccess?.some(k=>ends(k).some(t=>length(px(t),px(hi))<3))&&Math.abs(X(lo)-X(hi))<=1.6&&
             Math.abs(X(lo)-X(hi))>.01&&!walls.some(l=>l!==support&&touches(l,hi))&&
             !locked.some(l=>touches(l,hi))&&ink(X(lo),Y(lo),Y(hi),true,2.5)){
            target=X(lo);
            replace(support,hi,at(target,Y(hi)));
          }
          const tip=[lo,hi].find(t=>same(t,point))??(Y(lo)>0?lo:Y(hi)<0?hi:undefined);
          if(tip){
            if(Math.abs(Y(tip))>3||walls.some(l=>l!==support&&l!==line&&touches(l,tip)))return;
            replace(support,tip,at(target,0));
          }
        }
        if(blocked(x,y,target,0)||point===end&&target<span+1)return;
        return at(target,0);
      };
      const l=meeting(start,near),r=meeting(end,far);
      if(!l||!r||!ink(X(l),0,0,false,2)||!ink(span,0,X(r),false,2))continue;
      replace(near,start,l);replace(far,end,r);
      let pier:Pier|undefined;
      const extras:WallTrace[]=[];
      const boxes=(items:Point[][])=>items.filter(q=>q.length===4).map(q=>{
        const [l,r]=bounds(q,X),[t,b]=bounds(q,Y);
        return {l,r,t,b};
      });
      const tub=boxes(baths).filter(z=>z.l<X(start)-4&&z.r>X(start)+2&&
        z.t>1&&z.t<9&&z.b>28&&z.b<60&&z.r-z.l<26);
      const flights=boxes(stairs).filter(z=>z.l<-34&&z.l>-100&&z.r<-15&&z.b-z.t>50);
      // A partial wall above a bath is only recoverable if the two
      // printed legs meet a boxed grey pier beside a perimeter trace.
      if(tub.length===1&&flights.some(z=>z.b<-25&&z.b>-70)&&!walls.some(k=>k!==near&&touches(k,start))){
        const {l:lip,b:bottom}=tub[0];
        const outside=uprights.filter(k=>Y(order(k)[0])<-20&&Y(order(k)[1])>bottom&&
          cross(k,0)<lip-7&&cross(k,0)>lip-16);
        if(outside.length===1){
          const wallX=cross(outside[0],bottom-5);
          let score=0;
          for(let dx=2;dx<=6;dx+=.5)for(let dy=-9;dy<=-2;dy+=.5){
            const x=wallX+dx,y=bottom+dy;
            let core=0,white=0,edge=0;
            for(let i=-3;i<=3;i++){
              for(let j=-3;j<=3;j++){
                const k=tone(x+i,y+j);
                if(k>=85&&k<=162)core++;
                if(k>180)white++;
              }
              for(const d of [-5,5]){
                if(tone(x+i,y+d)<90)edge++;
                if(tone(x+d,y+i)<90)edge++;
              }
            }
            if(white||core<26||edge<22||core+2*edge<=score||blocked(x-5,y-5,x+5,y+5))continue;
            score=core+2*edge;
            pier={a:at(x-5,y),b:at(x+5,y),square:true};
          }
          if(pier){
            const y=Y(pier.a),x=X(pier.b);
            if(x<lip-1.8&&x>lip-7&&X(start)-x<27&&X(start)-x>5&&
               !blocked(x,0,x,y,2)&&!blocked(x,0,X(start),0,2)&&ink(x,0,X(start),false,1)&&
               ink(x,0,y-3,true,1)&&ink(x,1,y-6,true,0)){
              const corner=at(x,0);
              replace(near,start,corner);
              extras.push({a:corner,b:at(x,y)});
            }else pier=undefined;
          }
        }
      }
      // A stair end may be traced between the inner faces only. Require
      // ink under the full run including both missing corners, and two
      // bounding uprights. Keep short returns unless a parallel backing
      // and the long continuation are both present on the same stroke.
      for(const flight of flights){
        if(flight.t<-18||flight.t>5)continue;
        const rows=walls.filter(k=>{
          const [x,z]=bounds(ends(k),X);
          return Math.abs(Y(k.a)-Y(k.b))<.25&&Y(k.a)<flight.t-2&&Y(k.a)>flight.t-16&&
            x<flight.l&&x>flight.l-12&&z>flight.r&&z<flight.r+12;
        });
        if(rows.length!==1)continue;
        const row=rows[0],y=Y(row.a),[s,t]=ends(row).sort((a,b)=>X(a)-X(b));
        const vertical=uprights.filter(k=>Y(order(k)[0])<y-5&&Y(order(k)[1])>y+5);
        const outer=vertical.filter(k=>cross(k,y)<X(s)-.2&&cross(k,y)>X(s)-8);
        const back=vertical.filter(k=>cross(k,y)>X(t)+.2&&cross(k,y)<X(t)+7);
        const stub=uprights.filter(k=>touches(k,t)&&touches(k,start));
        if(outer.length!==1||back.length!==1||stub.length!==1||walls.some(k=>k!==row&&touches(k,s)))continue;
        const x=cross(outer[0],y),z=cross(back[0],y);
        if(blocked(x,y,z,y,2)||blocked(X(t),y,z,0)||!ink(x,y,z,false,3)||
           !ink(z,y,0,true)||!ink(X(t),y,0,true))continue;
        const continuation=uprights.filter(k=>Y(order(k)[1])>25&&Math.abs(Y(order(k)[0]))<2&&
          cross(k,0)>X(t)&&cross(k,0)<z);
        if(continuation.length!==1)continue;
        const spine=continuation[0],junction=at(cross(spine,0),0);
        if(locked.some(k=>touches(k,order(spine)[0]))||walls.some(k=>k!==spine&&touches(k,order(spine)[0])))continue;
        replace(spine,order(spine)[0],junction);
        replace(near,start,junction);
        edits.set(stub[0],[]);
        edits.set(row,[{a:at(x,y),b:at(z,y)}]);
      }
      // When both trims are present a detector can stop the long
      // partition at the edges of the hatch. Look between the two sills
      // only. Requiring two continuous faces rules out a lone grid line.
      const opposite=nearby.find(d=>d!==door)!;
      const [oa,ob]=ends(opposite).sort((a,b)=>X(a)-X(b)),bottom=Y(ob);
      if(Math.abs(Y(oa)-bottom)<.15&&flights.some(z=>z.t>0&&z.t<28)){
        const parted=uprights.filter(k=>{
          const [low,high]=order(k);
          return Y(low)>=bottom-.1&&Y(low)<bottom+11&&Y(high)<-3&&Y(high)>-18&&
            Y(high)-Y(low)>30&&Math.abs(X(high)-X(low))<2;
        });
        for(const k of parted){
          const [low,high]=order(k),axis=(X(low)+X(high))/2;
          const front=axis>span+1&&axis<span+9;
          if(!front&&(axis>-15||axis<-32))continue;
          if(ends(k).some(t=>walls.some(l=>l!==k&&touches(l,t))))continue;
          const join=front?ob:oa,adjacent=walls.filter(z=>touches(z,join));
          if(adjacent.length!==1)continue;
          const base=adjacent[0],last=other(base,join);
          if(Math.abs(Y(last)-bottom)>.2||blocked(axis,bottom,axis,0,1.5))continue;
          const returnX=front?X(r):X(l);
          if(Math.abs(returnX-axis)>4)continue;
          const axisX=front?axis:returnX;
          if(!ink(axisX,0,bottom,true,.75)||![-2,2].some(d=>ink(axisX+d,0,bottom,true,.75)))continue;
          let edge=X(last);
          if(front){
            const supports=uprights.filter(z=>Y(order(z)[0])<bottom-10&&
              Math.abs(Y(order(z)[1])-bottom)<2&&cross(z,bottom)>axisX&&cross(z,bottom)<axisX+6);
            if(supports.length!==1||Math.abs(axisX-edge)>7)continue;
            edge=cross(supports[0],bottom);
            if(!ink(X(last),bottom,edge-.75)||!ink(span,0,axisX)||blocked(X(last),bottom,edge,bottom))continue;
            replace(base,last,at(edge,bottom));
            replace(far,end,at(axisX,0));
          }else if(edge>axisX||X(join)<axisX||!ink(axisX,0,0))continue;
          edits.set(k,[{a:at(axisX,0),b:at(axisX,bottom)}]);
        }
      }
      if(!edits.size)continue;
      const changes=[...edits.values()].flat().concat(extras);
      if(pier)changes.push(pier);
      // Gate the whole local edit against the original slab, voids,
      // fixed equipment and all other openings. A boundary contact is OK.
      const obstacles=[...baths,...stairs,...sinks,...level.toilets??[],...level.beds??[],...level.bidets??[],
        ...level.serviceSinks??[],...level.serviceCabinets??[],...level.serviceCounters??[],...level.consoles??[],
        ...level.nightstands??[],...level.sofas??[],...level.tables??[],...level.benches??[],...(level.wardrobes??[]).map(q=>q.map(r=>{
        const m=mid(q[0],q[2]);return {x:r.x*.94+m.x*.06,y:r.y*.94+m.y*.06};
      }))];
      const invalid=changes.some(line=>{
        const dx=X(line.b)-X(line.a),dy=Y(line.b)-Y(line.a),len=Math.hypot(dx,dy);
        if(!(len>.5&&len<320))return true;
        // Intersect in segment coordinates, leaving just the jamb
        // contact at each end. A short protected span still vetoes a cut.
        const along=(t:Point)=>((X(t)-X(line.a))*dx+(Y(t)-Y(line.a))*dy)/len;
        const across=(t:Point)=>((Y(t)-Y(line.a))*dx-(X(t)-X(line.a))*dy)/len;
        if(locked.some(k=>{
          const x=along(k.a),z=along(k.b),p=across(k.a),q=across(k.b);
          if(Math.min(p,q)>.25||Math.max(p,q)<-.25||Math.max(x,z)<.25||Math.min(x,z)>len-.25)return false;
          if(Math.abs(p-q)<.25)return true;
          const t=Math.max(.02,Math.min(.98,p/(p-q))),at=x+t*(z-x);
          return at>.25&&at<len-.25&&Math.abs(p+t*(q-p))<=.25;
        }))return true;
        const steps=Math.ceil(len);
        for(let i=0;i<=steps;i++){
          const x=X(line.a)+dx*i/steps,y=Y(line.a)+dy*i/steps;
          const point=at(x,y);
          if(!i||i===steps){
            if(point.x<0||point.x>100||point.y<0||point.y>100)return true;
            continue;
          }
          if((line!==pier||i>steps*.3)&&!rings.reduce((inSlab,ring)=>inSlab!==insideRoom(point,ring),false)||
             obstacles.some(q=>insideRoom(point,q)))return true;
          if(y>-.75&&y<.75&&x>.1&&x<span-.1)return true;
        }
        return false;
      });
      if(invalid)continue;
      const next=walls.flatMap(k=>edits.get(k)??[k]).concat(extras);
      if(next.length>512||pier&&(level.posts?.length??0)+added.length>=200)continue;
      walls=next;
      if(pier)added.push(pier);
    }
  }
  if(walls===source)return;
  return {walls,added};
}
