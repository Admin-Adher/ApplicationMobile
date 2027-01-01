import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

// Two facing pairs of wardrobes give an independent scale, axis and aisle.
// Require both door symbols before joining the interrupted landing wall.
export function dressingLanding(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,wardrobes,doors,fittings}=level;
  if(!walls?.length||walls.length>600||!wardrobes||wardrobes.length<4||wardrobes.length>120||
    !doors?.length||doors.length>250||!fittings?.length||fittings.length>320||
    w*h!==pixels.length||w*h>4000000||level.purpose)return level;
  const {abs,min,max}=Math;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  for(const cabinet of wardrobes){
    if(cabinet.length!==4)continue;
    const [,,q,o]=cabinet.map(px),dx=q.x-o.x,dy=q.y-o.y,d=dx*dx+dy*dy;
    if(!(d>16*16&&d<55*55))continue;
    const local=(p:Point)=>{
      const r=px(p),u=r.x-o.x,v=r.y-o.y;
      return {x:(u*dx+v*dy)/d,y:(v*dx-u*dy)/d};
    };
    const point=(x:number,y:number)=>({x:(o.x+dx*x-dy*y)*100/w,y:(o.y+dy*x+dx*y)*100/h});
    const near=(p:Point,x:number,y:number,t=.08)=>abs(p.x-x)<t&&abs(p.y-y)<t;
    const depth=local(cabinet[0]).y;
    if(!(depth>.6&&depth<.8))continue;
    const row=(x:number,y:number,back:number)=>wardrobes.find(r=>{
      if(r.length!==4)return false;
      const [a,b,c,e]=r.map(local);
      return near(a,x,y,.12)&&near(b,x+1,y,.12)&&near(c,x+1,back,.12)&&near(e,x,back,.12);
    });
    const across=row(0,depth+1,2*depth+1);
    if(!across||!row(1,depth,0)||!row(1,local(across[0]).y,local(across[3]).y))continue;
    const end=local(across[0]).y;
    if(!fittings.some(f=>f.kind==='bathTub'&&f.ring.length===4&&near(local(f.ring[0]),1.4,-3.15,.22))||
      !doors.some(e=>near(local(e.a),1.16,-.17)&&near(local(e.b),1.16,-.88)))continue;
    const segments=walls.map(e=>({a:local(e.a),b:local(e.b),e}));
    const find=(x:number,y:number,u:number,v:number,t=.12)=>{
      const hits=segments.filter(({a,b})=>near(a,x,y,t)&&near(b,u,v,t));
      return hits.length===1?hits[0]:undefined;
    };
    const middle=find(-.18,-2.6,-.19,depth),overlap=find(-.31,-3.45,-.32,-1.8);
    const top=segments.find(({a,b})=>near(b,-.17,-2.9)&&a.y< -4.5&&abs(a.x-b.x)<.1);
    const bottom=segments.find(({a,b})=>near(a,-.2,end,.15)&&b.y>3&&abs(a.x-b.x)<.1);
    const back=find(-.35,-4.23,4.13,-4.21),divider=find(-.32,-2.32,1.26,-2.31);
    const lining=find(-.15,-1.94,1.16,-1.94),partition=find(1.16,-3.27,1.16,-.88);
    const pocket=find(-.38,-.08,2.15,-.07),bridge=find(1.72,-.17,3.3,-.16);
    const stop=find(1.16,-.17,1.16,-.08,.04),corner=find(3.3,-.16,3.29,1.18),returnWall=find(3.25,-.11,4.58,-.1);
    const sideWall=find(3.89,-4.25,3.87,-.1),jambWall=find(4.58,-.1,4.58,0,.05);
    // At low resolution the outer door track can join both stops into
    // one vertical line and interrupt the short return over the door.
    const joined=!returnWall&&!jambWall?find(4.58,-.16,4.58,1.18,.065):undefined;
    if(!middle||!overlap||!top||!bottom||!back||!divider||!lining||!partition||
      !pocket||!bridge||!stop||!corner||!sideWall||!top.e.widthPct||
      (!joined&&(!returnWall||!jambWall||!near(returnWall.b,jambWall.a.x,jambWall.a.y,.025)))||
      !near(bridge.b,corner.a.x,corner.a.y,.025))continue;
    const axis=(y:number)=>top.b.x+(y-top.b.y)*(bottom.a.x-top.b.x)/(bottom.a.y-top.b.y);
    if([middle.a,middle.b].some(p=>abs(axis(p.y)-p.x)>.03))continue;
    const rail=(x:number)=>bridge.a.y+(x-bridge.a.x)*(bridge.b.y-bridge.a.y)/(bridge.b.x-bridge.a.x);
    const ink=(x:number,y:number)=>{
      const u=Math.floor(o.x+dx*x-dy*y),v=Math.floor(o.y+dy*x+dx*y);
      if(u<0||u>=w||v<0||v>=h)return false;
      const c=pixels[u+w*v];
      return (c&255)+(c>>>8&255)+(c>>>16&255)<525;
    };
    const samples=(hit:(t:number)=>boolean)=>{
      let n=0;
      for(let j=1;j<20;j++)if(hit(j/20))n++;
      return n;
    };
    // Trace to both solid jambs. The narrow rail and its short arrow sit
    // between clear margins where a solid partition would have two edges.
    const jamb=(dir:number)=>{
      for(let i=0;i<32;i++){
        const x=2.7+dir*i/40;
        if([-.11,0,.11].every(k=>ink(x,rail(x)+k)))return x;
      }
      return NaN;
    };
    const l=jamb(-1),r=jamb(1);
    if(!(abs(l-pocket.b.x)<.11&&abs(r-corner.a.x)<.1+1/Math.sqrt(d)&&r-l>.87&&r-l<1.17))continue;
    if(samples(t=>{
      const x=l+(r-l)*t,y=rail(x);
      return ink(x,y)&&!ink(x,y-.12)&&!ink(x,y+.10);
    })<14||samples(t=>ink(l+(r-l)*(.4+t*.2),rail(l)+.14))<9)continue;
    // The jambs of the landing door coincide with the two cabinet fronts.
    // Check an outward leaf, a clear interior and ink in all three arc sectors.
    const radius=end-depth,hinge=axis(depth)+.09;
    if(!(radius>.84&&radius<1.1)||samples(t=>ink(hinge-radius*t,depth-.02))<14||
      samples(t=>ink(axis(top.b.y+.35*t),top.b.y+.35*t))<15)continue;
    if([0,1,2].some(k=>samples(t=>{
      const a=(k+t)*Math.PI/6;
      const mark=(s:number)=>ink(hinge-s*Math.cos(a),depth-.02+s*Math.sin(a));
      return !mark(.76*radius)&&[-.04,0,.04,.08].some(f=>mark(radius+f));
    })<10))continue;
    let outer: {a:Point;b:Point}|undefined;
    if(joined){
      const base=find(3.29,1.18,4.58,1.18,.06),x=joined.a.x;
      if(!base||!near(base.a,corner.b.x,corner.b.y,.03)||!near(base.b,joined.b.x,joined.b.y,.03)||
        abs(rail(x)-joined.a.y)>.03||joined.e.widthPct||[0,.07,-.12].some(offset=>samples(t=>{
          const u=corner.a.x+t*(x-corner.a.x);
          return ink(u,rail(u)+offset);
        })<14))continue;
      // Measure the leaf at the back of the cabinets, then require a
      // matching quarter circle, a clear swing and a narrow threshold.
      let leaf=0,score=0;
      for(let j=-5;j<=5;j++){
        const n=samples(t=>ink(x+t*.8,j/100));
        if(n>score){score=n;leaf=j/100;}
      }
      if(score<15)continue;
      let size=0,best=0;
      for(let j=76;j<=94;j++){
        const width=j/100;
        const hits=[0,1,2].map(k=>samples(t=>{
          const a=(k+t)*Math.PI/6;
          const mark=(r:number)=>ink(x+r*Math.cos(a),leaf+r*Math.sin(a));
          return mark(width)&&!mark(width*.7);
        }));
        const count=hits[0]+hits[1]+hits[2];
        if(min(...hits)>=10&&count>best){best=count;size=width;}
      }
      if(!size||samples(t=>{const y=leaf+t*size;return ink(x,y)&&!ink(x-.14,y)&&!ink(x+.14,y);})<14)continue;
      outer={a:point(x,leaf),b:point(x,leaf+size)};
    }
    const conflicts=(a:Point,b:Point)=>{
      const x=min(a.x,b.x),u=max(a.x,b.x),y=min(a.y,b.y),v=max(a.y,b.y);
      return (x<-.07&&u>-.36&&y<end-.08&&v>depth+.08)||
        (x<r-.08&&u>l+.08&&y<.02&&v>-.32)||
        (!!joined&&((x<joined.a.x+.12&&u>joined.a.x-.12&&y<.8&&v>.04)||
          (x<joined.a.x-.05&&u>corner.a.x+.05&&y<0&&v>rail(x)-.06)));
    };
    if(segments.some(s=>s!==bridge&&s!==bottom&&s!==joined&&s!==sideWall&&conflicts(s.a,s.b))||
      [doors,level.passages,level.halls,level.jambs,level.openings,level.sliders,level.thresholds,level.rails,
        level.slidingAccess,level.suiteAccess,level.sideAccess,level.posts,level.panelTracks,level.swingPairs]
        .some(g=>g?.some(e=>conflicts(local(e.a),local(e.b))))||
      [level.stairs,level.serviceVoids,level.liftWells].some(g=>g?.some(q=>q.some((p,i)=>
        conflicts(local(p),local(q[(i+1)%q.length]))))))continue;
    const side=(y:number)=>point(axis(y),y);
    const door={a:side(depth),b:side(end),widthPct:top.e.widthPct};
    const slide={a:point(l,rail(l)),b:corner.e.a};
    const x=joined?.a.x??returnWall!.b.x,joint=point(x,rail(x));
    const out=walls.filter(e=>e!==overlap.e&&e!==bridge.e&&e!==stop.e).map(e=>{
      if(e===middle.e)return {...e,a:top.e.b,b:door.a,widthPct:top.e.widthPct};
      if(e===bottom.e)return {...e,a:door.b};
      if(e===back.e)return {...e,a:side(back.a.y)};
      if(e===divider.e)return {...e,a:side(divider.a.y),b:point(partition.a.x,divider.b.y)};
      if(e===lining.e)return {...e,a:side(lining.a.y)};
      if(e===pocket.e)return {...e,a:side(rail(middle.b.x)),b:slide.a};
      if(e===returnWall?.e)return {...e,a:slide.b,b:joint};
      if(e===sideWall.e)return {...e,b:point(sideWall.b.x,rail(sideWall.b.x))};
      if(e===jambWall?.e)return {...e,a:joint};
      if(e===joined?.e&&outer)return {...e,a:outer.b};
      return e;
    });
    if(outer)out.push({a:slide.b,b:joint},{a:joint,b:outer.a});
    return {...level,structuralWalls:out,doors:[...doors,...outer?[outer]:[],door],slidingAccess:[...level.slidingAccess??[],slide],
      thresholds:[...level.thresholds??[],slide]};
  }
  return level;
}
