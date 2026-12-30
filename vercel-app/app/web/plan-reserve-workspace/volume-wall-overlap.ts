import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

// The facade, a cropped stair and a sanitary return may have reintroduced
// portions of the same line after the first wall pass. Compare in page
// pixels. Never bridge two disjoint runs, even across a very short gap.
export function reconcileWalls(sheet:SheetPixels,level:VolumeLevel){
  const walls=level.structuralWalls??[],{width:w,height:h,pixels}=sheet,s=Math.max(w,h)/2000;
  if(walls.length>512||!walls.length||w*h!==pixels.length||s<.5||s>1.2)return walls;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const frame=(wall:WallTrace)=>{
    const a=px(wall.a),b=px(wall.b),length=distance(a,b);
    const u=(b.x-a.x)/length,v=(b.y-a.y)/length;
    const along=(p:Point)=>u*(p.x-a.x)+v*(p.y-a.y);
    const side=(p:Point)=>u*(p.y-a.y)-v*(p.x-a.x);
    return {wall,a,b,length,u,v,along,side};
  };
  if(!walls.every(l=>valid(l?.a)&&valid(l.b)))return walls;
  let lines=walls.map(frame);
  if(lines.some(l=>l.length<1e-6))return walls;
  const gaps=[level.doors,level.passages,level.halls,level.slidingAccess,level.sideAccess,level.suiteAccess,
    level.sliders,level.openings,level.thresholds].flatMap(a=>a??[]);
  if(gaps.length>512||!gaps.every(g=>valid(g?.a)&&valid(g.b)))return walls;
  const ends=gaps.flatMap(g=>[px(g.a),px(g.b)]);
  const drop=new Set<WallTrace>();
  const extended=new Map<WallTrace,WallTrace>();
  const dark=(x:number,y:number)=>{
    if(!(x>=0&&x<w&&y>=0&&y<h))return false;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<3*185;
  };
  const at=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  const votes=(test:(k:number)=>boolean)=>{
    let n=0;
    for(let i=0;i<24;i++)if(test((i+.5)/24))n++;
    return n;
  };
  // The face of a double vanity can be mistaken for a jamb extension.
  // Require two coplanar front rims, an isolated half-stroke ending at a
  // measured door and a thin continuous lip with clear space in front.
  const sinks=(level.basins??[]).slice(0,100).filter(q=>q.length===4&&q.every(valid)).map(q=>q.map(px));
  if(sinks.length>=2)for(const l of lines){
    if(l.length<17*s||l.length>29*s||drop.has(l.wall))continue;
    const edge=(level.doors??[]).some(g=>{
      const a=px(g.a),b=px(g.b);
      return Math.abs(l.along(a)-l.along(b))<1.6*s&&
        Math.min(distance(l.a,a),distance(l.a,b),distance(l.b,a),distance(l.b,b))<1.6*s;
    });
    if(!edge)continue;
    const pair=sinks.filter(([a,b,c,d])=>{
      const r=distance(c,d);
      return r>9*s&&r<15*s&&distance(a,d)>6*s&&distance(a,d)<11*s&&
        [c,d].every(p=>Math.abs(l.side(p))<.8*s)&&[a,b].every(p=>Math.abs(l.side(p))>6*s);
    });
    if(pair.length!==2)continue;
    const sign=Math.sign(l.side(pair[0][0]));
    if(pair.some(q=>q.slice(0,2).some(p=>sign*l.side(p)<6*s)))continue;
    const [x,y]=pair.map(q=>(l.along(q[2])+l.along(q[3]))/2).sort((a,b)=>a-b);
    if(y-x<16*s||y-x>25*s||Math.min(Math.abs(y-6*s)+Math.abs(l.length-y-17*s),
      Math.abs(l.length-x-6*s)+Math.abs(x-17*s))>5*s)continue;
    const lo=Math.min(x-5*s,0),hi=Math.max(y+5*s,l.length);
    if(votes(k=>{
      const t=lo+(hi-lo)*(.04+.92*k);
      const px=l.a.x+l.u*t,py=l.a.y+l.v*t;
      return dark(px,py)&&!dark(px+l.v*sign*2.5*s,py-l.u*sign*2.5*s);
    })<21)continue;
    const free=y<l.length*.5?l.a:l.b;
    if(lines.some(m=>m!==l&&Math.abs(m.side(free))<1.8*s&&m.along(free)>-s&&m.along(free)<m.length+s))continue;
    drop.add(l.wall);
  }
  // Only short transverse remnants at an exact clipping plane of a
  // confirmed flight. A longer wall behind it, a landing, a post or a
  // door jamb must survive. Require another match on a different tread.
  for(const [index,quad] of (level.stairs??[]).slice(0,32).entries()){
    const n=level.stairRuns?.[index]?.steps??0;
    if(n<9||n>32||quad.length!==4||!quad.every(valid))continue;
    const cross=frame({a:quad[0],b:quad[1]});
    const depth=cross.side(px(quad[3])),width=cross.length;
    if(!(width>=12*s&&Math.abs(depth)>1.6*width&&Math.abs(depth)<9*width))continue;
    const chips=lines.filter(l=>{
      if(l.length>.415*width||Math.abs(cross.u*l.v-cross.v*l.u)>1e-6)return false;
      const t=cross.side(l.a)/depth;
      if(t<.04||t>.96)return false;
      const x=cross.along(l.a),y=cross.along(l.b);
      if(Math.abs(Math.max(x,y))>1e-5&&Math.abs(Math.min(x,y)-width)>1e-5)return false;
      if(ends.some(p=>Math.min(distance(p,l.a),distance(p,l.b))<2*s))return false;
      // The transverse stroke really continues through the stair.
      let count=0;
      for(let j=1;j<=16;j++){
        const d=depth*t,r=j*width/17;
        const x=cross.a.x+cross.u*r-cross.v*d,y=cross.a.y+cross.v*r+cross.u*d;
        if([-1,0,1].some(k=>dark(x-cross.v*k,y+cross.u*k)))count++;
      }
      return count>=6;
    });
    if(chips.some(a=>chips.some(b=>Math.abs(cross.side(a.a)-cross.side(b.a))>Math.abs(depth)/n)))
      for(const l of chips)drop.add(l.wall);
    // A long diagonal vote beside an orthogonal flight may drift from
    // jamb to stringer. Require a stronger continuous ink band in the
    // stair direction, extending on both sides of the actual flight.
    for(const l of lines){
      const sine=Math.abs(l.u*cross.u+l.v*cross.v);
      if(sine<.016||sine>.045||l.length>1.65*Math.abs(depth)||l.length<Math.abs(depth))continue;
      if(Math.min(cross.side(l.a)/depth,cross.side(l.b)/depth)>0||
         Math.max(cross.side(l.a)/depth,cross.side(l.b)/depth)<1)continue;
      const mid=(cross.along(l.a)+cross.along(l.b))/2;
      if(!((mid<0&&mid>-.2*width)||(mid>width&&mid<1.2*width)))continue;
      if(ends.some(p=>Math.min(distance(p,l.a),distance(p,l.b))<4*s))continue;
      const shifted=(p:Point)=>{
        const d=mid-cross.along(p);
        return {x:p.x+cross.u*d,y:p.y+cross.v*d};
      };
      const a=shifted(l.a),b=shifted(l.b);
      if(!valid(at(a))||!valid(at(b))||Math.max(distance(a,l.a),distance(b,l.b))>3*s)continue;
      const score=(p:Point,q:Point)=>votes(k=>{
        const x=p.x+(q.x-p.x)*k,y=p.y+(q.y-p.y)*k;
        return [-1.42*s,0,1.42*s].every(d=>dark(x+d*cross.u,y+d*cross.v));
      });
      if(score(a,b)===24&&score(l.a,l.b)<=21)extended.set(l.wall,{a:at(a),b:at(b)});
    }
  }
  if(extended.size)lines=lines.map(l=>extended.has(l.wall)
    ?{...frame(extended.get(l.wall)!),wall:l.wall}:l);
  // A separator between two independently identified glazing runs is a
  // hard stop. A drifted duplicate must not protrude onto the terrace.
  const posts=lines.filter(l=>l.length<14*s&&[l.a,l.b].every(p=>
    (level.sliders??[]).some(g=>[g.a,g.b].some(t=>distance(px(t),p)<.1*s))));
  for(const post of posts){
    const hits=lines.filter(l=>l.length>35*s&&Math.abs(post.u*l.u+post.v*l.v)<.06&&
      (l.side(post.a)*l.side(post.b)<=0)&&
      Math.min(Math.abs(l.along(post.a)),Math.abs(l.along(post.a)-l.length))<13*s);
    if(hits.length!==2)continue;
    const [main,echo]=hits.sort((a,b)=>b.length-a.length);
    if(Math.abs(main.u*post.u+main.v*post.v)>.005||Math.abs(main.u*echo.v-main.v*echo.u)>.045)continue;
    const t=main.along(post.a),front=t<0;
    if(!(front||t>main.length))continue;
    const span=front?-t:t-main.length;
    const start=Math.min(main.along(echo.a),main.along(echo.b)),end=Math.max(main.along(echo.a),main.along(echo.b));
    if((front?start>=t||end>main.length:end<=t||start<0)||
       Math.max(Math.abs(main.side(echo.a)),Math.abs(main.side(echo.b)))>5*s||
       Math.min(end,main.length)-Math.max(start,0)<.65*echo.length)continue;
    const mid={x:(post.a.x+post.b.x)/2,y:(post.a.y+post.b.y)/2};
    const edge=front?main.a:main.b;
    if(span<2*s||distance(edge,mid)>13*s||votes(k=>{
      const x=edge.x+(mid.x-edge.x)*k,y=edge.y+(mid.y-edge.y)*k;
      return [-s,0,s].some(z=>dark(x+post.u*z,y+post.v*z));
    })<23)continue;
    if(ends.some(p=>distance(edge,p)<2*s))continue;
    // The projected jamb must remain between the glazing endpoints.
    if(votes(k=>{
      const d=(lo:number,hi:number)=>lo+(hi-lo)*k;
      const r=d(Math.max(0,start),Math.min(main.length,end));
      const x=main.a.x+main.u*r,y=main.a.y+main.v*r;
      return dark(x,y)&&dark(x-main.v*main.side(echo.a)*.5,y+main.u*main.side(echo.a)*.5);
    })<20)continue;
    const tip=at(mid);
    extended.set(main.wall,front?{a:tip,b:main.wall.b}:{a:main.wall.a,b:tip});
    drop.add(echo.wall);
  }
  // Prefer the longest unbroken evidence. Retain the original order in
  // the result, including the direction used to position door frames.
  const sorted=[...lines].sort((a,b)=>b.length-a.length);
  let probes=0;
  for(let i=0;i<sorted.length;i++){
    const target=sorted[i];
    if(drop.has(target.wall))continue;
    let base=target;
    for(let j=i+1;j<sorted.length;j++){
      const other=sorted[j];
      if(drop.has(other.wall))continue;
      const sine=Math.abs(base.u*other.v-base.v*other.u);
      if(sine>.04)continue;
      const forward=base.along(other.a)<base.along(other.b);
      const a=forward?other.a:other.b,b=forward?other.b:other.a;
      const left=base.along(a),right=base.along(b);
      const lo=Math.max(0,left),hi=Math.min(base.length,right);
      if(hi-lo<.001)continue;
      const offset=Math.max(Math.abs(base.side(a)),Math.abs(base.side(b)));
      if(offset<1e-5&&sine<1e-6){
        if(left< -1e-5||right>base.length+1e-5){
          if(hi-lo<Math.min(2*s,.25*other.length))continue;
          // A second pass on a shorter line may quantise a door cut
          // differently. Do not protrude even half a pixel into a jamb.
          const protectedTip=(p:Point)=>ends.some(e=>distance(e,p)<1e-5);
          const growA=left<0&&!protectedTip(base.a);
          const growB=right>base.length&&!protectedTip(base.b);
          if((left< -s&&!growA)||(right>base.length+s&&!growB))continue;
          if(!growA&&!growB){drop.add(other.wall);continue;}
          const union={a:growA?(forward?other.wall.a:other.wall.b):base.wall.a,
            b:growB?(forward?other.wall.b:other.wall.a):base.wall.b};
          base=frame(union);
          extended.set(target.wall,union);
        }
        drop.add(other.wall);
        continue;
      }
      if(hi-lo<.91*other.length||left< -s||right>base.length+s)continue;
      if(offset>1.7*s){
        // A short second cap contained inside a solid jamb. A white
        // channel between two leaves is evidence for keeping both.
        if(offset>3.6*s||other.length>7*s||sine>.04||ends.some(p=>
          Math.min(distance(other.a,p),distance(other.b,p))<.1*s))continue;
        if(++probes>1024)return walls;
        if(votes(k=>{
          const x=a.x+(b.x-a.x)*k,y=a.y+(b.y-a.y)*k,d=base.side({x,y});
          return [0,.25,.5,.75,1].every(z=>dark(x+base.v*z*d,y-base.u*z*d));
        })>=21)drop.add(other.wall);
        continue;
      }
      if(++probes>1024)return walls;
      // Preserve separately drawn leaves and a blank channel. When
      // almost coincident, require support on the retained axis as well.
      let ink=0;
      for(let n=0;n<20;n++){
        const t=lo+(hi-lo)*(n+.5)/20;
        const d=base.side(a)+(base.side(b)-base.side(a))*(t-left)/(right-left);
        const x=base.a.x+base.u*t,y=base.a.y+base.v*t;
        if(dark(x,y)&&dark(x-base.v*d/2,y+base.u*d/2)&&
           (sine>.015||dark(x-base.v*d,y+base.u*d)))ink++;
      }
      if(ink>=14)drop.add(other.wall);
    }
  }
  return drop.size||extended.size?walls.filter(w=>!drop.has(w)).map(w=>extended.get(w)??w):walls;
}
