import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
const valid=(p:Point)=>p.x>0&&p.x<100&&p.y>0&&p.y<100;
function recessGroup(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  if(level.purpose||!level.consoles?.length||level.consoles.length>32||!level.structuralWalls?.length||!level.footprints?.length||!level.beds?.length||scale<.75||scale>1.2||w*h!==pixels.length)return level;
  const consoles=[...level.consoles],walls=[...level.structuralWalls],passages=[...level.passages??[]],wardrobes=[...level.wardrobes??[]],posts=[...level.posts??[]];
  const fixed=[...level.doors??[],...level.passages??[],...level.sliders??[],...level.openings??[],...level.slidingAccess??[]];
  const all=[...level.consoles,...level.beds,...wardrobes,...level.baths??[],...level.basins??[],...level.fittings?.map(f=>f.ring)??[]];
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const inRing=(p:Point,r:Point[])=>r.reduce((v,a,i)=>{const b=r[(i+1)%r.length];return v!==((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y));},false);
  for(const quad of level.consoles){
    if(quad.length!==4)continue;
    for(const dir of [1,-1]){
      const [front,back,other]=dir>0?[quad[0],quad[3],quad[2]]:[quad[1],quad[2],quad[3]];
      const a=px(front),b=px(back),c=px(other),depth=Math.hypot(a.x-b.x,a.y-b.y),len=Math.hypot(b.x-c.x,b.y-c.y);
      if(depth<6||depth>14||len<40||len>120)continue;
      const ux=(a.x-b.x)/depth,uy=(a.y-b.y)/depth,vx=(b.x-c.x)/len,vy=(b.y-c.y)/len;
      if(Math.abs(ux*vx+uy*vy)>.03)continue;
      const grid=(u:number,v:number)=>({x:b.x+u*ux+v*vx,y:b.y+u*uy+v*vy});
      const point=(u:number,v:number)=>{const p=grid(u,v);return {x:p.x*scale*100/w,y:p.y*scale*100/h};};
      const tone=(u:number,v:number)=>{const p=grid(u,v),i=Math.round(p.x*scale),j=Math.round(p.y*scale);if(i<0||j<0||i>=w||j>=h)return 255;const c=pixels[i+j*w];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;};
      const local=(p:Point)=>{const e=px(p),x=e.x-b.x,y=e.y-b.y;return {x:x*ux+y*uy,y:x*vx+y*vy};};
      const cross=(u:number,v:number,lo:number,hi:number)=>{let hit=0;for(let t=lo;t<=hi;t++)if(Math.min(tone(t,v-1),tone(t,v),tone(t,v+1))<120)hit++;return hit/(hi-lo+1);};
      const along=(u:number,a:number,b:number)=>{let hit=0;for(let v=a;v<=b;v++)if(Math.min(tone(u-1,v),tone(u,v),tone(u+1,v))<125)hit++;return hit/(b-a+1);};
      const white=(l:number,r:number,a:number,b:number)=>{let hit=0,n=0;for(let v=a+3;v<b-2;v++)for(let u=l+3;u<r-2;u++){if(tone(u,v)>213)hit++;n++;}return n?hit/n:0;};
      // A grey column at the end of the hatched fixed furniture must
      // precede the recess. Require a solid grey field, not just outlines.
      let grey=0;
      for(let v=-1;v<15;v++)for(let u=-1;u<depth+7;u++){const g=tone(u,v);if(g>=65&&g<=175)grey++;}
      if(grey<45)continue;
      let best:{lo:number;hi:number;a:number;b:number;c:number;score:number}|undefined;
      for(let lo=-3;lo<=4;lo++)for(let hi=lo+11;hi<=lo+19&&hi<=25;hi++){
        const rows=[];for(let v=15;v<=90;v++)if(cross(0,v,lo+1,hi-1)>=.83)rows.push(v);
        for(const i of rows){if(i>48)break;
          for(const j of rows){if(j-i<12||j-i>23)continue;
            for(const k of rows){if(k-j<12||k-j>23||Math.abs(j-i-(k-j))>5)continue;
              const a=white(lo,hi,i,j),b=white(lo,hi,j,k);
              if(a<.88||b<.88||along(lo,i,k)<.85||along(hi,i,k)<.85)continue;
              let tail=0;for(let y=k+3;y<k+20;y++)for(let x=lo+2;x<hi-1;x++){const g=tone(x,y);if(g>=65&&g<=175)tail++;}
              if(tail<32)continue;
              const score=a+b+along(lo,i,k)+along(hi,i,k)+.015*(hi-lo)-.008*Math.abs(j-i-(k-j));
              if(!best||score>best.score)best={lo,hi,a:i,b:j,c:k,score};
            }
          }
        }
      }
      if(!best)continue;
      const {lo,hi,a:i,b:j,c:k}=best;
      const ring=(a:number,b:number)=>[point(hi-1,a),point(hi-1,b),point(lo+1,b),point(lo+1,a)];
      const boxes=[ring(i,j),ring(j,k)];
      if(boxes.some(q=>!q.every(p=>valid(p)&&level.footprints!.reduce((v,r)=>v!==inRing(p,r),false))))continue;
      const occupied=(s:Point[])=>{
        const pts=s.map(local),xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
        return Math.max(...xs)>lo+2&&Math.min(...xs)<hi-2&&Math.max(...ys)>i+2&&Math.min(...ys)<k-2;
      };
      if([...all,...wardrobes].some(occupied)||[...fixed,...walls].some(s=>occupied([s.a,s.b])))continue;
      const postStart=posts.length;
      let bestFace=0;
      for(let u=Math.round(depth)-2;u<=Math.round(depth)+6;u++)bestFace=Math.max(bestFace,along(u,12,i-4));
      const hasFace=i>22&&bestFace>.91;
      // Only a compact uniform fill surrounded by ink counts as a pier.
      function pier(a:number,b:number){
        let pick:{x:number;y:number;size:number;score:number}|undefined;
        for(let x=lo-2;x<hi-4;x++)for(let y=a;y<=b;y++)for(let d=7;d<=12;d++){
          let n=0,m=0;
          for(let u=x+2;u<x+d-1;u++)for(let v=y+2;v<y+d-1;v++){const t=tone(u,v);if(t>=65&&t<=175)n++;m++;}
          if(!m||n/m<.82||Math.min(cross(0,y,x,x+d),cross(0,y+d,x,x+d),along(x,y,y+d),along(x+d,y,y+d))<.75)continue;
          const score=n/m+d*.03;if(!pick||score>pick.score)pick={x,y,size:d,score};
        }
        if(!pick)return;
        const {x,y,size}=pick;
        const p=point(x,y+size/2),q=point(x+size,y+size/2);
        if(valid(p)&&valid(q)&&!fixed.some(s=>occupied([s.a,s.b]))&&!posts.some(s=>Math.hypot(s.a.x-p.x,s.a.y-p.y)<.3))posts.push({a:p,b:q,square:true});
      }
      pier(-3,6);pier(k+2,k+13);
      // A missed swing at the end of the run: independently read the
      // leaf and the quarter-circle from the PDF, anchored to the lower jamb.
      const existing=[...level.doors??[],...passages];
      const near=existing.some(s=>{const [a,b]=[local(s.a),local(s.b)];return Math.abs(a.x-lo)<11&&Math.abs(b.x-lo)<11&&Math.min(a.y,b.y)>k+8&&Math.min(a.y,b.y)<k+30;});
      if(!near){
        let door:{u:number;v:number;radius:number;score:number}|undefined;
        for(const wall of walls){
          const [a,b]=[local(wall.a),local(wall.b)].sort((a,b)=>a.y-b.y);
          if(a.x<lo-10||a.x>lo+3||a.y<k+35||a.y>k+64||b.y-a.y<20||Math.abs(b.x-a.x)>5)continue;
          for(let u=Math.round(a.x)-2;u<=Math.round(a.x)+2;u++)for(let v=Math.round(a.y)-5;v<=Math.round(a.y)+1;v++)for(let radius=18;radius<=27;radius++){
            if(v-radius<k+12||v-radius>k+28)continue;
            let leaf=0;
            for(let t=3;t<radius-1;t++)if(Math.min(tone(u+t,v-1),tone(u+t,v),tone(u+t,v+1))<172)leaf++;
            if(leaf/(radius-4)<.79)continue;
            let arc=0,bands=0;
            for(let z=1;z<=16;z++){
              const angle=z*Math.PI/34;
              const hit=Math.min(...[-1,0,1].map(d=>tone(u+(radius+d)*Math.sin(angle),v-(radius+d)*Math.cos(angle))));
              if(hit<175){arc++;bands|=1<<Math.floor((z-1)/4);}
            }
            if(arc<13||bands!==15)continue;
            const score=arc+leaf/(radius-4)*9-Math.abs(a.x-u)*.3-Math.abs(a.y-v)*.1;
            if(!door||score>door.score)door={u,v,radius,score};
          }
        }
        if(door){
          const {u,v,radius}=door,a=point(u,v-radius),b=point(u,v);
          if([a,b].every(p=>valid(p)&&level.footprints!.reduce((v,r)=>v!==inRing(p,r),false))&&
            ![...level.openings??[],...level.sliders??[]].some(s=>{
              const [p,q]=[local(s.a),local(s.b)];return Math.abs(p.x-u)<4&&Math.abs(q.x-u)<4&&Math.min(p.y,q.y)<v&&Math.max(p.y,q.y)>v-radius;
            })){
            // Remove only the part of parallel ink inside that certified span.
            for(let wi=walls.length-1;wi>=0;wi--){
              const s=walls[wi],[p,q]=[local(s.a),local(s.b)].sort((a,b)=>a.y-b.y);
              if(Math.max(p.y,v-radius)>=Math.min(q.y,v)||Math.abs(q.x-p.x)>.15*(q.y-p.y))continue;
              const at=(y:number)=>p.x+(q.x-p.x)*(y-p.y)/(q.y-p.y);
              if(Math.abs(at(Math.max(p.y,v-radius))-u)>4||Math.abs(at(Math.min(q.y,v))-u)>4)continue;
              walls.splice(wi,1);
              if(p.y<v-radius-1)walls.push({...s,a:point(p.x,p.y),b:point(at(v-radius),v-radius)});
              if(q.y>v+1){
                const duplicate=walls.some(t=>{
                  const [r,h]=[local(t.a),local(t.b)].sort((a,b)=>a.y-b.y);
                  if(h.y-r.y<12||Math.abs(h.x-r.x)>3||Math.min(h.y,q.y)-Math.max(r.y,v)<.75*(q.y-v))return false;
                  const x=(y:number)=>r.x+(h.x-r.x)*(y-r.y)/(h.y-r.y);
                  return Math.abs(x(v)-at(v))<4.2&&Math.abs(x(q.y)-q.x)<4.2;
                });
                if(!duplicate)walls.push({...s,a:point(at(v),v),b:point(q.x,q.y)});
              }
            }
            passages.push({a,b});
          }
        }
      }
      // Never create a free-standing return from a single crosspiece.
      // If the outline lacks evidence, keep only the confirmed cabinets
      // and the independent door swing, and leave the wall intact.
      const piers=posts.splice(postStart);
      wardrobes.push(...boxes);
      // Work in the supporting wall's frame. On broad strips of printed
      // ink a single thin centreline can leave built-ins floating in front
      // of the wall. Keep its outer edge and measure each interior face.
      if(piers.length!==2||!hasFace)continue;
      const supports=walls.filter(s=>{
        const [p,q]=[local(s.a),local(s.b)].sort((a,b)=>a.y-b.y);
        return !s.widthPct&&p.y<=-len+1&&q.y>=k-1&&q.y<=k+17&&
          Math.abs(q.x-p.x)<.025*(q.y-p.y)&&[p,q].every(t=>t.x<=-2&&t.x>=-10);
      });
      if(supports.length!==1)continue;
      const support=supports[0],start=local(support.a).y<local(support.b).y?support.a:support.b;
      const end=start===support.a?support.b:support.a;
      const s=local(start),t=local(end),slope=(t.x-s.x)/(t.y-s.y),axis=s.x-s.y*slope;
      const factor=Math.hypot(1,slope);
      // u measures distance into the room, v follows the printed wall.
      const fit=(u:number,v:number)=>point(axis+(u+v*slope)/factor,(v-u*slope)/factor);
      const coord=(p:Point)=>{const a=local(p);return {u:(a.x-axis-a.y*slope)/factor,v:(a.y+(a.x-axis)*slope)/factor};};
      const dark=(u:number,v:number)=>tone(axis+(u+v*slope)/factor,(v-u*slope)/factor)<164;
      const ink=(u:number,a:number,b:number)=>{
        let n=0,total=0;
        for(let v=Math.ceil(a);v<=Math.floor(b);v++){if(dark(u,v))n++;total++;}
        return n/Math.max(1,total);
      };
      const thickness=(a:number,b:number)=>{
        let u=0;
        while(u<9&&ink(u,a,b)>.76)u++;
        return u-.5;
      };
      const top=thickness(-len+4,-4),mid=thickness(13,i-6),lower=thickness(i+3,k-3);
      if(top<3||mid<.5||mid>4||lower<3||top>8||lower>8)continue;
      const [high,low]=piers.map(r=>{
        const a=coord(r.a),b=coord(r.b);
        return {u:Math.min(a.u,b.u),v:(a.v+b.v)*.5,size:Math.abs(a.u-b.u)};
      });
      const step=high.v-high.size/2, bottom=low.v+low.size/2,ledge=low.v-low.size/2;
      if(Math.abs(step)>4||ledge<k+1||ledge>k+13||bottom>k+21)continue;
      const aisle=coord(quad[dir>0?0:1]).u,side=coord(boxes[0][0]).u;
      if(aisle-top<6||side-lower<9||Math.abs(high.u+high.size-aisle)>4)continue;
      // Do not span another opening or replace an unrelated crossing wall.
      const doors=[...level.doors??[],...passages];
      const jambs=doors.flatMap(trace=>{
        const [a,b]=coord(trace.a).v<coord(trace.b).v?[trace.a,trace.b]:[trace.b,trace.a];
        const p=coord(a),q=coord(b);
        return Math.abs(p.u)<=3&&Math.abs(q.u-p.u)<2&&p.v>bottom+1&&p.v<bottom+11&&q.v-p.v>14?[{trace,a,b,p,q}]:[];
      });
      if(jambs.length!==1)continue;
      const {trace,a:head,b:foot,p,q}=jambs[0];
      if([...fixed,...level.halls??[],...level.sideAccess??[],...level.suiteAccess??[],...level.panelTracks??[]].some(r=>{
        if(r===trace)return false;
        const a=coord(r.a),b=coord(r.b);
        return Math.max(a.u,b.u)>=-1&&Math.min(a.u,b.u)<side+1&&Math.max(a.v,b.v)>-len&&Math.min(a.v,b.v)<p.v;
      }))continue;
      const wallEnd=coord(end).v;
      if(wallEnd>p.v||ink(0,wallEnd,p.v)<.6)continue;
      // Each top and bottom crosspiece needs its own continuous trace.
      const across=(v:number,l:number,r:number)=>{
        let hits=0;
        for(let u=l;u<=r;u++)if([-1,0,1].some(d=>dark(u,v+d)))hits++;
        return hits/(Math.floor(r-l)+1);
      };
      if(across(step,top,aisle)<.76||across(i-2,lower,aisle)<.72||
        across(ledge,lower,side-1)<.70||across(bottom+1,2,side-1)<.75)continue;
      const band=2.5,half=band/2,outer=-1.25,lip=i-2,base=bottom+half;
      if(base>=p.v||lip-step<high.size+5)continue;
      const joined:typeof walls=[];
      const line=(a:Point,b:Point,width:number)=>{
        joined.push({a,b,widthPct:100*width*scale/w});
      };
      const strip=(u:number,v:number,x:number,y:number,d=band)=>line(fit(u,v),fit(x,y),d);
      // Partition the supporting wall at the two changes of thickness.
      // No duplicate wall, even at grazing angles or when walls are low.
      const from=coord(start).v;
      const backing=(face:number,a:number,b:number)=>strip((face+outer)/2,a,(face+outer)/2,b,face-outer);
      // End the visible step underneath the intersecting head wall.
      let split=Math.max(from,-len-3);
      for(const r of walls){
        const [a,b]=[coord(r.a),coord(r.b)].sort((a,b)=>a.u-b.u);
        if(a.u<0&&b.u>top&&Math.abs(a.v-b.v)<.03*(b.u-a.u)){
          const at=a.v-a.u*(b.v-a.v)/(b.u-a.u);
          if(at>=from&&at<=split&&at>=-len-11&&ink(2,at,-len)>.75)split=at;
        }
      }
      if(split>from+.01)backing(mid,from,split);
      backing(top,split,step);
      backing(mid,step,lip);
      backing(lower,lip,ledge);
      backing(mid,ledge,base);
      const cheek=mid+high.size+half;
      strip(0,step,cheek+half,step);
      strip(cheek,step,cheek,lip);
      strip(0,lip,side,lip);
      // The short folded partition below the pair surrounds the second
      // shaded pier. Stop the small return exactly at the door jamb.
      strip(0,ledge,side,ledge);
      strip(side-half,k,side-half,base);
      strip(outer,base,side,base);
      line(fit(p.u,base),head,Math.max(band,2*(p.u-outer)));
      const next=walls.filter(r=>{
        const [a,b]=[coord(r.a),coord(r.b)].sort((a,b)=>a.v-b.v);
        return a.v>=q.v-.05&&a.v-q.v<8&&Math.abs(a.u-q.u)<2&&b.v-a.v>16&&Math.abs(a.u-b.u)<3;
      });
      if(next.length===1){
        const {a,b}=next[0],other=coord(a).v<coord(b).v?a:b;
        if(coord(other).v>q.v+.05&&ink(0,q.v,coord(other).v)>.55)line(foot,other,Math.max(band,2*(q.u-outer)));
      }
      if(!joined.every(w=>valid(w.a)&&valid(w.b)))continue;
      const cap=step-half;
      // Console rings are back-first. The handles must face the beds.
      const box=[fit(top,cap),fit(top,-len),fit(aisle,-len),fit(aisle,cap)];
      const cabinet=(a:number,b:number)=>[fit(side,a),fit(side,b),fit(lower,b),fit(lower,a)];
      const pair=[cabinet(lip+half,j),cabinet(j,k)];
      if(![...box,...pair.flat()].every(v=>valid(v)&&level.footprints!.reduce((on,r)=>on!==inRing(v,r),false)))continue;
      walls.splice(walls.indexOf(support),1,...joined);
      consoles[level.consoles.indexOf(quad)]=box;
      wardrobes.splice(wardrobes.length-2,2,...pair);
      for(const [index,pier] of [high,low].entries()){
        const end=(index?side:cheek)-half;
        posts[postStart+index]={a:fit(end-pier.size,pier.v),b:fit(end,pier.v),square:true};
      }
      break;
    }
  }
  return wardrobes.length===(level.wardrobes?.length??0)?level:{...level,consoles,wardrobes,structuralWalls:walls,posts,passages};
}

// Resolve paired beds from their head wall. All searches are local to the
// observed bay, in units of one bed length. Either drawing handedness is valid.
function twinBays(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(level.purpose||!level.footprints?.length||!level.structuralWalls?.length||!level.beds||level.beds.length<2||
    level.beds.length>100||!level.nightstands?.length||pixels.length!==width*height||level.bedsideLights?.length)return level;
  const beds=level.beds.slice(),nightstands=level.nightstands.slice(),consoles=[...level.consoles??[]];
  const wardrobes=[...level.wardrobes??[]],posts=[...level.posts??[]],headboardBackings=[...level.headboardBackings??[]];
  const rails=[...level.rails??[]],serviceVoids=[...level.serviceVoids??[]];
  const bedroomInsets=[...level.bedroomInsets??[]];
  const sideAccess=[...level.sideAccess??[]];
  const bedsideLights:Point[][]=[],thresholds=[...level.thresholds??[]];
  let walls=level.structuralWalls.slice();
  const px=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  const len=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y);
  const used=new Set<number>();
  for(const [index,bed] of level.beds.entries()){
    if(used.has(index)||bed.length!==4)continue;
    const a=px(bed[0]),b=px(bed[3]),unit=len(a,b)/43;
    if(!(unit>.65&&unit<2&&len(a,px(bed[1]))/unit<34))continue;
    for(const support of level.structuralWalls){
      let o=px(support.a),z=px(support.b);
      if(len(a,z)<len(a,o))[o,z]=[z,o];
      const length=len(o,z);
      if(length<125*unit||len(o,a)>60*unit)continue;
      const vx=(z.x-o.x)/length,vy=(z.y-o.y)/length;
      const side=(b.x-a.x)*vy-(b.y-a.y)*vx>0?1:-1,ux=side*vy,uy=-side*vx;
      const local=(p:Point)=>{const r=px(p),x=r.x-o.x,y=r.y-o.y;return {x:(x*ux+y*uy)/unit,y:(x*vx+y*vy)/unit};};
      const pos=(x:number,y:number)=>({x:o.x+(x*ux+y*vx)*unit,y:o.y+(x*uy+y*vy)*unit});
      const pt=(x:number,y:number)=>{const r=pos(x,y);return {x:r.x*100/width,y:r.y*100/height};};
      const bounds=(q:Point[])=>{
        const p=q.map(local),x=p.map(t=>t.x),y=p.map(t=>t.y);
        return {l:Math.min(...x),r:Math.max(...x),t:Math.min(...y),b:Math.max(...y)};
      };
      const first=bounds(bed);
      if(first.l<4||first.l>14||first.t<7||first.t>29||Math.abs(local(bed[0]).x-local(bed[1]).x)>1.3)continue;
      const inBay=(q:Point[])=>{const r=bounds(q);return r.l>3&&r.l<16&&r.t>6&&r.b<110;};
      const pair=beds.map((q,i)=>({q,i})).filter(({q})=>inBay(q)).sort((a,b)=>bounds(a.q).t-bounds(b.q).t);
      const tables=nightstands.map((q,i)=>({q,i})).filter(({q})=>inBay(q)).sort((a,b)=>bounds(a.q).t-bounds(b.q).t);
      if(pair.length!==2||pair[0].i!==index||tables.length!==2||pair.some(({q,i})=>used.has(i)||q.length!==4||bounds(q).r<45||bounds(q).r>61))continue;
      const second=bounds(pair[1].q),top=bounds(tables[0].q),last=bounds(tables[1].q);
      const between=top.t>first.b-1&&top.b<second.t+1;
      if((!between&&top.b>first.t)||last.t<second.b-1||last.t>second.b+5||second.t-first.b<7||second.t-first.b>20)continue;
      const tone=(x:number,y:number)=>{
        const p=pos(x,y),i=Math.floor(p.x),j=Math.floor(p.y);
        if(i<0||j<0||i>=width||j>=height)return 255;
        const c=pixels[j*width+i];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const mean=(n:number,fn:(i:number)=>number)=>{let sum=0;for(let i=0;i<n;i++)sum+=fn(i);return sum/n;};
      const ink=(x:number,y:number,r:number,s:number,limit=148)=>mean(24,i=>+(tone(x+(r-x)*i/23,y+(s-y)*i/23)<limit));
      const peak=(lo:number,hi:number,test:(v:number)=>number)=>{
        let at=lo,score=-1;
        for(let i=lo;i<=hi;i+=.5){const v=test(i);if(v>score){at=i;score=v;}}
        return {at,score};
      };
      // A printed circular motif must have coverage in every quadrant.
      // Reject a dashed grid line which merely crosses a pedestal.
      const round=(q:Point[])=>{
        const {l,r,t,b}=bounds(q),mid=(t+b)/2;
        for(let x=l+1.5;x<=r-1;x++)for(let y=mid-1;y<=mid+1;y++){
          const hit=Array.from({length:16},(_,i)=>{
            const a=i*Math.PI/8;
            return [2.8,3.4,4].some(d=>tone(x+d*Math.cos(a),y+d*Math.sin(a))<133);
          });
          if(hit.filter(Boolean).length>=12&&[0,4,8,12].every(j=>hit.slice(j,j+4).filter(Boolean).length>=2))return true;
        }
        return false;
      };
      if(!tables.every(({q})=>round(q)))continue;
      // Do not move furniture onto a missing slab or a floor void.
      const supported=(p:Point)=>level.footprints!.reduce((hit,ring)=>hit!==ring.reduce((v,a,i)=>{
        const b=ring[(i+1)%ring.length];
        return v!==((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y));
      },false),false);
      if(![...pair,...tables].every(({q})=>q.every(supported)))continue;
      const cross=walls.find(w=>{
        const v=bounds([w.a,w.b]);return Math.abs(v.l)<1&&v.r>20&&v.r<50&&v.b-v.t<.6&&v.t>last.b&&v.t<last.b+10;
      });
      if(!cross)continue;
      const end=local(cross.a).y,head=peak(2,8,x=>ink(x,first.t,x,second.b,151));
      if(head.score<.88)continue;
      const occupied=(x:number,y:number,r:number,s:number)=>[
        ...wardrobes,...level.fittings?.map(t=>t.ring)??[],...level.doors?.map(t=>[t.a,t.b])??[],
        ...level.passages?.map(t=>[t.a,t.b])??[],...level.openings?.map(t=>[t.a,t.b])??[]
      ].some(q=>{const v=bounds(q);return v.l<r&&v.r>x&&v.t<s&&v.b>y;});
      const wall=(x:number,y:number,r:number,s:number,thick=2)=>({a:pt(x,y),b:pt(r,s),widthPct:thick*unit*100/width});
      const box=(x:number,y:number,r:number,s:number)=>[pt(x,y),pt(x,s),pt(r,s),pt(r,y)];
      const add:typeof walls=[],cases:Point[][]=[];
      let back=0;
      if(between){
        // Cross-wall cupboards: a short return around a void, then two
        // bays with a common rear face and unequal widths.
        const rear=walls.find(w=>{
          const v=bounds([w.a,w.b]);return Math.abs(v.l)<1&&v.r>55&&v.r<78&&v.b-v.t<.6&&v.t>end+11&&v.t<end+19;
        });
        if(!rear)continue;
        const bottom=local(rear.a).y,right=bounds([rear.a,rear.b]).r;
        const front=peak(end-3,end+1,y=>ink(8,y,right-2,y,100));
        const post=(lo:number,hi:number)=>peak(lo,hi,x=>ink(x,front.at+2,x,bottom-4,120));
        const start=post(22,31),split=post(right-20,right-9),finish=post(right-3,right+2);
        if([front,start,split,finish].some(v=>v.score<.87)||occupied(start.at,end+1,right-2,bottom-2))continue;
        const tail=peak(bottom-5,bottom-2,y=>ink(start.at+1,y,right-1,y,115));
        if(tail.score<.9||split.at-start.at<18)continue;
        if(![start.at,split.at,finish.at].every(x=>[front.at,tail.at].every(y=>supported(pt(x,y)))))continue;
        const gap=bottom-tail.at;
        walls=walls.filter(w=>w!==cross&&w!==rear);
        add.push(wall(0,front.at,start.at,front.at),wall(start.at-1,front.at,start.at-1,bottom),wall(0,bottom,right,bottom,2*gap));
        const bay=(l:number,r:number)=>[pt(l,front.at),pt(r,front.at),pt(r,tail.at),pt(l,tail.at)];
        cases.push(bay(start.at,split.at),bay(split.at,finish.at));
        back=8.5;
        add.push(wall(3,0,3,front.at,2*(back-4.5)));
        // A corridor between two cupboard ends is a material boundary,
        // not an additional door. Both ends must exist in the source.
        const opposite=wardrobes.flatMap(q=>q.slice(0,2).map(local)).find(p=>
          p.x-finish.at>16&&p.x-finish.at<28&&Math.abs(p.y-front.at)<3);
        if(opposite){
          sideAccess.push({a:pt(finish.at,front.at),b:pt(opposite.x,front.at)});
          const consoleFace=consoles.map(bounds).find(v=>v.l>opposite.x&&v.l-opposite.x<10&&v.t<14&&v.b<front.at);
          bedroomInsets.push(box(6,-1,opposite.x,front.at));
          if(consoleFace)bedroomInsets.push(box(opposite.x-.5,-1,consoleFace.r,consoleFace.b));
        }
      }else{
        const ci=consoles.findIndex(q=>{const v=bounds(q);return v.l>64&&v.r<88&&v.t>8&&v.t<19&&Math.abs(v.b-end)<8;});
        if(ci<0)continue;
        const face=bounds(consoles[ci]);
        const outer=walls.find(w=>{
          const v=bounds([w.a,w.b]);return v.l>face.r+3&&v.l<face.r+12&&v.r-v.l<1&&Math.abs(v.t)<2&&v.b>end+65;
        });
        if(!outer)continue;
        const edge=local(outer.a).x;
        const sill=walls.find(w=>{
          const v=bounds([w.a,w.b]);return Math.abs(v.r-edge)<1&&v.r-v.l>15&&v.r-v.l<23&&v.b-v.t<.8&&v.t-end>63&&v.t-end<79;
        });
        if(!sill)continue;
        const bottom=local(sill.a).y,front=edge-18;
        if(!level.doors?.some(d=>[d.a,d.b].some(p=>len(px(p),px(local(sill.a).x<local(sill.b).x?sill.a:sill.b))<unit))||
          occupied(front+.5,end+2,edge-1,bottom-1))continue;
        const step=peak(face.t+18,face.t+42,y=>ink(edge-6,y,edge-1,y,130));
        const lining=peak(edge-7,edge-5,x=>ink(x,step.at+4,x,end-11,120));
        const pier=peak(end+24,end+40,y=>mean(8,i=>+(tone(edge-3,y+i)<180)));
        const upright=peak(front-1,front+2,x=>ink(x,end+4,x,bottom-6,224));
        const divider=(lo:number,hi:number)=>peak(lo,hi,y=>ink(front+1,y,edge-4,y,222));
        const firstJoint=divider(end+20,end+28),lastJoint=divider(bottom-30,bottom-23);
        if(step.score<.65||lining.score<.89||pier.score<.87||upright.score<.84||
          firstJoint.score<.69||lastJoint.score<.69||pier.at<firstJoint.at||pier.at+7>lastJoint.at||
          ink(edge-5,end-6,edge-5,end,184)<.7)continue;
        const shoulder=step.at+1,deep=edge-3.25,shallow=lining.at-.3;
        const apron=end-3.5,topEdge=end+.6,base=bottom-4;
        const at=firstJoint.at,bt=lastJoint.at;
        if(![front,edge-2.5].every(x=>[topEdge,at,bt,base].every(y=>supported(pt(x,y)))))continue;
        // Match both rear offsets to measured secondary leaves. All
        // fronts share one plane, even at the change in depth.
        consoles[ci]=box(deep,face.t,face.l,shoulder);
        consoles.push(box(shallow,shoulder,face.l,apron));
        serviceVoids.push(box(shallow+1,shoulder,edge,end-7.5));
        add.push(wall(deep+.75,0,deep+.75,shoulder,1.5),wall(shallow+1,shoulder,edge,shoulder),
          wall(shallow+1,shoulder,shallow+1,apron),wall(front,(apron+topEdge)/2,edge,(apron+topEdge)/2,topEdge-apron));
        const inner=edge-2.5,middle=edge-9.5;
        cases.push(box(front,topEdge,inner,at),box(front,at,middle,bt),box(front,bt,inner,base));
        walls=walls.filter(w=>w!==sill);
        add.push(wall(edge-1.25,topEdge,edge-1.25,base,2.5),wall(middle+1,at,middle+1,bt),
          wall(middle+1,at,edge,at),wall(middle+1,bt,edge,bt),
          wall(edge,bottom,local(sill.a).x<local(sill.b).x?local(sill.a).x:local(sill.b).x,bottom,2*(bottom-base)));
        posts.push({a:pt(shallow,end-3),b:pt(shallow+9,end-3),square:true},
          {a:pt(middle+2,pier.at+4),b:pt(middle+11,pier.at+4),square:true});
        bedroomInsets.push(box(back-1.5,0,shallow,end-2.5));
        const jamb=bounds([cross.a,cross.b]).r;
        if(ink(jamb+2,end-1,front-2,end-1,200)>.55)thresholds.push({a:pt(jamb,end-1),b:pt(front,end-1)});
        back=6;
        // A service lining can continue beyond the bedroom behind the
        // sanitary rooms and the next bed. Require two long printed leaves,
        // solid transverse cuts, a terminal return and two distinct piers.
        const terminal=length/unit;
        const cuts=walls.map(w=>({w,v:bounds([w.a,w.b])})).filter(({v})=>
          v.b-v.t<.5&&v.l< -3&&v.l> -10&&v.r>35&&v.t>end+30&&v.t<terminal-48).sort((a,b)=>a.v.t-b.v.t);
        const resolveStrip=()=>{
          if(cuts.length!==2)return false;
          const [mid,lower]=cuts.map(c=>c.v.t);
          if(lower-mid<55||mid-end<55||terminal-lower<78||terminal-lower>138)return false;
          const following=beds.findIndex(q=>{const v=bounds(q);return v.l>4&&v.l<12&&v.t>lower&&v.b<terminal&&v.b-v.t>34&&v.r<60;});
          const lamps=nightstands.map((q,i)=>({q,i,v:bounds(q)})).filter(({v})=>v.l>3&&v.l<11&&v.t>lower&&v.b<terminal);
          if(following<0||lamps.length!==2||!lamps.every(({q})=>round(q)))return false;
          const run=(x:number,y:number,b:number)=>mean(60,i=>+([-1,0,1].some(dx=>tone(x+dx,y+(b-y)*i/59)<147)));
          const outside=peak(-7,-5,x=>run(x,0,terminal));
          const crossInk=(y:number)=>ink(-5.5,y,2.7,y,150);
          const cap=peak(-18,-5,crossInk);
          const toe=peak(terminal+42,terminal+110,crossInk);
          const divider=peak(end+26,end+46,crossInk);
          if(outside.score<.92||cap.score<.8||toe.score<.85||divider.score<.85||
            run(0,end+5,lower-5)<.93||run(3,lower+5,toe.at-3)<.91||run(-5,terminal,toe.at-3)<.91||
            ink(-5,toe.at+7,2,toe.at+7)>.45)return false;
          const outerFace=outside.at;
          const obstruction=[...level.openings??[],...level.doors??[],...level.passages??[],...level.slidingAccess??[],...level.sliders??[]]
            .some(w=>{const v=bounds([w.a,w.b]);return v.l<3.6&&v.r>outerFace&&v.b>cap.at&&v.t<toe.at;});
          if(obstruction||!valid(pt(outside.at,toe.at))||!valid(pt(outside.at,cap.at)))return false;
          const grey=(i:number)=>mean(6,j=>{const g=tone(j-2,i);return +(g>72&&g<172);});
          const runs:{start:number;stop:number}[]=[];
          for(let y=Math.ceil(lower+8);y<terminal-4;y++){
            if(grey(y)<.66)continue;
            const start=y;
            while(y<terminal-4&&grey(y)>=.66)y++;
            if(y-start>=5&&y-start<=13)runs.push({start,stop:y});
          }
          if(runs.length!==2||runs[1].start-runs[0].stop<25)return false;
          const centres=runs.map(r=>(r.start+r.stop)/2);
          const lowFace=back-2.5;
          const half=(lowFace-outerFace)/2;
          const knee=peak(4,8,x=>ink(x,cap.at+1,x,0,164));
          const startFace=back-2.5,notch=1;
          const separation=(first.b+second.t)/2;
          // Terminate each divider at the inner face. An unrelated wall,
          // including a crossing wall at the other side, must remain intact.
          walls=walls.filter(w=>{
            if(w===support)return false;
            const v=bounds([w.a,w.b]);
            if(Math.abs(v.b-terminal)<.3&&Math.abs(v.t-terminal)<.3&&v.l>=-.3&&v.r<8)return false;
            if(Math.abs(v.b)<.3&&v.t< -4&&v.t> -19&&v.l>=2&&v.r<9)return false;
            if(Math.abs(v.b)<.3&&v.t>-.3&&Math.abs(v.l)<.4&&v.r<10)return false;
            return true;
          }).map(w=>{
            if(cuts.some(c=>c.w===w))return wall(outerFace,local(w.a).y,bounds([w.a,w.b]).r,local(w.a).y,5);
            return w;
          });
          const line=(x:number,y:number,r:number,s:number)=>add.push(wall(x,y,r,s,2));
          const band=(l:number,r:number,y:number,b:number)=>serviceVoids.push(box(l,y,r,b));
          line(outerFace,cap.at,outerFace,terminal);
          line(outerFace,cap.at,knee.at+1,cap.at);
          line(knee.at,cap.at,knee.at,3);
          line(knee.at,0,7,0);
          line(knee.at,3,notch,3);
          line(notch,3,notch,face.t);
          line(notch,face.t,startFace+1,face.t);
          line(startFace,face.t,startFace,end);
          line(startFace,separation,outerFace,separation);
          line(startFace,end,0,end);
          line(0,end,0,lower);
          line(outerFace,divider.at,0,divider.at);
          line(lowFace,lower,lowFace,terminal);
          const slider=level.sliders?.map(w=>bounds([w.a,w.b])).find(v=>Math.abs(v.t-terminal)<1&&v.l>lowFace&&v.l<10);
          if(slider)line(lowFace,terminal,slider.l,terminal);
          band(outerFace,knee.at,cap.at,3);
          band(outerFace,notch,3,face.t);
          band(outerFace,startFace,face.t,separation);
          band(outerFace,startFace,separation,end);
          band(outerFace,0,end,divider.at);
          band(outerFace,0,divider.at,mid);
          band(outerFace,0,mid,lower);
          let begin=lower;
          for(const y of centres){
            band(outerFace,lowFace,begin,y-half);
            posts.push({a:pt(outerFace,y),b:pt(lowFace,y),square:true});
            begin=y+half;
          }
          band(outerFace,lowFace,begin,toe.at);
          // Keep the outside return low where it borders the terrace.
          rails.push({a:pt(outerFace,terminal),b:pt(outerFace,toe.at)},
            {a:pt(outerFace,toe.at),b:pt(lowFace,toe.at)},
            {a:pt(lowFace,toe.at),b:pt(lowFace,terminal)});
          // At the opposite face a stepped lining may end part-way along
          // a built-in low cabinet. Only split at a verified cross-return.
          const cabinet=consoles.findIndex(q=>{
            const v=bounds(q);return v.t>lower&&v.t<lower+14&&v.b<terminal&&v.b>terminal-18&&
              v.l>edge-16&&v.l<edge-10&&v.r>edge-10&&v.r<edge-4;
          });
          if(cabinet>=0){
            const v=bounds(consoles[cabinet]);
            const join=peak(v.t+(v.b-v.t)*.55,v.b-17,y=>ink(edge-6.5,y,edge-1,y,155)*(1-ink(edge-7,y+4,edge-4,y+4,125)));
            const offset=peak(edge-7,edge-5,x=>ink(x,v.t+1,x,join.at-2,143));
            const cheek=peak(edge-1,edge+1,x=>ink(x,join.at+2,x,v.b,143));
            const upright=walls.find(w=>{
              const r=bounds([w.a,w.b]);return r.b-r.t>terminal-lower&&
                Math.abs(r.l-edge)<1&&Math.abs(r.r-edge)<1&&Math.abs(r.b-terminal)<1;
            });
            if(upright&&join.score>.76&&offset.score>.89&&cheek.score>.9&&
              !occupied(v.l,lower+3,edge-1,v.b)&&[v.t,join.at,v.b].every(y=>supported(pt(v.l,y)))){
              const narrow=offset.at-.6,full=edge-1.25,breakAt=join.at+.8;
              consoles[cabinet]=box(narrow,lower+3,v.l,breakAt);
              consoles.push(box(full,breakAt,v.l,v.b));
              const top=bounds([upright.a,upright.b]).t;
              walls=walls.filter(w=>w!==upright).map(w=>{
                const q=bounds([w.a,w.b]);
                if(q.t>lower&&q.b<breakAt&&q.b-q.t<.5&&q.l>edge-4&&q.l<edge&&q.r>edge+10){
                  return {...w,a:pt(edge,q.t),b:pt(q.r,q.t)};
                }
                return w;
              });
              add.push(wall(edge,top,edge,terminal,2.5),wall(narrow+1,lower+2,narrow+1,breakAt),
                wall(narrow+1,breakAt-1,edge,breakAt-1),wall(v.l,lower+2,edge,lower+2));
              const column=peak(join.at-23,join.at-12,y=>mean(24,i=>{
                const g=tone(edge-3+i%4,y+Math.floor(i/4));return +(g>80&&g<160);
              }));
              if(column.score>.8){
                const cy=column.at+3;
                posts.push({a:pt(narrow+1,cy),b:pt(narrow+10,cy),square:true});
                band(narrow+1,edge,lower+2,cy-4.5);
                band(narrow+1,edge,cy+4.5,breakAt-1);
              }else band(narrow+1,edge,lower+2,breakAt-1);
              bedroomInsets.push(box(back-1.5,lower+2,narrow,terminal),box(narrow-.5,breakAt,full,terminal));
            }
          }
          const bed=bounds(beds[following]);
          beds[following]=box(back,bed.b,back+bed.r-bed.l,bed.t);
          const low=Math.min(...lamps.map(t=>t.v.t)),high=Math.max(...lamps.map(t=>t.v.b));
          headboardBackings.push(box(back-1.5,low,back,high));
          for(const {v,i} of lamps){
            nightstands[i]=box(back,v.b,back+v.b-v.t,v.t);
            bedsideLights.push(nightstands[i]);
          }
          return true;
        };
        if(!resolveStrip())
          add.push(wall(back-2.5,face.t,back-2.5,end,2),wall(0,face.t,back-2.5,face.t),wall(0,(first.b+second.t)/2,back-2.5,(first.b+second.t)/2));
      }
      // Clip conflicting oblique fragments at the end of the exterior
      // return. Never erase the portion outside the bedroom.
      walls=walls.flatMap(w=>{
        const [p,q]=local(w.a).y<local(w.b).y?[w.a,w.b]:[w.b,w.a];
        const s=local(p),t=local(q);
        if(w===support||s.y>=0||s.y< -23||t.y<=5||t.y>end||Math.max(Math.abs(s.x),Math.abs(t.x))>10||Math.abs(t.x-s.x)<1.5)return [w];
        return [{...w,a:p,b:pt(s.x-s.y*(t.x-s.x)/(t.y-s.y),0)}];
      });
      if(between)walls=walls.filter(w=>w!==support).concat({...support,a:pt(0,end-1),b:local(support.a).y>local(support.b).y?support.a:support.b});
      walls.push(...add);
      wardrobes.push(...cases);
      headboardBackings.push(box(back-1.5,Math.min(first.t,top.t),back,last.b));
      for(const {q,i} of pair){
        const {t,b,l,r}=bounds(q);
        beds[i]=box(back,b,back+r-l,t);used.add(i);
      }
      for(const {q,i} of tables){
        const {t,b}=bounds(q);
        nightstands[i]=box(back,b,back+b-t,t);
        bedsideLights.push(nightstands[i]);
      }
      break;
    }
  }
  return bedsideLights.length?{...level,structuralWalls:walls,beds,nightstands,wardrobes,consoles,posts,rails,serviceVoids,bedroomInsets,sideAccess,thresholds,bedsideLights,headboardBackings}:level;
}
export function recessCasework(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  return twinBays(sheet,recessGroup(sheet,level));
}
