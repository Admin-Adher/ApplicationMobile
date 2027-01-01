import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

// Mirrored wet cores next to a shared lobby. A verified entry supplies the
// local axes. Symmetry limits the search, every wall and access must also
// be visible on this floor. Dimensions are corroboration only.
export function mirroredPartitions(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,footprints:rings,doors,beds}=level;
  if(level.purpose||!walls?.length||walls.length>512||!rings?.length||rings.length>96||
    rings.reduce((n,r)=>n+r.length,0)>4096||!lines?.length||lines.length>3500||
    !doors?.length||doors.length>64||!beds||beds.length<2||beds.length>96||
    Math.min(w,h)<600||Math.max(w,h)>2400||pixels.length!==w*h||
    !(Math.abs(w*level.height/(h*level.width)-1)<.005))return level;
  const fixed=[...level.rails??[],...level.openings??[],...level.sliders??[],...level.passages??[],
    ...level.thresholds??[],...level.jambs??[],...level.halls??[],...level.sideAccess??[],...level.suiteAccess??[],
    ...level.slidingAccess??[],...level.posts??[],...level.panelTracks??[],...level.swingPairs??[]];
  const objects=[...level.stairs??[],...beds,...level.baths??[],...level.toilets??[],...level.bidets??[],
    ...level.basins??[],...level.sofas??[],...level.chairs??[],...level.tables??[],...level.decks??[],
    ...level.wardrobes??[],...level.nightstands??[],...level.consoles??[],...level.fittings?.map(f=>f.ring)??[]];
  if(fixed.length>480||objects.length>512)return level;
  const remove=new Set<WallTrace>(),extra:WallTrace[]=[],swings:WallTrace[]=[],access:WallTrace[]=[];
  for(const entry of doors)for(const origin of [entry.a,entry.b])for(const sign of [-1,1]){
    const end=origin===entry.a?entry.b:entry.a;
    const ox=origin.x*w/100,oy=origin.y*h/100,dx=end.x*w/100-ox,dy=end.y*h/100-oy,D=Math.hypot(dx,dy);
    if(!(D>=15&&D<=28))continue;
    const c=dx/D,s=dy/D;
    const xy=(p:Point)=>{
      const x=p.x*w/100-ox,y=p.y*h/100-oy;
      return {x:x*c+y*s,y:sign*(y*c-x*s)};
    };
    const point=(x:number,y:number)=>({x:(ox+c*x-sign*s*y)*100/w,y:(oy+s*x+sign*c*y)*100/h});
    const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
    const box=(q:WallTrace)=>{
      const a=xy(q.a),b=xy(q.b);
      return {q,l:Math.min(a.x,b.x),r:Math.max(a.x,b.x),t:Math.min(a.y,b.y),b:Math.max(a.y,b.y)};
    };
    const local=walls.map(box),rows=local.filter(p=>p.b-p.t<1),cols=local.filter(p=>p.r-p.l<1);
    const one=<T>(q:T[])=>q.length===1?q[0]:undefined;
    const jamb=one(rows.filter(p=>Math.abs(p.t)<1&&Math.abs(p.r)<1&&p.l< -D*.15&&p.l> -D*.55));
    const opposite=one(rows.filter(p=>Math.abs(p.t)<1&&Math.abs(p.l-D)<1&&p.r>D*1.6&&p.r<D*2.7));
    if(!jamb||!opposite)continue;
    const inner=one(cols.filter(p=>Math.abs(p.l-jamb.l)<1&&p.b>2*D&&p.t< -D));
    const outer=one(cols.filter(p=>p.r<opposite.r+1&&p.l>opposite.r-7&&p.b>4*D&&Math.abs(p.t)<D*.45));
    const side=one(cols.filter(p=>p.r< -2*D&&p.l> -3.4*D&&p.t< -D&&p.b>D));
    if(!inner||!outer||!side)continue;
    const L=side.l,R=outer.l,M=inner.l;
    const seam=one(rows.filter(p=>p.t< -D*.5&&p.t> -D*1.5&&p.l<L+2&&Math.abs(p.r)<3));
    const divider=one(rows.filter(p=>p.t>2.7*D&&p.t<4.6*D&&p.l<L+2&&Math.abs(p.r)<4));
    if(!seam||!divider)continue;
    const top=one(rows.filter(p=>p.t< -8*D&&p.t> -14*D&&Math.abs(p.l-L)<D*.55&&p.r>R-2));
    const bottom=one(rows.filter(p=>p.t>7*D&&p.t<12*D&&Math.abs(p.l-L)<D*.55&&Math.abs(p.r-R)<7));
    if(!top||!bottom)continue;
    const T=top.t,B=bottom.t,H=divider.t,C=seam.t;
    const within=(p:Point)=>p.x>L&&p.x<R&&p.y>T&&p.y<B;
    const sleeping=beds.map(q=>q.map(xy)).filter(q=>q.length===4&&q.every(within));
    if(!sleeping.some(q=>q.every(p=>p.y>H))||!sleeping.some(q=>q.every(p=>p.y<2*C-H)))continue;
    if(!lines.some(([x,y,t])=>{
      const p=xy({x,y});
      return p.x>0&&p.x<D&&p.y>2*C-H&&p.y<C-D&&typeof t==='string'&&/^\d[.,]\d{1,2}$/.test(t.trim());
    }))continue;
    // The full outside edge has to be present in a single observed slab.
    if(!one(rings.filter(r=>{
      const q=r.map(xy).filter(p=>p.x<L+1&&p.x>L-D*.65);
      return [T,C,B].every(y=>q.some(p=>Math.abs(p.y-y)<D));
    })))continue;
    const v=(x:number,y:number)=>{
      const i=Math.floor(ox+c*x-sign*s*y),j=Math.floor(oy+s*x+sign*c*y);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const a=pixels[j*w+i];
      return Math.max(a&255,a>>>8&255,a>>>16&255);
    };
    const mean=(a:number,b:number,fn:(x:number)=>number)=>{
      let sum=0,n=0;
      for(let x=Math.ceil(a);x<=b;x++){sum+=fn(x);n++;}
      return n?sum/n:255;
    };
    const darkest=(a:number,b:number,score:(x:number)=>number)=>{
      let y=Math.round(a),best=Infinity;
      for(let x=Math.ceil(a);x<=b;x++){const q=score(x);if(q<best){best=q;y=x;}}
      return y;
    };
    const stripe=(a:number,b:number,y:number,r=1)=>mean(a,b,x=>mean(-r,r,j=>v(x,y+j)));
    const full=(x:number,y:number,Y:number)=>{
      let gap=0,good=0;
      for(let i=Math.ceil(y);i<=Y;i++){
        let marks=0;
        for(let j=-4;j<=4;j++)if(v(x+j,i)<170)marks++;
        if(marks>=2){gap=0;good++;}else if(++gap>2)return false;
      }
      return good>.93*(Y-y);
    };
    const A=darkest(2*C-H-.35*D,2*C-H+.35*D,y=>stripe(L+3,M-2,y,3));
    const E=darkest(C-D,C-.3*D,y=>stripe(1,R-2,y));
    if([A,C,H].some(y=>stripe(L+3,M-2,y,2)>128)||stripe(1,R-2,E)>128||
      !full(L,T,B)||!full(R,T,E)||!full(R,0,B)||!full(M,A,H))continue;
    // Verify both the quarter circle and the leaf. The centre of the swing
    // must stay clear of furniture, black fills and competing strokes.
    const dark=(x:number,y:number)=>Math.min(v(x,y),v(x-1,y),v(x+1,y),v(x,y-1),v(x,y+1))<150;
    const arc=(x:number,y:number,r:number,side:number,turn:number)=>{
      let curve=0,leaf=0,clear=0;
      for(let i=1;i<12;i++){
        const a=i*Math.PI/24,u=side*r*Math.cos(a),t=turn*r*Math.sin(a);
        if(dark(x+u,y+t))curve++;
        if(dark(x,y+turn*r*i/12))leaf++;
        if(v(x+.55*u,y+.55*t)>192)clear++;
      }
      return curve>=9&&leaf>=9&&clear>=7;
    };
    const entryArc=(y:number,turn:number)=>[D,D+1,D+2,D+3].some(r=>arc(0,y,r,1,turn));
    if(!entryArc(0,1)||!entryArc(E,-1))continue;
    const panels:WallTrace[]=[],gaps:WallTrace[]=[],leaves:WallTrace[]=[];
    for(const limit of [A,H]){
      const direction=Math.sign(limit-C),depth=Math.abs(limit-C);
      const partition=(lo:number,hi:number)=>{
        const offset=darkest(lo*depth,hi*depth,d=>stripe(L+3,M-1,C+direction*d));
        return C+direction*offset;
      };
      const wc=partition(.21,.41),shower=partition(.56,.8);
      for(const row of [wc,shower]){
        const turn=row===wc?-direction:direction;
        if(stripe(L+3,M-1,row)>143)continue;
        let found=false;
        for(let hinge=Math.round(M-.26*D);hinge<=M-.1*D&&!found;hinge++)
          for(let r=Math.round(.8*D)-1;r<=.87*D&&!found;r++){
            if(!arc(hinge,row,r,-1,turn))continue;
            panels.push(line(L,row,hinge-r,row),line(hinge,row,M,row));
            leaves.push(line(hinge,row,hinge-r,row));
            found=true;
          }
      }
      // A lighter run between two dark jambs gives the clear passage
      // along the vanity. No swing, glazing or door type is assumed.
      let from=0,to=0,start=0;
      for(let y=Math.round(Math.min(wc,shower))+2;y<=Math.max(wc,shower)-1;y++){
        const gray=mean(0,5,j=>v(M+j,y));
        if(gray<70||gray>160){start=0;continue;}
        if(!start)start=y;
        if(y-start>to-from){from=start;to=y;}
      }
      if(to-from<D*.65||to-from>D*1.4)continue;
      panels.push(line(M,Math.min(C,limit),M,from),line(M,to,M,Math.max(C,limit)));
      gaps.push(line(M,from,M,to));
    }
    if(leaves.length!==4||gaps.length!==2)continue;
    // The two returns beside the bedroom entrances are optional, since a
    // casework outline can abut only one of them. Require an ink band on
    // both sides and leave the full opening to the bathroom corridor.
    const returns=[A,H].map(y=>darkest(y-4,y+4,r=>stripe(D+2,R-3,r)));
    if(returns.every(y=>stripe(D+2,R-3,y)<122&&stripe(3,D-4,y)>126)){
      for(const row of returns)panels.push(line(D,row,R,row));
    }
    let tip=E;
    while(tip<outer.t-.95*D&&mean(0,4,x=>v(R+x,tip+1))<120)tip++;
    if(outer.t-tip<.85*D||mean(tip+1,outer.t-1,y=>mean(-1,4,x=>v(R+x,y)))<142)continue;
    const protectedZone=({l,r,t,b}:ReturnType<typeof box>)=>l<R+3&&r>L-4&&t<B-2&&b>T+2;
    if([...fixed,...doors.filter(q=>q!==entry),...extra].some(q=>protectedZone(box(q))))continue;
    const modifications=[line(L,T,L,B),line(R,T,R,tip),line(R,outer.t,R,B),line(L,A,M,A),
      line(M,E,0,E),line(D,E,R,E),...panels];
    if(top.l>L+1)modifications.push(line(L,T,top.l,T));
    if(bottom.l>L+1)modifications.push(line(L,B,bottom.l,B));
    const proposed=[...modifications,...leaves,...gaps,line(0,E,D,E)].map(box);
    const busy=objects.some(r=>{
      const q=r.map(xy);
      const l=Math.min(...q.map(p=>p.x)),t=Math.min(...q.map(p=>p.y));
      const b=Math.max(...q.map(p=>p.y)),right=Math.max(...q.map(p=>p.x));
      return proposed.some(a=>a.r>l-1&&a.l<right+1&&a.t<b+1&&a.b>t-1);
    });
    if(busy)continue;
    // Oblique callouts can run through a shower. Only drop the spurious
    // trace if the same thin stroke continues well *outside* the slab.
    const leader=(p:ReturnType<typeof box>)=>{
      if(p.r-p.l<1.6*D||p.b-p.t<3||p.b-p.t>8||p.l>L||p.r<M)return false;
      const a=xy(p.q.a),b=xy(p.q.b),slope=(b.y-a.y)/(b.x-a.x);
      return mean(L-2*D,L-.6*D,x=>{
        const y=a.y+slope*(x-a.x);
        return Math.min(v(x,y),v(x,y+1),v(x,y-1))>=75?3:v(x,y-3)>180&&v(x,y+4)>180?0:1;
      })<.3;
    };
    const change=local.filter(p=>{
      if(!protectedZone(p)||p.q===jamb.q||p.q===opposite.q)return false;
      const flank=(p.t>=T-1&&p.b<=B+1&&p.r-p.l<4.5&&(p.l>L-7&&p.r<L+4||p.l>R-4&&p.r<R+3)&&p.b-p.t>D);
      const bath=p.l>=L-8&&p.r<2&&p.t>A+4&&p.b<H-4&&
        ((p.l<L+3||p.r>M-1)&&leaves.some(q=>Math.abs(p.t-xy(q.a).y)<3&&Math.abs(p.b-xy(q.a).y)<3)||leader(p));
      return flank||bath||p.q===inner.q;
    });
    if(change.some(p=>'widthPct' in p.q)||local.some(p=>!change.includes(p)&&protectedZone(p)&&p.q!==jamb.q&&p.q!==opposite.q&&
      p.q!==seam.q&&p.q!==divider.q&&p.l<R-3&&p.r>L+4&&p.t>T-1))continue;
    for(const p of change)remove.add(p.q);
    extra.push(...modifications);
    swings.push(...leaves,line(0,E,D,E));access.push(...gaps);
    if(extra.length>96)return level;
  }
  return !extra.length?level:{...level,structuralWalls:[...walls.filter(q=>!remove.has(q)),...extra],
    doors:[...doors,...swings],slidingAccess:[...level.slidingAccess??[],...access]};
}
