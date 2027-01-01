import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Resolve closed symbols in the local frame of the nearest sleeping bay.
// Never infer occupancy from the page title, building or floor number.
export function partitionMemory(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet, walls=level.structuralWalls;
  if(level.purpose||!walls?.length||!level.beds?.length||!level.footprints?.length||
    w*h!==pixels.length||w*h>6e6||walls.length>1200||level.beds.length>100)return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const pct=(p:Point)=>({x:p.x*100/w,y:p.y*100/h});
  const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  const anchors=level.beds.filter(q=>q.length===4).map(q=>{
    const [a,b,c]=q.map(px);
    return {p:mid(a,c),unit:dist(b,c)/44,angle:Math.atan2(c.y-b.y,c.x-b.x)};
  }).filter(b=>b.unit>=.65&&b.unit<=3);
  if(!anchors.length)return level;
  const grey=new Uint8Array(w*h),visited=new Uint8Array(w*h);
  for(let i=0;i<grey.length;i++){
    const c=pixels[i];
    grey[i]=Math.max(c&255,c>>>8&255,c>>>16&255);
    if(grey[i]<178)visited[i]=1;
  }
  const cells:{center:Point;u:number;theta:number;dx:number;dy:number}[]=[];
  const queue=new Int32Array(w*h);
  for(let i=0;i<visited.length;i++){
    if(visited[i])continue;
    let size=1,edge=false;
    queue[0]=i;visited[i]=1;
    for(let j=0;j<size;j++){
      const n=queue[j];
      if(n<w||n>=w*(h-1)||n%w===0||n%w===w-1){edge=true;continue;}
      for(let d=0;d<4;d++){
        const k=n+(d<2?d?1:-1:d===2?w:-w);
        if(!visited[k]){queue[size++]=k;visited[k]=1;}
      }
    }
    if(edge||size<24||size>4000)continue;
    const seed={x:i%w,y:Math.floor(i/w)};
    const near=anchors.reduce((a,b)=>dist(seed,a.p)<dist(seed,b.p)?a:b);
    const {unit:u,angle}=near;
    if(dist(seed,near.p)>260*u||size<32*u*u||size>440*u*u)continue;
    const theta=angle-Math.round(angle/(Math.PI/2))*Math.PI/2;
    const c=Math.cos(theta),s=Math.sin(theta);
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    for(let j=0;j<size;j++){
      const x=queue[j]%w+.5,y=Math.floor(queue[j]/w)+.5;
      const a=c*x+s*y,b=c*y-s*x;
      x0=Math.min(x0,a);x1=Math.max(x1,a);y0=Math.min(y0,b);y1=Math.max(y1,b);
    }
    const dx=x1-x0+1,dy=y1-y0+1;
    const center={x:(c*(x0+x1)-s*(y0+y1))/2,y:(s*(x0+x1)+c*(y0+y1))/2};
    const fill=size/(dx*dy);
    if(fill>=.77&&Math.min(dx,dy)>3*u&&Math.max(dx,dy)<45*u)cells.push({center,u,theta,dx,dy});
    if(cells.length>750)return level;
  }
  const dot=(p:Point,q:Point)=>p.x*q.x+p.y*q.y;
  const sub=(p:Point,q:Point)=>({x:p.x-q.x,y:p.y-q.y});
  const normal=(a:Point)=>({x:-a.y,y:a.x});
  const axis=(t:number)=>({x:Math.cos(t),y:Math.sin(t)});
  const along=(a:Point,v:Point,d:number)=>({x:a.x+v.x*d,y:a.y+v.y*d});
  const sample=(p:Point)=>grey[Math.floor(p.y)*w+Math.floor(p.x)]??255;
  const contains=(q:Point[],p:Point)=>{
    let inside=false;
    for(let i=0,j=q.length-1;i<q.length;j=i++){
      const a=q[i],b=q[j];
      if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
    }
    return inside;
  };
  const excluded=new Set<Point[]>();
  const slab=(p:Point)=>level.footprints!.reduce((v,q)=>v!==(!excluded.has(q)&&contains(q,pct(p))),false);
  const accessories=level as VolumeLevel&{liftWells?:Point[][];liftCars?:Point[][];terracePools?:Point[][]};
  const fixed=[level.beds,level.consoles,level.nightstands,level.wardrobes,level.stairs,level.serviceVoids,
    accessories.liftWells,accessories.liftCars,accessories.terracePools,level.baths,level.tables,level.sofas,
    level.fittings?.map(f=>f.ring)].flatMap(items=>items??[]).map(q=>q.map(px));
  const accesses=[level.doors,level.passages,level.openings,level.sliders,level.slidingAccess,
    level.suiteAccess,level.sideAccess].flatMap(items=>items??[]).map(l=>({a:px(l.a),b:px(l.b)}));
  const crosses=(p:Point,v:Point,length:number,depth:number,{a,b}:{a:Point;b:Point})=>{
    // Clip a segment to the open interior, including centred door spans.
    let lo=0,hi=1;
    for(const dir of [v,normal(v)]){
      const r=dir===v?length:depth,o=dot(sub(a,p),dir),d=dot(sub(b,a),dir);
      if(Math.abs(d)<1e-6){if(Math.abs(o)>=r)return false;continue;}
      lo=Math.max(lo,(-Math.sign(d)*r-o)/d);hi=Math.min(hi,(Math.sign(d)*r-o)/d);
    }
    return hi>lo;
  };
  const blocked=(p:Point,v:Point,l:number,d:number,bank=false)=>(!bank&&!slab(p))||accesses.some(g=>crosses(p,v,l,d,g))||
    fixed.some(q=>contains(q,p)||q.some((a,i)=>crosses(p,v,l,d,{a,b:q[(i+1)%q.length]})));
  const additions:Point[][]=[],voids:Point[][]=[];
  let traces=walls;
  const lines=()=>traces.map(({a,b})=>({a:px(a),b:px(b)}));
  // Some slab outlines follow the blank centres of fitted modules.
  // Restore only small, entirely nested holes inside an evidenced bank
  // or its aisle, away from known circulation and vertical equipment.
  const runs:{p:Point;v:Point;half:number;back:Point;depth:number;u:number}[]=[];
  const restore=(p:Point,v:Point,half:number,d:number,u:number)=>{
    for(const ring of level.footprints!){
      if(ring.length<3||excluded.has(ring)||!ring.every(q=>{
        const r=sub(px(q),p);
        return Math.abs(dot(r,v))<=half+2*u&&Math.abs(dot(r,normal(v)))<=d+2.2*u;
      }))continue;
      if(!level.footprints!.some(parent=>parent!==ring&&ring.every(q=>contains(parent,q))))continue;
      if(fixed.some(q=>q.some(a=>contains(ring,pct(a)))||ring.some(a=>contains(q,px(a)))))continue;
      if(accesses.some(a=>crosses(p,v,half,d,a)))continue;
      excluded.add(ring);
    }
  };
  const used=new Set<typeof cells[number]>();
  for(const cell of cells){
    const {center:p,dx,dy,theta,u}=cell;
    const run=axis(theta+(dx>dy?0:Math.PI/2)),across=normal(run);
    const depth=Math.min(dx,dy),length=Math.max(dx,dy);
    if(depth<9*u||depth>15*u||length<13*u||length>27*u||used.has(cell))continue;
    // A row needs repeated empty framed modules and one continuous backing.
    const group=cells.filter(b=>{
      const r=sub(b.center,p);
      return Math.abs(Math.sin(b.theta-theta))<.055&&Math.abs(dot(r,across))<1.6*u&&
        Math.abs(depth-Math.min(b.dx,b.dy))<2.1*u&&Math.abs(length-Math.max(b.dx,b.dy))<6.2*u&&
        Math.abs(dot(r,run))<4.2*length&&((dx>dy)===(b.dx>b.dy)||Math.abs(b.dx-b.dy)<2*u)&&!used.has(b);
    }).sort((a,b)=>dot(sub(a.center,b.center),run));
    const gap=(i:number)=>dot(sub(group[i].center,group[i-1].center),run)-
      (Math.max(group[i].dx,group[i].dy)+Math.max(group[i-1].dx,group[i-1].dy))/2;
    let left=group.indexOf(cell),right=left;
    while(left>0&&gap(left)>-.7*u&&gap(left)<4.4*u)left--;
    while(right+1<group.length&&gap(right+1)>-.7*u&&gap(right+1)<4.4*u)right++;
    if(left===right||right-left>4)continue;
    const row=group.slice(left,right+1);
    const low=dot(sub(row[0].center,p),run)-Math.max(row[0].dx,row[0].dy)/2;
    const last=row[row.length-1],high=dot(sub(last.center,p),run)+Math.max(last.dx,last.dy)/2;
    const origin=along(p,run,(low+high)/2),half=(high-low)/2;
    if(blocked(origin,run,half-u,depth/2-u,true))continue;
    // Dimension chains and dashed lines can also close a pale region.
    const borders=row.every(b=>{
      const a=Math.max(b.dx,b.dy)/2,d=Math.min(b.dx,b.dy)/2;
      return [run,across].every(v=>[1,-1].every(sign=>{
        let hits=0;
        for(let j=-5;j<=5;j++){
          const base=along(b.center,normal(v),j*(v===run?d:a)/6);
          if([-.3,.2,.7,1.2].some(k=>sample(along(base,v,sign*((v===run?a:d)+u*k)))<121))hits++;
        }
        return hits>=9;
      }));
    });
    if(!borders)continue;
    const weight=(side:number)=>{
      let sum=0;
      for(let j=0;j<20;j++){
        const a=along(origin,run,half*(j-9.5)/10);
        for(let k=0;k<6;k++)if(sample(along(a,across,side*(depth/2+u*(k+.5)*.65)))<149)sum++;
      }
      return sum/20;
    };
    const pos=weight(1),neg=weight(-1);

    if(Math.max(pos,neg)<2.45||Math.min(pos,neg)<1.4||Math.abs(pos-neg)<.55)continue;
    const side=pos>neg?1:-1;
    const backAxis=along({x:0,y:0},across,side);
    const previous=new Set(excluded);
    restore(origin,run,half,depth/2,u);
    if(!slab(origin)){
      for(const q of excluded)if(!previous.has(q))excluded.delete(q);
      continue;
    }
    for(const other of runs){
      const offset=sub(other.p,origin),span=dot(offset,backAxis);
      if(dot(other.back,backAxis)>-.995||Math.abs(dot(offset,run))>2*u||
        Math.abs(half-other.half)>2*u||span> -25*u||span< -38*u)continue;
      const aisle=mid(origin,other.p),clear=(-span-(depth+other.depth)/2)/2;
      if(blocked(aisle,run,half,clear,true))continue;
      let open=true;
      for(let j=-5;j<=5;j++)if(sample(along(aisle,run,half*j/6))<180)open=false;
      if(open)restore(aisle,run,half,clear,u);
    }
    runs.push({p:origin,v:run,half,back:backAxis,depth,u});
    const edge=(x:number,y:number)=>pct(along(along(origin,run,x),across,side*y));
    const front=-depth/2-.55*u,back=depth/2;
    let start=-half;
    for(let i=0;i<row.length;i++){
      const b=row[i],stop=i===row.length-1?half:dot(sub(mid(b.center,row[i+1].center),origin),run);
      additions.push([edge(start,front),edge(stop,front),edge(stop,back),edge(start,back)]);
      start=stop;used.add(b);
    }
    // Remove only enclosed furniture strokes. Preserve a backing, outer
    // returns and any longer wall continuing past the cabinet.
    traces=traces.flatMap(t=>{
      const [a,b]=[t.a,t.b].map(q=>sub(px(q),origin));
      const lo=Math.min(dot(a,run),dot(b,run)),hi=Math.max(dot(a,run),dot(b,run));
      if((t.widthPct??0)*w/100>2.5*u||lo> -half+2*u||hi<half-2*u||
        [a,b].some(q=>Math.abs(dot(q,across)*side-front)>1.4*u))return [t];
      const at=(d:number)=>pct(along(px(t.a),sub(px(t.b),px(t.a)),(d-dot(a,run))/dot(sub(b,a),run)));
      return [...(lo< -half-2*u?[{...t,a:at(lo),b:at(-half)}]:[]),...(hi>half+2*u?[{...t,a:at(half),b:at(hi)}]:[])];
    }).filter(t=>{
      if((t.widthPct??0)*w/100>2.5*u)return true;
      const [a,b]=[t.a,t.b].map(q=>sub(px(q),origin));
      if(Math.max(Math.abs(dot(a,run)),Math.abs(dot(b,run)))>half+1.5*u)return true;
      if(Math.abs(dot(sub(a,b),across))<1.5*u)return Math.abs(dot(mid(a,b),across)*side-front)>1.35*u;
      return Math.abs(dot(sub(a,b),run))>1.5*u||Math.abs(dot(mid(a,b),run))>half-2*u||
        Math.max(Math.abs(dot(a,across)),Math.abs(dot(b,across)))>depth/2+2*u;
    });
  }
  fixed.push(...additions.map(q=>q.map(px)));
  // Small closed recesses require a structural core on a short end.
  // Empty slots alone can also be windows, risers, steps or furniture.
  for(const {center:p,dx,dy,theta,u} of cells){
    const run=axis(theta+(dx>dy?0:Math.PI/2)),across=normal(run);
    const depth=Math.min(dx,dy),length=Math.max(dx,dy);
    if(depth<5*u||depth>9.6*u||length<11*u||length>30*u||
      blocked(p,run,length/2-u,depth/2-.6*u))continue;
    const at=(x:number,y:number)=>along(along(p,run,x),across,y);
    const column=(sign:number)=>{
      let solid=0;
      for(let j=-2;j<=2;j++)for(let k=2;k<=7;k++){
        const ink=sample(at(sign*(length/2+k*u),j*depth/6));
        if(ink>=60&&ink<173)solid++;
      }
      return solid>=22;
    };
    if(!column(-1)&&!column(1))continue;
    const enclosed=[1,-1].every(side=>{
      let count=0;
      for(let j=-8;j<=8;j++)if([0,.6,1.2,1.8].some(k=>sample(at(j*length/18,side*(depth/2+k*u)))<116))count++;
      return count>=14;
    });
    if(!enclosed)continue;
    const x=length/2,y=depth/2;
    voids.push([at(-x,-y),at(x,-y),at(x,y),at(-x,y)].map(pct));
  }
  fixed.push(...voids.map(q=>q.map(px)));
  // Follow thick ink across a missing cross-wall only between two
  // measured parallel supports. A door or a single fine stroke vetoes it.
  const bridges:typeof walls=[];
  const base=lines();
  // Trace the missing sides of a column recess and the back of a bank
  // separately. Stop at an existing parallel leaf or an access.
  const offer=(a:Point,b:Point,u:number,gauge:number,enclosed=false)=>{
    const span=dist(a,b),v={x:(b.x-a.x)/span,y:(b.y-a.y)/span};
    const p=mid(a,b),n=normal(v);
    if(span<5*u||blocked(p,v,span/2-u,.55*u))return;
    if([...base,...bridges.map(t=>({a:px(t.a),b:px(t.b)}))].some(t=>
      Math.abs(dot(sub(t.b,t.a),n))<.25*dist(t.a,t.b)&&crosses(p,v,span/2-u,(enclosed?1.9:4.2)*u,t)))return;
    const steps=Math.ceil(span/u);
    for(let i=1;!enclosed&&i<steps;i++){
      const q=along(a,v,i*span/steps);
      if(![-.5,0,.5].some(d=>sample(along(q,n,d*u))<127))return;
    }
    bridges.push({a:pct(a),b:pct(b),widthPct:gauge*u*100/w});
  };
  for(const q of voids){
    const points=q.map(px);
    const u=anchors.reduce((a,b)=>dist(points[0],a.p)<dist(points[0],b.p)?a:b).unit;
    for(let i=0;i<4;i++){
      const a=points[i],b=points[(i+1)%4],len=dist(a,b);
      const v={x:(b.x-a.x)/len,y:(b.y-a.y)/len},n=normal(v);
      const start=along(along(a,v,-u),n,-u),end=along(along(b,v,u),n,-u);
      // A shaft against a filled pier shares the pier face. Measure the
      // solid band up to the nearest supported axis instead of leaving
      // a slit or building a second detached wall around the recess.
      let thickness=2*u;
      for(const line of base){
        const delta=sub(line.b,line.a),span=dot(delta,v);
        if(Math.abs(span)<len||Math.abs(dot(delta,n))>.075*Math.abs(span))continue;
        const t=dot(sub(mid(a,b),line.a),v)/span;
        if(t<0||t>1)continue;
        const depth=dot(sub(mid(a,b),along(line.a,delta,t)),n);
        if(depth<3*u||depth>8*u||(thickness>2*u&&depth>=thickness))continue;
        let solid=0;
        for(let j=1;j<=7;j++)for(let k=1;k<=5;k++){
          if(sample(along(along(a,v,len*j/8),n,-depth*k/6))<164)solid++;
        }
        if(solid>=30&&!blocked(along(mid(a,b),n,-depth/2),v,len/2,depth/2-.2*u))thickness=depth;
      }
      const offset=u-thickness/2;
      offer(along(start,n,offset),along(end,n,offset),u,thickness/u,true);
    }
  }
  for(const {p,v,half,back,depth,u} of runs){
    const center=along(p,back,depth/2+1.25*u);
    const aisle=runs.some(r=>dot(r.back,back)<-.995&&Math.abs(dot(sub(p,r.p),v))<2*u&&dist(p,r.p)<39*u);
    if([-1,1].every(d=>{
      let hits=0;
      for(let j=-9;j<=9;j++)if(sample(along(along(center,v,j*half/10),back,d*(aisle ? .55 : .76)*u))<(aisle?192:168))hits++;
      return hits>=(aisle?13:15);
    }))offer(along(center,v,-half),along(center,v,half),u,2.5,aisle);
  }
  const recovered=[...additions,...voids].map(q=>mid(px(q[0]),px(q[2])));
  if(recovered.length&&base.length<=520)for(const a of base){
    const len=dist(a.a,a.b);
    if(len<5)continue;
    const v={x:(a.b.x-a.a.x)/len,y:(a.b.y-a.a.y)/len},r=normal(v);
    const near=anchors.reduce((b,c)=>dist(a.a,b.p)<dist(a.a,c.p)?b:c);
    const u=near.unit;
    if(dist(a.a,near.p)>260*u||len>240*u||Math.abs(Math.sin(4*(Math.atan2(v.y,v.x)-near.angle)))>.14)continue;
    for(const dir of [-1,1]){
      const ray=along({x:0,y:0},r,dir);
      let last=-Infinity;
      for(let alongWall=0;alongWall<=len+.2;alongWall+=u*.75){
        if(alongWall-last<5*u)continue;
        const origin=along(a.a,v,alongWall);
        const ink=(x:number,y:number)=>sample(along(along(origin,ray,x*u),v,y*u))<148;
        if(!ink(4,0)||!ink(8,0)||!ink(6,-.55)||!ink(6,.55))continue;
        let reach=Infinity;
        for(const b of base){
          if(b===a||dist(b.a,b.b)<5*u)continue;
          const delta=sub(b.b,b.a),span=dot(delta,v);
          if(Math.abs(dot(delta,ray))>.045*Math.abs(span)||Math.abs(span)<1)continue;
          const t=dot(sub(origin,b.a),v)/span;
          if(t< -1.6*u/Math.abs(span)||t>1+1.6*u/Math.abs(span))continue;
          const d=dot(sub(along(b.a,delta,t),origin),ray)/u;
          if(d>2&&d<reach)reach=d;
        }
        if(reach<12||reach>68||!recovered.some(p=>dist(p,origin)<90*u))continue;
        // A swinging door often leaves a fine arc or threshold between
        // two short masonry returns. Require an actual loss of wall width.
        if(reach>25){
          const thick=(i:number)=>ink(i,-.8)&&ink(i,0)&&ink(i,.8);
          let left=1,right=reach-1;
          while(left<reach-1&&thick(left))left+=.5;
          while(right>left&&thick(right))right-=.5;
          const gap=right-left;
          if(gap>12&&gap<26&&Math.max(left,reach-right)>8){
            let light=0;
            for(let j=1;j<=10;j++)if(!ink(left+gap*j/11,-1)||!ink(left+gap*j/11,1))light++;
            if(light>=9){
              if(left>10)offer(origin,along(origin,ray,(left-.25)*u),u,2.1);
              if(reach-right>10)offer(along(origin,ray,(right+.25)*u),along(origin,ray,reach*u),u,2.1);
            }
          }
        }
        const scores=[];
        for(let row=-4;row<=4;row++){
          let dark=0;
          for(let j=0;j<20;j++)if(ink(2+(reach-4)*j/19,row*.6))dark++;
          scores.push(dark);
        }
        if(scores[4]<20)continue;
        let l=4,t=4;
        while(l>0&&scores[l-1]>=17)l--;
        while(t<8&&scores[t+1]>=17)t++;
        if(t-l<3||t-l>7)continue;
        let gap=false;
        for(let i=2;i<reach-2;i+=.55){
          const center=(l+t-8)*.3;
          if(!ink(i,center)||(!ink(i,center-.92)&&!ink(i,center+.92))){gap=true;break;}
        }
        if(gap)continue;
        const start=along(origin,v,(l+t-8)*.3*u),end=along(start,ray,reach*u);
        const p=mid(start,end),half=(reach/2-1.6)*u;
        // A broad fill or a second nearby outline is a pier or existing
        // wall face, not evidence for a new parallel partition.
        if([-1,1].some(side=>{
          let clear=0;
          for(let j=2;j<=14;j++)if(sample(along(along(start,ray,reach*u*j/16),v,side*3.1*u))>176)clear++;
          return clear<8;
        }))continue;
        if(blocked(p,ray,half,1.3*u))continue;
        if(base.some(b=>crosses(p,ray,half,3.8*u,b))||
          bridges.some(b=>crosses(p,ray,half,3.8*u,{a:px(b.a),b:px(b.b)})))continue;
        bridges.push({a:pct(start),b:pct(end),widthPct:Math.min(3.2,(t-l+1)*.6)*u*100/w});
        last=alongWall;
      }
    }
  }
  if(bridges.length>60)return level;
  return additions.length||voids.length||bridges.length?{...level,structuralWalls:[...traces,...bridges],
    ...(excluded.size?{footprints:level.footprints.filter(q=>!excluded.has(q))}:{}),
    ...(additions.length?{wardrobes:[...level.wardrobes??[],...additions]}:{}),
    ...(voids.length?{serviceVoids:[...level.serviceVoids??[],...voids]}:{})}:level;
}
