import {wingRecesses} from './volume-wing-recesses';
import {terraceFrame} from './volume-terrace-frame';
import {fitSofaBack} from './volume-sofa-backing';
import {fitArrival,fitPier} from './volume-raster-anchors';
import {insetDetails} from './volume-inset-details';
import {guestReturns} from './volume-guest-returns';
import {stairBay} from './volume-stair-bay';
import {deluxeDetails} from './volume-deluxe-details';
import {suiteDetails} from './volume-suite-details';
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
function panels(w:number,h:number,bars:Bar[],seeds:Seed[],rect:Rect,checkReturns:boolean){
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
    const use=new Set<Finish>();
    const add=(j:number)=>{if(!cells[j]){cells[j]='void';queue.push(j);}};
    for(let n=0;n<queue.length;n++){
      const j=queue[n],u=j%cols,v=Math.floor(j/cols),cx=(x[u]+x[u+1])/2,cy=(y[v]+y[v+1])/2;
      for(const s of seeds)if(s.x>=x[u]&&s.x<x[u+1]&&s.y>=y[v]&&s.y<y[v+1])use.add(s.finish);
      if(u&&!closed(true,x[u],cy))add(j-1);
      if(u+1<cols&&!closed(true,x[u+1],cy))add(j+1);
      if(v&&!closed(false,y[v],cx))add(j-cols);
      if(v+1<rows&&!closed(false,y[v+1],cx))add(j+cols);
    }
    if(use.has('bath')&&use.has('bedroom'))return [];
    // A hollow L-shaped lining can have a large bounding box. Check
    // the connected cells for usable space, excluding the narrow strip
    // outside a long side wall. Do not mask seeded floor finishes.
    const hidden=new Set<number>();
    let usable=false;
    if(!use.size){
      const size=checkReturns&&queue.some(j=>j%cols===0||j%cols===cols-1)?25:20;
      const us=queue.map(j=>j%cols),vs=queue.map(j=>Math.floor(j/cols));
      if(!checkReturns)usable=x[max(...us)+1]-x[min(...us)]>20&&y[max(...vs)+1]-y[min(...vs)]>20;
      const region=new Set(queue);
      for(const j of queue){
        const u=j%cols,v=Math.floor(j/cols),mid=(y[v]+y[v+1])/2;
        if(checkReturns&&bars.some(s=>s.v&&s.b-s.a>36&&mid>=s.a&&mid<=s.b&&
          ((s.k>7&&s.k<20&&x[u+1]<=s.k+1)||(s.k>w-20&&s.k<w-7&&x[u]>=s.k-1))))hidden.add(j);
      }
      for(const j of queue){
        const u=j%cols,v=Math.floor(j/cols);
        if(hidden.has(j)||x[u]+size>w||y[v]+size>h)continue;
        let clear=true;
        for(let r=v;r<rows&&y[r]<y[v]+size&&clear;r++)for(let c=u;c<cols&&x[c]<x[u]+size;c++){
          if(!region.has(r*cols+c)||hidden.has(r*cols+c)){clear=false;break;}
        }
        if(clear){usable=true;break;}
      }
    }
    const finish=use.has('bath')?'bath':use.has('bedroom')?'bedroom':use.has('closet')?'closet':
      usable?'living':'void';
    for(const j of queue)cells[j]=hidden.has(j)?'void':finish;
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
  for(const set of [rings,decks,beds,baths,wardrobes,n.basins,n.toilets,n.headboardBackings,n.stairs,n.nightstands,n.consoles,n.sofas,n.rugs])
    if(set&&(set.length>100||set.some(q=>q.length!==4||!q.every(valid))))return n;
  const frames:(Parameters<typeof suiteDetails>[1]&Parameters<typeof deluxeDetails>[1])[]=[];
  const wingFloors:NonNullable<VolumeLevel['wingFloors']>=[];
  const edits=new Map<Wall,Wall>(),extra:Wall[]=[],pads=new Map<Point[],Point[][]>();
  const posts=[...n.posts??[]];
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
    const add:Bar[]=[],thickness=new Map<Wall,number>();
    for(const gap of (n.slidingAccess??[]).map(trace)){
      if(!gap.v||gap.k<0||gap.k>w||gap.a<0||gap.b>h||!wet.some(q=>abs(q.r-gap.k)<15&&abs(q.y-gap.a)<30))continue;
      const end=axes.find(a=>!a.v&&a.k-gap.b>15&&a.k-gap.b<45&&gap.k>=a.a-2&&gap.k<=a.b+2);
      if(!end||axes.some(a=>a.v&&abs(a.k-gap.k)<4&&a.a<end.k&&a.b>gap.b))continue;
      let hits=0;
      for(let j=0;j<20;j++)if([-2,-1,0,1,2].some(x=>ink(gap.k+x,gap.b+j*(end.k-gap.b)/20)))hits++;
      if(hits>=16)add.push({...gap,a:gap.b,b:end.k});
    }
    // A wide suite can have an inner face behind the bed and a line
    // of square piers aligned to the page rather than the suite.
    const suite=seeds(n.toilets,'bath').length>1&&storage.length>=2&&dry.length===1;
    let back=0;
    const transverse=axes.find(z=>!z.v&&z.a>8&&z.a<19&&z.k<dry[0].t&&z.k>h*.38&&z.b-z.a>38);
    if(suite&&transverse&&dry[0].l<25){
      const cross=transverse,cap=axes.find(z=>!z.v&&z.a<4&&z.b>cross.a&&z.k<cross.k-45&&z.k>h*.13);
      if(cap&&!axes.some(z=>z.v&&abs(z.k-cross.a)<5&&z.b-z.a>70)&&
        !cuts.some(z=>z.v&&abs(z.k-cross.a)<6&&z.a<h&&z.b>cap.k)){
        const axis=cross.a,end=h-16;
        const support=(l:number,t:number,r:number,b:number)=>{
          let hits=0;
          for(let j=0;j<32;j++){
            const x=l+(r-l)*(j+.5)/32,y=t+(b-t)*(j+.5)/32;
            if([-3,-2,-1,0,1,2,3].some(d=>l===r?ink(x+d,y):ink(x,y+d)))hits++;
          }
          return hits;
        };
        if(support(axis,cap.k,axis,cross.k)>=26&&support(axis,cross.k,axis,end)>=26&&support(0,end,axis,end)>=26){
          add.push({v:true,k:axis,a:cap.k,b:end},{v:false,k:end,a:0,b:axis});
          back=axis;
        }
      }
    }
    const piers=suitePiers(sheet,outline,scale,local,h,inside);
    if(suite&&back&&transverse){
      for(const [i,post] of piers.entries()){
        const p=box([post.a,post.b]);
        // Limit the correction to the corner support beside the end return.
        const end=h-16;
        if(p.x>0&&p.x<back&&p.y>transverse.k&&p.y<end&&end-p.y<2*p.w)
          piers[i]=fitPier(sheet,post);
      }
    }
    if(suite&&piers.length){
      // A paired cross-line above a service pier bounds the wet recess.
      for(const post of piers){
        const p=box([post.a,post.b]);
        const l=axes.find(a=>a.v&&p.x-a.k>28&&p.x-a.k<60&&a.a<p.y-30&&a.b>p.y);
        const r=axes.find(a=>a.v&&a.k-p.x>12&&a.k-p.x<35&&a.a<p.y-30&&a.b>p.y);
        if(!l||!r||!wet.some(q=>q.x>l.k&&q.x<r.k&&q.b<p.y)||
          !axes.some(a=>!a.v&&a.k>p.y&&a.k<p.y+17&&a.a<p.x&&a.b>p.x))continue;
        const y=p.y-7;
        if(cuts.some(a=>a.v?abs(a.k-p.x)<60&&a.a<y+3&&a.b>y-3:a.a<r.k&&a.b>l.k&&abs(a.k-y)<5))continue;
        let hits=0;
        for(let j=1;j<=24;j++){
          const x=l.k+j*(r.k-l.k)/25;
          if([-2,-1,0,1,2].some(d=>ink(x,y+d)))hits++;
        }
        if(hits>=20&&!axes.some(a=>!a.v&&abs(a.k-y)<4&&a.a<p.x&&a.b>p.x))
          add.push({v:false,k:y,a:l.k,b:r.k});
      }
    }
    for(const a of axes){
      // A wall that crosses the outside edge must finish at the perimeter.
      if(a.v&&a.a< -3&&a.a> -14&&axes.some(z=>!z.v&&abs(z.k)<1&&z.a<a.k&&z.b>a.k))a.a=0;
      // Preserve the recess in the partition beside a bathroom door.
      if(!a.v||a.b-a.a<6||a.b-a.a>19)continue;
      const jamb=cuts.some(z=>z.v&&abs(z.k-a.k)<3&&abs(z.a-a.b)<3);
      const opposite=suite&&axes.some(z=>z.v&&abs(z.k-a.k)<3&&z.a-a.b>16&&z.a-a.b<34&&z.b-z.a>65);
      if(!jamb&&!opposite)continue;
      const left=axes.find(z=>!z.v&&abs(z.k-a.a)<5&&a.k-z.b>8&&a.k-z.b<21);
      if(!left||!axes.some(z=>!z.v&&abs(z.k-a.a)<5&&abs(z.a-a.k)<5))continue;
      const x=left.b-1,y=a.b-2;
      if(cuts.some(z=>!z.v&&z.k>=left.k-2&&z.k<=y+2&&z.b>x&&z.a<a.k))continue;
      const printed=(p:number,q:number)=>[-2,-1,0,1,2].some(d=>ink(p+d,q)||ink(p,q+d));
      let hits=0;
      for(let j=1;j<=10;j++){
        if(printed(x,left.k+(y-left.k)*j/11))hits++;
        if(printed(x+(a.k-x)*j/11,y))hits++;
      }
      if(hits>=17||(suite&&hits>=11&&dry[0].x<a.k&&(opposite||piers.length>=3)))add.push({v:true,k:x,a:left.k,b:y},{v:false,k:y,a:x,b:a.k});
    }
    // When the small jamb is fragmented, find the offset from its two
    // shoulders instead. Require a second parallel trace behind it, a
    // facing partition across the doorway and ink on BOTH return legs.
    if(suite)for(const right of axes){
      if(right.v||right.b-right.a<28||right.a<w*.38||right.a>w*.64||right.k<h*.31||right.k>h*.64)continue;
      const left=axes.find(z=>!z.v&&abs(z.k-right.k)<9&&right.a-z.b>6&&right.a-z.b<24&&z.b-z.a>10);
      if(!left||![...add,...axes].some(z=>!z.v&&z.a<=left.b&&z.b>=right.a&&right.k-z.k>9&&right.k-z.k<30))continue;
      const head=axes.find(a=>a.v&&abs(a.k-right.a)<6&&a.a-right.k>23&&a.a-right.k<52&&a.b-a.a>60);
      if(!head)continue;
      const x=left.b-1,u=head.k;
      if(u-x<7||u-x>23||cuts.some(z=>!z.v&&abs(z.k-right.k)<12&&z.b>x&&z.a<u)||
        [...add,...axes].some(a=>!a.v&&a.k>right.k+4&&a.k<right.k+18&&a.a<=x+2&&a.b>=u-2))continue;
      const door=cuts.find(z=>z.v&&abs(z.k-u)<5&&abs(z.b-head.a)<6);
      const end=min(right.k+11,door?door.a-1:head.a-20);
      if(end<=left.k+3||end<right.k+5)continue;
      let down=0,across=0;
      for(let j=1;j<=12;j++){
        if([-3,-2,-1,0,1,2,3].some(d=>ink(x+d,left.k+(end-left.k)*j/13)))down++;
        if([-3,-2,-1,0,1,2,3].some(d=>ink(x+(u-x)*j/13,end+d)))across++;
      }
      if(down<8||across<8)continue;
      const stub=axes.find(z=>z.v&&abs(z.k-u)<5&&abs(z.a-right.k)<8&&abs(z.b-end)<8);
      const k=stub?.k??u;
      right.a=k;
      if(stub){stub.a=right.k;stub.b=max(stub.b,end);}
      else add.push({v:true,k,a:right.k,b:end});
      add.push({v:true,k:x,a:left.k,b:end},{v:false,k:end,a:x,b:k});
    }
    // In a standard room the lining often stops at the near edge of a
    // square pier. Recover the short return on its far edge before
    // partitioning floors or fitting any furniture to the lining.
    if(!suite&&piers.length){
      const supports=posts.concat(piers).map(q=>box([q.a,q.b])).filter(inside);
      const blocked=(v:boolean,k:number,a:number,b:number)=>cuts.some(z=>z.v===v&&abs(z.k-k)<5&&z.a<b-1&&z.b>a+1);
      const coverage=(v:boolean,k:number,a:number,b:number,tol=1)=>{
        let hits=0;
        for(let i=0;i<16;i++){
          const u=a+(b-a)*(i+.5)/16;
          for(let d=-tol;d<=tol;d++)if(v?ink(k+d,u):ink(u,k+d)){hits++;break;}
        }
        return hits;
      };
      for(const z of axes){
        if(!z.v||z.b-z.a<28||min(z.k,w-z.k)<8||min(z.k,w-z.k)>21)continue;
        const outer=z.k<w/2?0:w,l=min(z.k,outer),r=max(z.k,outer);
        const post=supports.find(q=>q.x>l-2&&q.x<r+2&&abs(q.y-z.b)<12&&h-q.y>12&&h-q.y<35);
        if(post&&!axes.some(q=>!q.v&&abs(q.k-z.b)<5&&q.a<r-2&&q.b>l+2)){
          const end=post.y+7;
          if(end>z.b&&end<h-5&&!blocked(true,z.k,z.b,end)&&!blocked(false,end,l,r)&&
            coverage(false,end,l,r,2)>=11&&coverage(true,z.k,z.b,end,2)>=11){
            z.b=end;
            add.push({v:false,k:end,a:l,b:r});
          }
        }
        // Keep the outside strip separate where a short jamb was
        // interrupted by the upper pier or by a printed hatch.
        if(z.a>10&&z.a<36&&supports.some(q=>q.x>=l-2&&q.x<=r+2&&abs(q.y-z.a)<11)&&
          !blocked(true,z.k,0,z.a)&&coverage(true,z.k,0,z.a,2)>=12)z.a=0;
      }
      // The stair recess has two printed faces, joined by a short
      // solid return against the vanity. Keep the offset at the foot.
      for(const flight of (stairs??[]).map(box).filter(inside)){
        if(flight.l<10||flight.l>20||flight.h<105||flight.w<28||flight.w>56)continue;
        const foot=axes.find(z=>!z.v&&z.a<10&&abs(z.k-flight.b)<5&&z.b-flight.r>2&&z.b-flight.r<8);
        if(!foot)continue;
        const end=axes.find(z=>z.v&&abs(z.k-foot.b)<1&&abs(z.b-foot.k)<1&&z.b-z.a>10&&z.b-z.a<28);
        if(!end)continue;
        const back=axes.find(z=>z.v&&z.k-end.k>4&&z.k-end.k<9&&abs(z.a-end.a)<1&&z.b>foot.k+30);
        const spine=axes.find(z=>z.v&&z.k>end.k&&back&&z.k<back.k&&abs(z.b-end.a)<1&&z.a<flight.t);
        if(!back||!spine||!storage.some(q=>abs(q.b-end.a)<4&&abs(q.l-spine.k)<5)||
          !seeds(n.basins,'bath').some(q=>q.x>back.k&&q.x<back.k+20&&q.y>back.a&&q.y<back.b)||
          cuts.some(z=>z.v?z.k>=end.k-2&&z.k<=back.k+2&&z.a<foot.k&&z.b>end.a:
            z.k>=end.a&&z.k<=foot.k&&z.b>end.k&&z.a<back.k)||
          coverage(true,end.k,end.a,end.b,2)<12||coverage(true,back.k,end.a,end.b,2)<12||
          coverage(false,foot.k,end.k,back.k,2)<10)continue;
        const width=back.k-end.k;
        const join=axes.find(z=>!z.v&&abs(z.k-end.a)<1&&abs(z.a-end.k)<1&&z.b>back.k);
        if(join)join.a=spine.k;
        foot.b=back.k;
        back.a=foot.k;
        end.k=(end.k+back.k)/2;
        thickness.set(end.wall,(width+2)*scale);
        // Trace the inner lining from the square pier, stopping at
        // the cross wall. The strip behind it is not walkable floor.
        const pier=supports.find(q=>q.l<1&&q.r>7&&q.r<flight.l-1&&abs(q.y-flight.t)<12);
        if(!pier||axes.some(z=>z.v&&abs(z.k-pier.r)<4&&z.a<foot.k&&z.b>flight.t))continue;
        const k=pier.r-1;
        if(!blocked(true,k,0,foot.k)&&coverage(true,k,0,foot.k,2)>=14&&
          coverage(false,0,0,k,3)>=12&&!blocked(false,0,0,k))
          add.push({v:true,k,a:0,b:foot.k},{v:false,k:0,a:0,b:k});
      }
      // A section through a pier may leave a gap between a door and
      // its jamb. Only close that gap on the solid, printed side.
      for(const d of cuts){
        if(!d.v||d.a<14||d.a>32||d.b-d.a<21)continue;
        const jamb=axes.find(z=>z.v&&abs(z.k-d.k)<3&&z.a<3&&z.b<d.a-3&&z.b>d.a-16);
        if(jamb&&supports.some(q=>abs(q.x-d.k)<10&&abs(q.y-d.a)<11)&&
          !blocked(true,jamb.k,jamb.b,d.a)&&coverage(true,jamb.k,jamb.b,d.a,2)>=13)jamb.b=d.a;
      }
      // Consecutive runs on the same axis sometimes both extend into
      // the junction. Trim their common part without filling any opening.
      for(const z of axes){
        if(!z.v||z.b-z.a<80)continue;
        const next=axes.find(a=>a.v&&abs(a.k-z.k)<.6&&a.a<z.b-2&&a.a>z.b-13&&a.b>z.b+30);
        if(next)z.b=next.a;
      }
      for(const z of axes){
        if(z.v||z.b-z.a<34||z.k<h*.52||z.k>h*.87)continue;
        if(z.a>3&&z.a<12&&!blocked(false,z.k,0,z.a)&&coverage(false,z.k,0,z.a,2)>=12)z.a=0;
        if(z.b<w-3&&z.b>w-12&&!blocked(false,z.k,z.b,w)&&coverage(false,z.k,z.b,w,2)>=12)z.b=w;
      }
    }
    // A screen by the short side of a tub belongs to the wet room.
    const showers:Seed[]=[];
    for(const track of n.panelTracks??[]){
      const q=trace(track);
      if(!q.v||q.b-q.a<48||!wet.some(t=>abs(t.r-q.k)<16&&t.y>q.a&&t.y<q.b))continue;
      const other=axes.find(z=>z.v&&z.k-q.k>25&&z.k-q.k<48&&abs(z.a-q.a)<5&&abs(z.b-q.b)<5);
      if(other)showers.push({x:(other.k+q.k)/2,y:(q.a+q.b)/2,finish:'bath'});
    }
    const patches=panels(w,h,[...axes,...cuts,...add],[...dry,...wet,...showers,...storage,...seeds(n.toilets,'bath'),...seeds(n.basins,'bath')],rect,!suite&&piers.length>0);
    if(!patches.length||patches.length>119)continue;
    patches.push({points:[deck[0],deck[3],deck[2],deck[1]],finish:'terrace',localGrid:true,printed:true});
    for(const post of piers)if(!posts.some(t=>hypot(post.a.x+post.b.x-t.a.x-t.b.x,(post.a.y+post.b.y-t.a.y-t.b.y)*aspect)<scale*18))posts.push(post);
    const faint=(x:number,y:number)=>{
      const p=P(x,y),z=sheet.pixels[Math.floor(p.y*sheet.height/100)*sheet.width+Math.floor(p.x*sheet.width/100)];
      return z!==undefined&&(z&255)+(z>>8&255)+(z>>16&255)<746;
    };
    frames.push({local,P,inside,ink,scale,faint});
    wingFloors.push({outline,patches});
    for(const a of axes){
      const q=box([a.wall.a,a.wall.b]);
      if(min(q.w,q.h)<3&&a.b-a.a>1)edits.set(a.wall,{...a.wall,...segment(a),...(thickness.has(a.wall)?{widthPct:thickness.get(a.wall)}:{})});
      else if(a.v&&a.a===0&&q.t< -3&&q.b>0){
        // A stair cheek may be skew to the suite. Trim on its own axis.
        const first=local(a.wall.a).y<0;
        const top=local(first?a.wall.a:a.wall.b),foot=local(first?a.wall.b:a.wall.a);
        edits.set(a.wall,{...a.wall,[first?'a':'b']:P(top.x-top.y*(foot.x-top.x)/(foot.y-top.y),0)});
      }
    }
    for(const a of add)extra.push({...segment(a),widthPct:scale*2});
    for(const q of n.headboardBackings??[]){
      const a=box(q);
      if(!inside(a)||a.w>22||a.h<85)continue;
      const parts:Point[][]=[];
      for(const bed of beds.filter(near)){
        const [p,r]=bed,[u,v]=[local(p),local(r)];
        if(abs(u.x-v.x)>2||min(u.y,v.y)<a.t-3||max(u.y,v.y)>a.b+3||u.x<a.l-3||u.x>a.r+3)continue;
        const edge=box(bed).x>a.x?max(a.l,back):a.r;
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
      stairs[i]=fitArrival(sheet,[move(p,u),move(r,t),t,u],run.steps-skip);
      runs![i]={...run,steps:run.steps-skip};
    });
  }
  // A detached short mark in the curtain zone is not a wall.
  const fittedWalls=walls.map(a=>edits.get(a)??a).filter(wall=>{
    for(const {local,inside} of frames){
      const a=local(wall.a),b=local(wall.b);
      if(!inside(a)||!inside(b)||abs(a.y-b.y)>1||hypot(a.x-b.x,a.y-b.y)>3||a.x>12||a.y<300)continue;
      if(!sliders.some(s=>{const c=local(s.a),d=local(s.b);return min(abs(c.x-a.x),abs(d.x-a.x))<5&&
        min(c.y,d.y)>a.y+4&&max(c.y,d.y)<a.y+12;}))continue;
      const touches=(p:Point)=>{const u=local(p);return hypot(u.x-a.x,u.y-a.y)<4||hypot(u.x-b.x,u.y-b.y)<4;};
      if(!walls.some(z=>z.a!==wall.a&&abs(local(z.a).y-local(z.b).y)>4&&(touches(z.a)||touches(z.b))))return false;
    }
    return true;
  });
  const result:VolumeLevel=wingFloors.length?{...n,wingFloors,posts,guestWallView:[...fittedWalls,...extra],
    headboardBackings:n.headboardBackings?.flatMap(q=>pads.get(q)??[q]),stairs,stairRuns:runs}:n;
  const fitted=frames.reduce(insetDetails,frames.reduce(guestReturns,frames.reduce(stairBay,frames.reduce(deluxeDetails,frames.reduce(suiteDetails,result)))));
  const seated=frames.reduce(wingRecesses,frames.reduce(fitSofaBack,fitted));
  // Extend the interior frame to the outside of its own deck.
  return frames.reduce((level,f)=>terraceFrame(level,{...f,
    inside:p=>p.y<=400&&p.y>=0&&f.inside({x:p.x,y:0})}),seated);
}

// A square requires a dark rim on all four sides and an intermediate
// fill. Dimensions come from the depth of the detached footprint.
function suitePiers(sheet:SheetPixels,outline:Point[],scale:number,local:(p:Point)=>Point,h:number,inside:(p:Point)=>boolean){
  const {pixels,width:w,height:d}=sheet;
  const r=Math.round(6.5*scale*w/100),q=bounds(outline);
  const out:{a:Point;b:Point;square:true}[]=[];
  if(r<4||r>8||q.w*w/100*q.h*d/100>200000)return out;
  const tone=(x:number,y:number)=>{
    const z=pixels[y*w+x];return ((z&255)+(z>>8&255)+(z>>16&255))/3;
  };
  const page=(x:number,y:number)=>({x:(x+.5)*100/w,y:(y+.5)*100/d});
  for(let y=max(r+2,Math.floor(q.t*d/100));y<=min(d-r-3,q.b*d/100);y++)
    for(let x=max(r+2,Math.floor(q.l*w/100));x<=min(w-r-3,q.r*w/100);x++){
      if(tone(x,y)>160||tone(x+2,y+2)>169||tone(x-2,y-2)>169)continue;
      const p=local(page(x,y));
      if(!inside(p)||p.y>=h-6||out.some(z=>abs(z.a.x*w/100+r-x)<r*2&&abs(z.a.y*d/100-y)<r*2))continue;
      let solid=0,light=0,rim=0;
      for(let i=2-r;i<=r-2;i++)for(let j=2-r;j<=r-2;j++){
        const c=tone(x+i,y+j);if(c>=85&&c<=157)solid++;if(c>175)light++;
      }
      if(light>1||solid<(2*r-3)**2*.54)continue;
      for(const dir of [-1,1]){
        let a=0,b=0;
        for(let j=2-r;j<=r-2;j++){
          if(min(tone(x+j,y+dir*r),tone(x+j,y+dir*(r-1)))<90)a++;
          if(min(tone(x+dir*r,y+j),tone(x+dir*(r-1),y+j))<90)b++;
        }
        if(min(a,b)>=(2*r-3)*.65)rim++;
      }
      if(rim===2)out.push({a:page(x-r,y),b:page(x+r,y),square:true});
      if(out.length>20)return [];
    }
  return out;
}
