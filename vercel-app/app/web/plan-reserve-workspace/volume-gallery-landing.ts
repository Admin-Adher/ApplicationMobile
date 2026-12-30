import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { galleryProfile } from './volume-gallery';

type Profile=NonNullable<ReturnType<typeof galleryProfile>>;
const samples=Array.from({length:16},(_,i)=>(i+.5)/16);
const count=(f:(t:number)=>boolean)=>samples.filter(f).length;

// An outward swing can cross the outline of its own landing. Require
// the two threshold tracks, a parked leaf, all four sectors of its arc
// and clear floor on the other side. The landing is never a door itself.
function swing(ink:(x:number,y:number)=>number,left:number,right:number,facade:number,lip:number) {
  let best:{x:number;X:number;y:number;score:number}|undefined;
  for(let y=facade+2;y<=facade+9;y++){
    if(y-lip<10||y-lip>20)continue;
    const tracks=count(t=>{
      const x=left+(right-left)*(.18+.64*t);
      return ink(x,y)>180&&ink(x,y+2)>180&&ink(x,y+1)<91&&ink(x,y+6)<61;
    });
    if(tracks<13)continue;
    for(const dir of [-1,1])for(let offset=-2;offset<=3;offset++){
      const origin=(dir===1?left:right)+dir*offset;
      if(count(t=>ink(origin,y-2-17*t)>95)<15)continue;
      for(let radius=18;radius<=27;radius++){
        const end=origin+dir*radius;
        if(Math.abs(end-(dir===1?right:left))>3||radius<=y-lip+3)continue;
        if(count(t=>ink(origin,y-2-(radius-2)*t)>95&&ink(origin+5*dir,y-2-(radius-5)*t)<75)<12)continue;
        const bins=[0,0,0,0];
        let score=0;
        for(let i=0;i<32;i++){
          const a=.06+i*1.45/31;
          const at=(d:number)=>ink(origin+dir*(radius+d)*Math.cos(a),y-(radius+d)*Math.sin(a));
          if(Math.max(at(-.7),at(0),at(.7))<95||Math.max(at(-2.2),at(2.2))>94)continue;
          bins[i>>3]++;score+=at(0)>95?2:1;
        }
        if(Math.min(...bins)>=3&&score>=35&&score>(best?.score??0))
          best={x:Math.min(origin,end),X:Math.max(origin,end),y:y+.5,score};
      }
    }
  }
  return best;
}

// Run only in a verified gallery. Stair repairs also require a printed run.
// Geometry alone never closes a gap or removes a material partition.
export function galleryLanding(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  if(!level.footprints?.length||!level.rails?.length||!level.posts?.length||!level.structuralWalls?.length||
    Math.max(sheet.width,sheet.height)<1500||Math.max(sheet.width,sheet.height)>2400||
    sheet.width*sheet.height!==sheet.pixels.length)return;
  const profile=galleryProfile(sheet,level.footprints,false);
  if(profile?.sides)return galleryRepairs(profile,level,gate);
}

function galleryRepairs(profile:Profile,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  const {u,v,top,back,facade,left,right,at,point}=profile;
  const walls=level.structuralWalls??[],stairs=level.stairs??[];
  const depth=facade-back;
  if(depth<30||depth>120||walls.length>512||stairs.length>32)return;
  const local=(line:WallTrace)=>{
    const a=u(line.a),b=u(line.b),c=v(line.a),d=v(line.b);
    return {line,x:Math.min(a,b),X:Math.max(a,b),y:Math.min(c,d),Y:Math.max(c,d)};
  };
  const ink=(x:number,y:number)=>255-at(Math.floor(x),Math.floor(y));
  const cross=(x:number,X:number,y:number)=>({a:point(x,y),b:point(X,y)});
  const lines=walls.map(local),along=lines.filter(l=>l.Y-l.y<.8),across=lines.filter(l=>l.X-l.x<.8);
  const changes=new Map<WallTrace,WallTrace[]>();
  const gaps:WallTrace[]=[];
  const keep=[...level.doors??[],...level.passages??[],...level.halls??[],...level.sideAccess??[],
    ...level.slidingAccess??[],...level.suiteAccess??[],...level.openings??[],...level.sliders??[]].map(local);
  // Grid dashes that intersect the piers appear to sprout from the rail.
  // Check for a single hairline and the same interrupted line off-slab.
  for(const l of across){
    if(l.x<left+depth*.5||l.x>right-depth*.5||l.y<top-1||l.y>back||
       l.Y<back+depth*.3||l.Y>back+depth*.64)continue;
    const fine=(y:number)=>{
      const tone=ink(l.x,y);
      return tone>81&&tone<172&&Math.max(ink(l.x-2,y),ink(l.x+2,y))<60;
    };
    if(count(t=>fine(back+2+(l.Y-back-3)*t))<15||
       count(t=>fine(top-15-t*14))<14||
       count(t=>ink(l.x,top-2-t*12)<60)<4||
       count(t=>ink(l.x,l.Y+1+t*10)<60)<4)continue;
    if([...lines,...keep].some(q=>q!==l&&q.x<l.x+1&&q.X>l.x-1&&q.y<l.Y+2&&q.Y>back+1))continue;
    changes.set(l.line,[]);
    const rim=along.find(q=>Math.abs(q.y-back)<1&&q.x<l.x&&q.X>l.x&&q.X-q.x<depth);
    if(rim&&[rim.x,rim.X].every(x=>profile.posts.some(p=>u(p.a)<=x&&u(p.b)>=x))&&
      count(t=>{
        const x=rim.x+(rim.X-rim.x)*(.18+t*.64);
        return ink(x,back)>185&&ink(x,back+2)<70&&ink(x,back-2)<70;
      })>=14)changes.set(rim.line,[]);
  }
  // On the inward facade the short end of a bath can align with the
  // leading edge of a double vanity. Keep the bath separator. Stop the
  // trace only at its printed crossbar, with two bowls, a parallel backing
  // and a clear aisle in front. Never trim a wall through a return.
  const fronts=(level.basins??[]).filter(q=>q.length===4&&
    Math.abs(v(q[1])-v(q[0]))>9&&Math.abs(u(q[1])-u(q[0]))<1)
    .map(q=>({x:(u(q[2])+u(q[3]))/2,y:(v(q[2])+v(q[3]))/2,d:u(q[3])-u(q[0])}));
  for(const l of across){
    if(Math.abs(l.y-facade)>3||l.Y-l.y<55||l.Y-l.y>95)continue;
    const pair=fronts.filter(f=>Math.abs(f.x-l.x)<2.3&&f.y>l.y+26&&f.y<l.Y&&Math.abs(f.d)>6&&Math.abs(f.d)<11)
      .sort((a,b)=>a.y-b.y);
    if(pair.length!==2||Math.abs(pair[0].d-pair[1].d)>1||Math.abs(pair[0].x-pair[1].x)>1.5)continue;
    const [first,second]=pair,dir=Math.sign(first.d);
    if(second.y-first.y<16||second.y-first.y>23||l.Y-second.y<7||l.Y-second.y>19)continue;
    const backing=across.filter(q=>q.y<=l.y+2&&q.Y>=l.Y+12&&(l.x-q.x)*dir>12&&(l.x-q.x)*dir<21);
    if(backing.length!==1)continue;
    const tub=(level.baths??[]).filter(q=>q.length===4&&q.every(p=>(u(p)-l.x)*dir>1&&v(p)>l.y+6&&v(p)<first.y-8)&&
      Math.min(...q.map(p=>(u(p)-l.x)*dir))<7&&Math.max(...q.map(p=>(u(p)-l.x)*dir))>26);
    if(tub.length!==1)continue;
    const crossbar=Math.max(...tub[0].map(v));
    const distance=[2,3,4,5,6].find(d=>count(t=>ink(l.x+dir*(3+t*18),crossbar+d)>159)>=15);
    if(!distance)continue;
    const edge=Math.floor(crossbar+distance)+.5;
    if(edge>first.y-8||edge<first.y-14)continue;
    if([...lines,...keep].some(q=>q!==l&&q.x<l.x+3&&q.X>l.x-3&&q.Y>edge+1&&q.y<l.Y-2))continue;
    if(!pair.every(f=>count(t=>{
      const y=f.y+(t-.5)*11;
      return ink(l.x,y)>104&&[2.5,4,6,9].every(d=>ink(l.x+d*dir,y)<95);
    })>=14))continue;
    // Each bowl must still have two printed rims and unfilled space
    // inside both halves. Stale proposed fixtures cannot cut a wall.
    if(!pair.every(f=>[-1,1].every(side=>
      [5,6].some(d=>[2,3,4,5,6,7].filter(i=>ink(f.x-i*dir,f.y+d*side)>127).length>=5)&&
      [1,2,3,4].some(d=>[3,4,5].filter(i=>ink(f.x-i*dir,f.y+d*side)<102).length>=2))))continue;
    // The thin inter-bowl lip is continuous, with hatch/white space
    // behind it. A filled strip belongs to a material partition.
    if(count(t=>{
      const y=first.y+7+(second.y-first.y-14)*t;
      return ink(l.x,y)>106&&ink(l.x-3*dir,y)<90&&ink(l.x+3*dir,y)<78;
    })<7)continue;
    changes.set(l.line,[{a:point(l.x,l.y),b:point(l.x,edge)}]);
  }
  for(const [index,stair] of stairs.entries()){
    const run=level.stairRuns?.[index];
    if(!run?.ascent||run.steps<10||run.steps>32||stair.length!==4)continue;
    const start=run.ascent===1?0:3,other=run.ascent===1?1:2;
    const x=Math.min(u(stair[start]),u(stair[other])),X=Math.max(u(stair[start]),u(stair[other]));
    const y=v(stair[start]),end=v(stair[3-start]),pitch=(end-y)/run.steps;
    if(X-x<19||X-x>32||Math.abs(y-v(stair[other]))>1||pitch<4||pitch>10||
       y-facade<2*(X-x)||y-facade>5*(X-x))continue;
    const sides=across.filter(l=>l.y<=facade+3&&l.Y>=end-2&&l.x>=x-8&&l.x<=X+8);
    if(sides.length!==2)continue;
    const a=Math.min(...sides.map(l=>l.x)),b=Math.max(...sides.map(l=>l.x));
    if(a>x||b<X)continue;
    const lips=along.filter(l=>l.y<facade-4&&l.y>facade-16&&Math.abs(l.x-x)<4&&Math.abs(l.X-X)<4);
    if(lips.length!==1)continue;
    const lip=lips[0];
    const mark=swing(ink,x,X,facade,lip.y);
    if(!mark||mark.x<=a||mark.X>=b)continue;
    const gap=cross(mark.x,mark.X,mark.y);
    if(!gate(gap)||keep.some(q=>q.x<mark.X&&q.X>mark.x&&q.y<mark.y+4&&q.Y>lip.y-2))continue;
    // The thin landing edge must cross the swing. Exclude paired lines,
    // a continuing wall, or any transverse barrier in the approach.
    if(count(t=>{
      const i=lip.x+(lip.X-lip.x)*(.15+.7*t);
      return Math.max(ink(i,lip.y),ink(i,lip.y+1))>160&&ink(i,lip.y-2)<76&&ink(i,lip.y+3)<76;
    })<12||lines.some(q=>q!==lip&&q.x<mark.X-5&&q.X>mark.x+5&&q.Y>lip.y-1&&q.y<y-2))continue;
    const tread=along.filter(l=>Math.abs(l.y-y)<1.5&&l.x>=a&&l.x<=x+8&&l.X>=X-8&&l.X<=b+1);
    // Fine renderings can recover the preceding, faint riser. In that case
    // the stair clip already removed the crossing; only the part embedded
    // in the flank survives. Require that full flank on the sheet as well
    // as a separate faint edge and the same repeated tread pattern.
    if(!tread.length){
      const stub=along.filter(l=>Math.abs(l.y-y-pitch)<1.25&&(
        (Math.abs(l.x-X)<.6&&Math.abs(l.X-b)<.6)||(Math.abs(l.x-a)<.6&&Math.abs(l.X-x)<.6)));
      if(stub.length!==1||lines.some(l=>l.x<X-1&&l.X>x+1&&l.y<y+pitch+2&&l.Y>y-2))continue;
      const side=stub[0];
      if(side.X-side.x<2||count(t=>{
        const i=side.x+t*(side.X-side.x);
        return [-3,0,3].every(d=>ink(i,side.y+d)>111);
      })<15||count(t=>{
        const i=x+(X-x)*(.3+.65*t);
        return ink(i,y)>67&&ink(i,y+1)<57&&ink(i,y+3)<63;
      })<10)continue;
      tread.push(side);
    }
    const row=tread[0].y;
    if(tread.length!==1||count(t=>{
      const i=x+(X-x)*(.3+.65*t);
      return ink(i,row)>88&&ink(i,row-2)<63&&ink(i,row+3)<63&&[1,2,3].every(n=>
        Math.max(...[-1,0,1,2].map(d=>ink(i,row+pitch*n+d)))>82);
    })<12)continue;
    const ends=along.filter(l=>Math.abs(l.y-mark.y)<2.1&&l.x<=a&&l.X>mark.x&&l.X<=mark.x+5);
    if(ends.length!==1||changes.has(ends[0].line)||changes.has(tread[0].line))continue;
    if(lines.some(l=>l!==ends[0]&&l.x<mark.X&&l.X>mark.x&&l.y<mark.y+3&&l.Y>mark.y-3))continue;
    changes.set(lip.line,[]);
    changes.set(tread[0].line,[]);
    changes.set(ends[0].line,[cross(ends[0].x,mark.x,ends[0].y)]);
    gaps.push(gap);
  }
  if(!changes.size||changes.size>32||gaps.length+(level.passages?.length??0)>64)return;
  const updated={...level,structuralWalls:walls.flatMap(w=>changes.get(w)??[w]),
    ...(gaps.length?{passages:[...level.passages??[],...gaps]}:{})};
  return {updated,gaps,repairs:[...changes.keys()]};
}
