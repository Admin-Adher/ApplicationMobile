import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Work on the validated plan in its own coordinate system, before the
// camera and before stacking. Never use another floor's measurements.
export function fitBedroomWalls(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  const {abs,hypot,min,max,floor}=Math;
  const src=level.structuralWalls??[];
  if(level.bedroomWallsFitted||!src?.length||!level.beds?.length||level.purpose==='ceiling'||!level.footprints?.length||
    src.length>900||width*height!==pixels.length||min(width,height)<400||max(width,height)>4100)return level;
  level=hatchedBedsides(sheet,level);
  const ratio=level.height/level.width;
  if(!(ratio>0&&ratio<4)||abs(height/width-ratio)>.002)return level;
  const px=(p:Point)=>({x:p.x*20,y:p.y*20*ratio});
  const norm=(x:number,y:number)=>({x:x/20,y:y/(20*ratio)});
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const bars=[level.doors,level.sliders,level.openings,level.passages,level.halls,level.slidingAccess,
    level.sideAccess,level.suiteAccess,level.panelTracks,level.swingPairs,level.thresholds,level.rails].flatMap(a=>a??[]);
  const groups=['beds','nightstands','bedsideShelves','consoles','wardrobes','bayCabinets'] as const;
  const panels=[...level.headboardBackings??[]],lining=level.caseworkLinings??[];
  if(groups.some(k=>(level[k]?.length??0)>100||level[k]?.some(q=>q.length!==4||!q.every(valid)))||
    bars.length>650||panels.length+lining.length>160||[...src,...bars].some(w=>!valid(w.a)||!valid(w.b))||
    [...panels,...lining].some(q=>q.length!==4||!q.every(valid)))return level;
  const sizes=level.beds!.map(([a,,,b])=>hypot(a.x-b.x,(a.y-b.y)*ratio)*20).sort((a,b)=>a-b);
  const size=sizes[floor(sizes.length/2)];
  if(size<24||size>180)return level;
  const breadth=level.metersPerWidth??(level.width/72*Number(level.printScale)*.0254);
  // A relative display width is needed only for a wall without an explicit
  // width on an uncalibrated drawing. It never sets the measurement scale.
  const typical=breadth>0?351/breadth:size*.088;
  const gauge=min(14,max(1.6,typical));
  const walls=src.slice(),result={...level};
  const fittedBacks:{panel:Point[];body:Point[]}[]=[];
  const ink=(x:number,y:number)=>{
    const i=floor(x*width/2000),j=floor(y*height/(2000*ratio));
    if(i<0||j<0||i>=width||j>=height)return 255;
    const c=pixels[j*width+i];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  type Edge={a:Point;b:Point;widthPct?:number};
  const supports:Edge[]=panels.flatMap(([a,b,c,d])=>[{a,b},{a:d,b:c}]);
  const trims:Edge[]=lining.flatMap(([a,b,c,d])=>[{a,b},{a:d,b:c}]);
  const voids=(level.serviceVoids??[]).filter(q=>q.length===4&&q.every(valid));
  if(voids.length>150)return level;
  let changed=false;
  for(const kind of groups){
    const group=level[kind];if(!group?.length)continue;
    const bed=kind==='beds',stand=kind==='nightstands'||kind==='bedsideShelves',sleep=bed||stand;
    const reverse=kind==='wardrobes'||kind==='bedsideShelves';
    const updated=group.map(original=>{
      function seat(q:Point[],flipped:boolean):Point[]|undefined{
        const [a,b,c,d]=q.map(px),run=hypot(b.x-a.x,b.y-a.y);
        if(run<4||run>size*5)return;
        const u=(b.x-a.x)/run,v=(b.y-a.y)/run;
        const side=Math.sign((a.y-d.y)*u-(a.x-d.x)*v);
        const X=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v,Y=(p:Point)=>((p.y-a.y)*u-(p.x-a.x)*v)*side;
        const at=(x:number,y:number)=>({x:a.x+x*u-v*y*side,y:a.y+x*v+u*y*side});
        const point=(x:number,y:number)=>{const t=at(x,y);return norm(t.x,t.y)};
        const depth=-Y(d);
        if(depth<3||abs(Y(c)+depth)>max(1,depth*.18)||abs(X(d))>1.6||abs(X(c)-run)>1.6)return;
        const sample=(x:number,y:number)=>{const t=at(x,y);return ink(t.x,t.y)};
        const limit=min(19,size*(bed?.35:stand?.31:.28));
        const blocked=(lo:number,hi:number)=>bars.some(w=>{
          const p=px(w.a),r=px(w.b);
          return min(X(p),X(r))<run-.65&&max(X(p),X(r))>.65&&
            min(Y(p),Y(r))<hi+.45&&max(Y(p),Y(r))>lo-.45;
        });
        // Prefer a backing already drawn in front of a service void.
        const candidate=(w:Edge,i:number)=>{
          const p=px(w.a),r=px(w.b),x=X(p),s=X(r),y=Y(p),t=Y(r);
          if(abs(x-s)<3||abs(y-t)>.09*abs(x-s))return;
          const missing=max(0,min(x,s))+max(0,run-max(x,s));
          if(missing>min(1.05+run*.025,run*.28))return;
          const slope=(t-y)/(s-x);
          const half=i<0?0:(w.widthPct&&w.widthPct<1?w.widthPct*20:gauge)/2;
          const start=y-x*slope-half*hypot(1,slope),end=start+run*slope;
          const near=min(start,end),far=max(start,end);
          if(!sleep&&far>depth*.57)return;
          if(near< -depth*.39||near< -gauge*.92||far>limit||i>=0&&far+half<-.3)return;
          if(i<0&&(far>2.65||near< -1.6)||flipped&&i<0)return;
          const score=max(abs(near),abs(far))+missing*.9+abs(start-end)*.4+(i<0?-8:0);
          return {start,end,i,score,half,missing};
        };
        let best:ReturnType<typeof candidate>,recovered:Edge|undefined;
        const choose=(w:Edge,i:number)=>{const c=candidate(w,i);if(c&&(!best||c.score<best.score))best=c};
        for(const support of sleep?supports:trims)choose(support,-1);
        for(let i=0;i<walls.length;i++)choose(walls[i],i);
        // Some façades only survive as pixels in the raster. Trace the
        // inside leaf, stopping at an opening or a change of direction.
        // Never extend a line across a white gap or a service cavity.
        if(!best&&kind==='consoles'&&!flipped){
          if(!level.beds!.some(([h,j,,f])=>{
            const p=px(h),k=px(j),foot=px(f),x=(X(p)+X(k))/2,y=(Y(p)+Y(k))/2;
            return x> -size&&x<run+size&&y< -size*.8&&y> -size*3.2&&Y(foot)-Y(p)>size*.68;
          }))return;
          let behind=0,front=0;
          for(let j=0;j<20;j++){
            const x=run*(j+.5)/20;
            if([1,2,3,4,5].some(y=>sample(x,y)<155))behind++;
            if([1,2,3,4,5].some(y=>sample(x,-depth-y)<155))front++;
          }
          if(front>behind&&front>=14)return;
        }
        if(!best&&walls.length<src.length+50){
          const span=size*.36;
          let line: {s:number;y:number;score:number}|undefined;
          for(const s of [0,.025,-.025,.05,-.05,.075,-.075]){
            for(let y=.5;y<=min(limit,size*.22);y+=.5){
              if(min(y,y+run*s)<.35||max(y,y+run*s)>limit)continue;
              let hits=0,core=0,border=0,blank=0,longest=0;
              const n=max(20,Math.ceil(run));
              for(let j=0;j<n;j++){
                const x=run*(j+.5)/n,t=y+s*x;
                const z=sample(x,t),r=sample(x,t+1);
                if(min(z,r)<148){hits++;blank=0}else longest=max(longest,++blank);
                if(max(z,r)<178||sample(x,t+1.85)<155)core++;
                if(sample(x,t-1.6)>170)border++;
              }
              if(hits<n*.87||core<n*.49||longest>max(2,n*.08))continue;
              const score=(hits+.24*core+.25*border)/n-y*.019-abs(s)*.7;
              if(!line||score>line.score)line={s,y,score};
            }
          }
          // A thin double-line partition can fade from black to grey.
          // Accept that edge only with an existing collinear wall
          // and an unbroken ink trace beyond its last point.
          if(!line&&kind==='consoles'){
            for(const w of src){
              const p=px(w.a),r=px(w.b),x=X(p),u=X(r);
              if(abs(Y(p)-Y(r))>.15||Y(p)<1||Y(p)>depth*.55||min(x,u)>0||max(x,u)<run*.48)continue;
              const y=Y(p);
              let dark=0;
              for(let j=0;j<40;j++)if([-1,0,1].some(d=>sample((j+.5)*run/40,y+d)<210))dark++;
              if(dark>=38){line={y:y-.9,s:0,score:1};break;}
            }
          }
          if(!line)return;
          const {s,y}=line;
          const width=min(2.5,size*.044),axis=(x:number)=>y+s*x+width/2;
          const safe=(l:number,r:number)=>!bars.some(w=>{
            const p=px(w.a),q=px(w.b);
            return max(X(p),X(q))>l+.15&&min(X(p),X(q))<r-.15&&
              max(Y(p)-axis(X(p)),Y(q)-axis(X(q)))> -width*.6&&
              min(Y(p)-axis(X(p)),Y(q)-axis(X(q)))<width*.6;
          });
          if(!safe(0,run))return;
          const extend=(x:number,dir:number)=>{
            for(let k=1;k<=span;k++){
              const u=x+dir*k,b=axis(u);
              if(min(sample(u,b),sample(u,b-.7),sample(u,b+.7))>181||
                !safe(min(x,u),max(x,u)))return u-dir;
            }
            return x+dir*floor(span);
          };
          const l=sleep?extend(0,-1):0,r=sleep?extend(run,1):run;
          if(r-l<min(18,size*.39))return;
          const w={a:point(l,axis(l)),b:point(r,axis(r)),widthPct:width/20};
          if(!valid(w.a)||!valid(w.b))return;
          const fit=candidate(w,walls.length);
          if(!fit)return;
          best=fit;
          recovered=w;
        }
        if(!best)return;
        const {start,end,i,half}=best;
        const lo=min(start,end),hi=max(start,end);
        if(blocked(min(0,lo),max(0,hi)))return;
        if(i>=0){
          let hits=0;
          for(let j=0;j<20;j++){
            const t=(j+.5)/20,y=start+(end-start)*t;
            if([-.7,0,half,2*half,2*half+.8].some(delta=>sample(t*run,y+delta)<178))hits++;
          }
          if(hits<(flipped?14:11))return;
          if(hi>.4&&voids.some(poly=>{
            const ring=poly.map(px);
            return min(...ring.map(X))<run-.5&&max(...ring.map(X))>.5&&
              min(...ring.map(Y))<hi-.4&&max(...ring.map(Y))>.4;
          }))return;
        }
        // Keep the aisle edge, width and lamp centre. Recess allowances
        // are part of the rendered fabric and stone, not visible space.
        const allowance=bed?.001:stand?.002:0;
        const rear=(front:Point,x:number,offset:number)=>{
          const r=at(x,offset);
          return norm((r.x-allowance*front.x)/(1-allowance),(r.y-allowance*front.y)/(1-allowance));
        };
        const insert=sleep&&i>=0&&lo>.35&&hi>(stand?.8:size*.075);
        const z=insert?0:start,t=insert?0:end;
        const fitted=[rear(d,0,z),rear(c,run,t),q[2],q[3]];
        if(!fitted.every(valid)||depth+min(z,t)<depth*.6)return;
        if(insert){
          const pad=[point(0,start),point(run,end),q[1],q[0]];
          if(fittedBacks.length>=100||!pad.every(valid))return;
          fittedBacks.push({panel:pad,body:original});
        }
        if(recovered){
          // Coalesce overlapping recoveries along the same wall behind twins.
          const joint=walls.findIndex((w,j)=>j>=src.length&&w.widthPct===recovered!.widthPct&&
            [px(w.a),px(w.b)].every(p=>abs(Y(p)-start-(end-start)*X(p)/run-half)<.42)&&
            max(X(px(w.a)),X(px(w.b)))>=min(X(px(recovered!.a)),X(px(recovered!.b)))&&
            min(X(px(w.a)),X(px(w.b)))<=max(X(px(recovered!.a)),X(px(recovered!.b))));
          if(joint>=0){
            const w=walls[joint],sort=[w.a,w.b,recovered.a,recovered.b].sort((a,b)=>X(px(a))-X(px(b)));
            walls[joint]={a:sort[0],b:sort[3],widthPct:w.widthPct};
          }else walls.push(recovered);
        }
        if(!recovered&&i>=0&&!walls[i].widthPct&&!(breadth>0))walls[i]={...walls[i],widthPct:gauge/20};
        return fitted;
      }
      const q=reverse?original.slice().reverse():original;
      let fit=seat(q,false);
      // A hatched counter found by scanning from the foot may have
      // its aisle and rear exchanged. Check the opposing bed first.
      if(!fit&&kind==='consoles'){
        const [a,b,,d]=q.map(px),r=hypot(d.x-a.x,d.y-a.y),u=(d.x-a.x)/r,v=(d.y-a.y)/r;
        const opposite=level.beds!.some(([h,j,,f])=>{
          const p=px(h),k=px(j),foot=px(f),x=(p.x+k.x-a.x-b.x)/2,y=(p.y+k.y-a.y-b.y)/2;
          return x*u+y*v< -size*.8&&x*u+y*v> -size*2.7&&abs(x*v-y*u)<size*1.35&&
            (foot.x-p.x)*u+(foot.y-p.y)*v>size*.68;
        });
        if(opposite)fit=seat(q.slice().reverse(),true);
      }
      if(!fit)return original;
      const out=reverse?fit.reverse():fit;
      if(out.every((p,i)=>abs(p.x-original[i].x)+abs(p.y-original[i].y)<1e-8))return original;
      changed=true;
      return out;
    });
    if(updated.some((q,i)=>q!==group[i]))result[kind]=updated;
  }
  if(!changed)return level;
  return {...result,bedroomWallsFitted:true,structuralWalls:walls,...(fittedBacks.length?{fittedBacks}:{})};
}

// A lamp locates the drawer, not the end of the run. Follow the front
// outline to its transverse end and validate the hatch beyond the lamp.
function hatchedBedsides(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(!level.bedsideLights?.length||!level.nightstands||!level.headboardBackings?.length||
    level.nightstands.length>100||level.bedsideLights.length>100||pixels.length!==width*height)return level;
  const stands=level.nightstands.slice(),tops=[...level.bedsideShelves??[]],lights=level.bedsideLights.slice();
  const panels=level.headboardBackings.slice();
  const px=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  let changed=false;
  for(const [j,panel] of panels.entries()){
    if(panel.length!==4)continue;
    const [a,,c,d]=panel.map(px);
    const span=Math.hypot(c.x-d.x,c.y-d.y);
    if(!(span>40&&span<190))continue;
    const u=(c.x-d.x)/span,v=(c.y-d.y)/span;
    const side=Math.sign((d.x-a.x)*v-(d.y-a.y)*u);
    const X=(q:Point)=>((q.x-d.x)*v-(q.y-d.y)*u)*side;
    const Y=(q:Point)=>(q.x-d.x)*u+(q.y-d.y)*v;
    const p=(x:number,y:number)=>({x:(d.x+u*y+v*x*side)*100/width,y:(d.y+v*y-u*x*side)*100/height});
    const box=(l:number,t:number,r:number,bottom:number)=>[p(l,t),p(l,bottom),p(r,bottom),p(r,t)];
    const ink=(x:number,y:number)=>{
      const i=Math.floor(d.x+u*y+v*x*side),k=Math.floor(d.y+v*y-u*x*side);
      if(i<0||i>=width||k<0||k>=height)return 255;
      const z=pixels[k*width+i];return ((z&255)+(z>>>8&255)+(z>>>16&255))/3;
    };
    const limits=(q:Point[])=>{
      const t=q.map(px),ys=t.map(Y),xs=t.map(X);
      return {lo:Math.min(...ys),hi:Math.max(...ys),left:Math.min(...xs),right:Math.max(...xs)};
    };
    const pair=stands.map((q,i)=>({...limits(q),i})).filter(t=>Math.abs(t.left)<.3&&
      t.lo>=-.5&&t.hi<=span+.5&&t.hi-t.lo>7&&t.hi-t.lo<16);
    if(pair.length!==2)continue;
    pair.sort((l,r)=>l.lo-r.lo);
    const [near,far]=pair,L=far.hi-far.lo,cy=(far.lo+far.hi)/2,sy=(near.lo+near.hi)/2;
    if(Math.abs(cy-sy-6*L)>.28*L||far.right<.6*L||far.right>1.16*L||
       !level.beds?.some(q=>{const r=limits(q);return Math.abs(r.left)<.5&&r.lo>near.hi&&r.hi<far.lo&&r.hi-r.lo>3.5*L;})||
       tops.some(q=>{const r=limits(q);return r.left<2&&r.right>4&&r.lo<far.hi&&r.hi>near.lo;}))continue;
    const lamps=pair.map(s=>lights.findIndex(q=>{const r=limits(q);return Math.abs(r.left)<1&&Math.abs(r.lo-s.lo)<1.5;}));
    if(lamps.includes(-1))continue;
    let face=0,end=0,maxScore=0;
    for(let i=8;i<=12;i++){
      const x=L*i/10;
      let hits=0,miss=0;
      for(let y=cy+.46*L;y<cy+4.8*L;y++){
        if(ink(x,y)<219){hits++;miss=0;}
        else if(++miss===3)break;
        if(hits<1.12*L||miss)continue;
        // Allow a radius at the end of a wooden or stone top.
        for(let t=0;t<=3;t++){
          let cap=0;
          for(let k=1;k<=8;k++)if(ink(k*x/10,y+t)<227)cap++;
          if(cap<6||ink(x+1.5,y-2)<216)continue;
          const score=hits+cap;
          if(score>maxScore){maxScore=score;face=x;end=y+t+.25;}
        }
      }
    }
    if(!face||end-cy<1.75*L||end-cy>4.5*L)continue;
    const depth=face+.45,top=cy-.85*L;
    let stripes=0;
    for(let y=cy+.67*L;y<end-2;y++){
      let count=0;
      for(let i=2;i<face-1;i++)if(ink(i,y-i)<227)count++;
      if(count>=4)stripes++;
    }
    if(stripes<2)continue;
    const start=sy-.75*L,stop=sy+.72*L;
    let shortFace=0;
    for(let i=-5;i<=5;i++)if(ink(face,sy+i*L*.09)<225)shortFace++;
    if(shortFace<8)continue;
    const bars=[...level.structuralWalls??[],...level.doors??[],...level.sliders??[],...level.openings??[],...level.passages??[]];
    if(bars.some(w=>{const t=limits([w.a,w.b]);return t.left<depth&&t.right>.4&&t.hi>start+.2&&t.lo<end-.2;}))continue;
    if([params(start),params(end)].some(q=>q.some(z=>z.x<=0||z.x>=100||z.y<=0||z.y>=100)))continue;
    function params(y:number){return [p(X(a),y),p(depth,y)];}
    panels[j]=box(X(a),start-.35,0,end+.35);
    stands[far.i]=box(0,far.hi,depth,far.lo);
    tops.push(box(depth,top,0,end));
    for(const [m,y] of [sy,cy].entries())lights[lamps[m]]=box(depth*.16,y-depth*.42,depth,y+depth*.42);
    stands[near.i]=box(0,stop,depth,start);
    changed=true;
  }
  return changed?{...level,headboardBackings:panels,nightstands:stands,bedsideShelves:tops,bedsideLights:lights}:level;
}
