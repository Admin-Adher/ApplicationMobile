import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {Finish} from './volume-room-finish';
import type {FixtureFinish} from './volume-fixture-finishes';

type Wall={a:Point;b:Point;widthPct?:number};
const {abs,min,max,hypot}=Math;
const valid=(p:Point)=>p&&p.x>0&&p.x<100&&p.y>0&&p.y<100;
const bounds=(q:Point[])=>{
  const l=min(...q.map(p=>p.x)),t=min(...q.map(p=>p.y)),r=max(...q.map(p=>p.x)),b=max(...q.map(p=>p.y));
  return {l,t,r,b,x:(l+r)/2,y:(t+b)/2,w:r-l,h:b-t};
};
const bar=(q:Point[])=>{
  const {x,y,l,t,r,b,w,h}=bounds(q),v=h>w;
  return {v,k:v?x:y,a:v?t:l,b:v?b:r};
};
type Bar=ReturnType<typeof bar>;
type Rect=(l:number,t:number,r:number,b:number)=>Point[];
type Seed={x:number;y:number;finish:Finish};

// Doors partition the material grid only. They are never added to the mesh.
function panels(w:number,h:number,bars:Bar[],seeds:Seed[],rect:Rect){
  const axes=(v:boolean,end:number)=>{
    const a=[0];
    for(const k of bars.filter(s=>s.v===v).map(s=>s.k).sort((a,b)=>a-b))
      if(k>a[a.length-1]+3&&k<end-3)a.push(k);
    return [...a,end];
  };
  const x=axes(true,w),y=axes(false,h),cols=x.length-1,rows=y.length-1;
  if(cols*rows>1400)return [];
  const cells:(Finish|'void'|undefined)[]=Array(cols*rows);
  const closed=(v:boolean,k:number,u:number)=>bars.some(s=>s.v===v&&abs(s.k-k)<=3.1&&u>=s.a-3&&u<=s.b+3);
  for(let i=0;i<cells.length;i++){
    if(cells[i])continue;
    const queue=[i];cells[i]='void';
    let l=w,t=h,r=0,b=0;
    const use=new Set<Finish>();
    const add=(j:number)=>{if(!cells[j]){cells[j]='void';queue.push(j);}};
    for(let n=0;n<queue.length;n++){
      const j=queue[n],u=j%cols,v=Math.floor(j/cols),cx=(x[u]+x[u+1])/2,cy=(y[v]+y[v+1])/2;
      l=min(l,x[u]);r=max(r,x[u+1]);t=min(t,y[v]);b=max(b,y[v+1]);
      for(const s of seeds)if(s.x>=x[u]&&s.x<x[u+1]&&s.y>=y[v]&&s.y<y[v+1])use.add(s.finish);
      if(u&&!closed(true,x[u],cy))add(j-1);
      if(u+1<cols&&!closed(true,x[u+1],cy))add(j+1);
      if(v&&!closed(false,y[v],cx))add(j-cols);
      if(v+1<rows&&!closed(false,y[v+1],cx))add(j+cols);
    }
    if(use.has('bath')&&use.has('bedroom'))return [];
    const finish=use.has('bath')?'bath':use.has('bedroom')?'bedroom':use.has('closet')?'closet':
      min(r-l,b-t)>20?'living':'void';
    for(const j of queue)cells[j]=finish;
  }
  const spans:{l:number;t:number;r:number;b:number;finish:Finish}[]=[];
  for(let v=0;v<rows;v++)for(let u=0;u<cols;){
    const finish=cells[v*cols+u],start=u++;
    while(u<cols&&cells[v*cols+u]===finish)u++;
    if(!finish||finish==='void')continue;
    const last=spans.find(s=>s.l===x[start]&&s.r===x[u]&&s.b===y[v]&&s.finish===finish);
    if(last)last.b=y[v+1];
    else spans.push({l:x[start],r:x[u],t:y[v],b:y[v+1],finish});
  }
  return spans.map(({l,t,r,b,finish}):FixtureFinish=>({points:rect(l,t,r,b),finish,localGrid:true,printed:true}));
}

// Detached suites on a common roof. Infer a separate basis from each
// rectangular footprint, with one measured terrace along its far edge.
export function pavilionRooms(sheet:SheetPixels,n:VolumeLevel):VolumeLevel{
  const {footprints:rings,structuralWalls:walls,decks,beds,baths,wardrobes,sliders}=n;
  if(n.rooms.some(r=>r.confirmed)||!n.cover||n.purpose!=='furniture'||!n.bedroomWallsFitted||n.wingFloors||n.guestWallView||
    !rings||rings.length<2||rings.length>12||decks?.length!==rings.length||!beds?.length||
    !baths?.length||!wardrobes?.length||!walls?.length||!sliders?.length||!n.toilets?.length||
    !(n.width>0&&n.height>0)||sheet.width*sheet.height!==sheet.pixels.length)return n;
  const access=[...n.doors??[],...n.passages??[],...n.suiteAccess??[],...n.slidingAccess??[],...sliders,...n.openings??[]];
  const lines=[...walls,...access];
  if(lines.length>800||lines.some(s=>!valid(s.a)||!valid(s.b)))return n;
  for(const set of [rings,decks,beds,baths,wardrobes,n.basins,n.toilets,n.headboardBackings,n.stairs])
    if(set&&(set.length>100||set.some(q=>q.length!==4||!q.every(valid))))return n;
  const wingFloors:NonNullable<VolumeLevel['wingFloors']>=[];
  const edits=new Map<Wall,Wall>(),extra:Wall[]=[],pads=new Map<Point[],Point[][]>();
  const stairs=n.stairs?.slice(),runs=n.stairRuns?.slice();
  const aspect=n.height/n.width;
  for(const outline of rings){
    const [o,e,,d]=outline,dx=e.x-o.x,dy=(e.y-o.y)*aspect,len=hypot(dx,dy);
    const scale=hypot(d.x-o.x,(d.y-o.y)*aspect)/400,w=len/scale,c=dx/len,s=dy/len;
    if(!(w>145&&w<410&&scale>.004))continue;
    const local=(p:Point)=>({x:((p.x-o.x)*c+(p.y-o.y)*aspect*s)/scale,y:((p.y-o.y)*aspect*c-(p.x-o.x)*s)/scale});
    const P=(x:number,y:number)=>({x:o.x+(x*c-y*s)*scale,y:o.y+(x*s+y*c)*scale/aspect});
    const rect:Rect=(l,t,r,b)=>[P(l,t),P(r,t),P(r,b),P(l,b)];
    const box=(q:Point[])=>bounds(q.map(local));
    if(abs(local(d).x)>1||abs(local(outline[2]).x-w)>1||abs(local(outline[2]).y-400)>1)continue;
    const deck=decks.find(q=>{const a=box(q);return abs(a.l)<2&&abs(a.r-w)<2&&abs(a.b-400)<2&&a.h>48&&a.h<115;});
    if(!deck)continue;
    const h=box(deck).t;
    const inside=({x,y}:Point)=>x>=-2&&x<=w+2&&y>=-2&&y<=h+2;
    const near=(q:Point[])=>inside(box(q));
    if(rings.filter(q=>q===outline).length!==1||rings.some(q=>q!==outline&&q.some(p=>inside(local(p)))))continue;
    const seeds=(set:Point[][]|undefined,finish:Finish)=>(set??[]).filter(near).map(q=>({...box(q),finish}));
    const dry=seeds(beds,'bedroom'),wet=seeds(baths,'bath'),storage=seeds(wardrobes,'closet');
    if(!dry.length||!wet.length||!storage.length||!sliders.some(a=>near([a.a,a.b])&&abs(local(a.a).y-h)<3))continue;
    const trace=(a:Wall)=>bar([local(a.a),local(a.b)]);
    const cuts=access.filter(a=>near([a.a,a.b])).map(trace);
    const axes=walls.filter(a=>near([a.a,a.b])).map(wall=>({...trace(wall),wall}));
    if(axes.length<12||axes.length>110)continue;
    const at=(a:Bar,t:number)=>a.v?P(a.k,t):P(t,a.k);
    const segment=(a:Bar)=>({a:at(a,a.a),b:at(a,a.b)});
    // Align nearly collinear jambs across an access, retaining its clear span.
    for(const gap of cuts){
      const ends=axes.filter(a=>a.v===gap.v&&abs(a.k-gap.k)<2.6&&(abs(a.b-gap.a)<3||abs(a.a-gap.b)<3));
      if(ends.length===2&&ends.some(a=>abs(a.b-gap.a)<3)&&ends.some(a=>abs(a.a-gap.b)<3))
        for(const a of ends)a.k=gap.k;
    }
    for(const a of axes){
      const mates=axes.filter(b=>a.v!==b.v&&a.k>=b.a-3&&a.k<=b.b+3);
      for(const key of ['a','b'] as const){
        const p=a[key],mate=mates.filter(b=>abs(p-b.k)<3.3).sort((u,v)=>abs(p-u.k)-abs(p-v.k))[0];
        if(mate&&a.b-a.a>5&&!cuts.some(b=>a.v===b.v&&abs(a.k-b.k)<3&&p>=b.a-1&&p<=b.b+1))a[key]=mate.k;
      }
    }
    const ink=(x:number,y:number)=>{
      const p=P(x,y),i=Math.floor(sheet.width*p.x/100),j=Math.floor(sheet.height*p.y/100);
      const z=sheet.pixels[j*sheet.width+i];
      return z!==undefined&&(z&255)+(z>>8&255)+(z>>16&255)<540;
    };
    // A sliding panel beside a tub often has only its moving half marked
    // as access. Complete the fixed half only along a continuous print.
    const add:Bar[]=[];
    for(const gap of (n.slidingAccess??[]).map(trace)){
      if(!gap.v||gap.k<0||gap.k>w||gap.a<0||gap.b>h||!wet.some(q=>abs(q.r-gap.k)<15&&abs(q.y-gap.a)<30))continue;
      const end=axes.find(a=>!a.v&&a.k-gap.b>15&&a.k-gap.b<45&&gap.k>=a.a-2&&gap.k<=a.b+2);
      if(!end||axes.some(a=>a.v&&abs(a.k-gap.k)<4&&a.a<end.k&&a.b>gap.b))continue;
      let hits=0;
      for(let j=0;j<20;j++)if([-2,-1,0,1,2].some(x=>ink(gap.k+x,gap.b+j*(end.k-gap.b)/20)))hits++;
      if(hits>=16)add.push({...gap,a:gap.b,b:end.k});
    }
    for(const a of axes){
      // A wall that crosses the outside edge must finish at the perimeter.
      if(a.v&&a.a< -3&&a.a> -10&&axes.some(z=>!z.v&&abs(z.k)<1&&z.a<a.k&&z.b>a.k))a.a=0;
      // Preserve the recess in the partition beside a bathroom door.
      if(!a.v||a.b-a.a<8||a.b-a.a>17||!cuts.some(z=>z.v&&abs(z.k-a.k)<2&&abs(z.a-a.b)<2))continue;
      const left=axes.find(z=>!z.v&&abs(z.k-a.a)<3&&a.k-z.b>10&&a.k-z.b<18);
      if(!left||!axes.some(z=>!z.v&&abs(z.k-a.a)<3&&abs(z.a-a.k)<3))continue;
      const x=left.b-1,y=a.b-2;
      if(cuts.some(z=>!z.v&&z.k>=left.k-2&&z.k<=y+2&&z.b>x&&z.a<a.k))continue;
      const printed=(p:number,q:number)=>[-2,-1,0,1,2].some(d=>ink(p+d,q)||ink(p,q+d));
      let hits=0;
      for(let j=1;j<=10;j++){
        if(printed(x,left.k+(y-left.k)*j/11))hits++;
        if(printed(x+(a.k-x)*j/11,y))hits++;
      }
      if(hits>=17)add.push({v:true,k:x,a:left.k,b:y},{v:false,k:y,a:x,b:a.k});
    }
    const patches=panels(w,h,[...axes,...cuts,...add],[...dry,...wet,...storage,...seeds(n.toilets,'bath'),...seeds(n.basins,'bath')],rect);
    if(!patches.length||patches.length>119)continue;
    patches.push({points:[deck[0],deck[3],deck[2],deck[1]],finish:'terrace',localGrid:true,printed:true});
    wingFloors.push({outline,patches});
    for(const a of axes){
      const q=box([a.wall.a,a.wall.b]);
      if(min(q.w,q.h)<3&&a.b-a.a>1)edits.set(a.wall,{...a.wall,...segment(a)});
    }
    for(const a of add)extra.push({...segment(a),widthPct:scale*2});
    for(const q of n.headboardBackings??[]){
      const a=box(q);
      if(!inside(a)||a.w>22||a.h<85)continue;
      const parts:Point[][]=[];
      for(const bed of beds.filter(near)){
        const [p,r]=bed,[u,v]=[local(p),local(r)];
        if(abs(u.x-v.x)>2||min(u.y,v.y)<a.t-3||max(u.y,v.y)>a.b+3||u.x<a.l-3||u.x>a.r+3)continue;
        const edge=box(bed).x>a.x?a.l:a.r;
        if(abs(edge-u.x)>1)parts.push([p,r,P(edge,v.y),P(edge,u.y)]);
      }
      if(parts.length)pads.set(q,parts);
    }
    // Clip an inferred arrival that crosses the rear wall. Retain the
    // measured pitch and the original stair axis, independent of room yaw.
    stairs?.forEach((q,i)=>{
      const run=runs?.[i],a=box(q);
      if(!run?.inferred||!run.arrival||!inside(a)||a.t>=-4||a.t< -50||a.h<110||a.w>60||run.steps<10||
        !axes.some(z=>!z.v&&abs(z.k)<2&&z.a<a.l&&z.b>a.r))return;
      const [p,r,t,u]=q,dy=local(u).y-local(p).y;
      if(dy<100)return;
      const skip=Math.ceil((3-a.t)*run.steps/dy),f=skip/run.steps;
      if(f>.3)return;
      const move=(p:Point,d:Point)=>({x:p.x+(d.x-p.x)*f,y:p.y+(d.y-p.y)*f});
      stairs[i]=[move(p,u),move(r,t),t,u];
      runs![i]={...run,steps:run.steps-skip};
    });
  }
  return wingFloors.length?{...n,wingFloors,guestWallView:[...walls.map(a=>edits.get(a)??a),...extra],
    headboardBackings:n.headboardBackings?.flatMap(q=>pads.get(q)??[q]),stairs,stairRuns:runs}:n;
}
