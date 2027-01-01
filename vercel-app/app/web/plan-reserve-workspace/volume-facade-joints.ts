import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Segment={a:Point;b:Point;widthPct?:number};
type FacadeLevel=VolumeLevel&{bedroomInsets?:Point[][]};
const {abs,min,max,floor}=Math;

// Replace only one continuous exterior excursion, never clip an entire
// drawing to a box. Keep detached buildings, interior rings and returns.
function rejoin(ring:Point[],inside:(p:Point)=>boolean,bridge:(a:Point,b:Point)=>Point[]|undefined){
  const starts=ring.flatMap((p,i)=>inside(p)&&!inside(ring[(i+ring.length-1)%ring.length])?[i]:[]);
  if(starts.length!==1)return;
  const i=starts[0],tail=ring.slice(i).concat(ring.slice(0,i));
  const next=tail.findIndex(p=>!inside(p));
  if(next<2||tail.length-next<3)return;
  const patch=bridge(tail[tail.length-1],tail[next]);
  if(!patch)return;
  return [...patch,...tail.slice(next)];
}

// On orthogonal sheets a thin line through a curtain or a sloping roof
// is not sufficient evidence for a new wall. Require the two long faces,
// the return on the same sheet and the adjacent room before changing it.
export function facadeJoints(sheet:SheetPixels,level:FacadeLevel):VolumeLevel {
  const {pixels,width:w,height:h}=sheet;
  if(level.purpose||level.cover||!level.beds?.length||level.beds.length>80||!level.structuralWalls?.length||
    level.structuralWalls.length>900||!level.footprints?.length||!level.consoles?.length||
    min(w,h)<200||max(w,h)>4200||pixels.length!==w*h)return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const p=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const line=(x:number,y:number,r:number,s:number,g:number)=>({a:p(x,y),b:p(r,s),widthPct:100*g/w});
  const bounds=(q:Point[])=>{
    const a=q.map(px),xs=a.map(v=>v.x),ys=a.map(v=>v.y);
    return {x:min(...xs),r:max(...xs),y:min(...ys),s:max(...ys)};
  };
  const extent=<T extends Segment>(t:T)=>({...bounds([t.a,t.b]),t});
  const walls=level.structuralWalls.map(extent);
  const screens=[...level.sliders??[],...level.openings??[]].map(extent);
  const access=[...level.doors??[],...level.passages??[],...level.halls??[],...level.slidingAccess??[],
    ...level.suiteAccess??[],...level.sideAccess??[],...level.panelTracks??[],...level.thresholds??[]].map(extent);
  const beds=level.beds.filter(q=>q.length===4&&px(q[2]).x-px(q[0]).x>26&&abs(px(q[1]).x-px(q[0]).x)<.6).map(bounds);
  const consoles=level.consoles.slice();
  const desks=level.consoles.filter(q=>q.length===4).map(q=>({...bounds(q),q}));
  const tone=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return 0;
    const c=pixels[floor(y)*w+floor(x)];
    return 1-max(c&255,c>>>8&255,c>>>16&255)/255;
  };
  function scan(a:number,b:number,score:(t:number)=>number,required:number){
    let best=required,at=NaN;
    for(let i=floor(a)+.5;i<=b;i++){
      const n=score(i);
      if(n>best){at=i;best=n;}
    }
    return at;
  }
  const along=(lo:number,hi:number,test:(t:number)=>number)=>{
    let n=0;for(let i=0;i<48;i++)n+=test(lo+(hi-lo)*(i+.5)/48);return n/48;
  };
  const vertical=(x:number,a:number,b:number)=>along(a,b,y=>tone(x,y));
  const horizontal=(y:number,a:number,b:number)=>along(a,b,x=>tone(x,y));
  const replace=new Set<Segment>(),add:Segment[]=[],drop=new Set<Segment>();
  let rings=level.footprints.slice(),insets=level.bedroomInsets;
  const glass:NonNullable<VolumeLevel['openings']>=[];
  const pane=(x:number,y:number,s:number,g:number)=>glass.push({a:p(x,y),b:p(x,s),glassPct:100*g/w});
  const sliders=[...level.sliders??[]];
  const fixRing=(inside:(q:Point)=>boolean,join:(a:Point,b:Point)=>Point[]|undefined)=>{
    const matches=rings.map(q=>rejoin(q,a=>inside(px(a)),(a,b)=>join(px(a),px(b))));
    if(matches.filter(Boolean).length!==1)return false;
    rings=rings.map((q,i)=>matches[i]??q);return true;
  };

  for(const bed of beds){
    const u=(bed.r-bed.x)/43;
    if(u<.7||u>1.6)continue;
    const bedWidth=(bed.s-bed.y)/u;
    const cy=(bed.y+bed.s)/2;
    const desk=desks.find(d=>d.x>bed.x+65*u&&d.r<bed.x+102*u&&d.y<cy&&d.s>cy);
    if(!desk)continue;
    if(bedWidth>24&&bedWidth<35){
      const other=beds.find(q=>q!==bed&&abs(q.x-bed.x)<6*u&&q.y>bed.y+37*u&&q.y<bed.y+50*u&&abs(q.s-q.y-bedWidth*u)<3*u);
      if(!other)continue;
      const front=sliders.findIndex(t=>{
        const a=extent(t);return abs(a.x-bed.x)<10*u&&abs(a.r-desk.r)<6*u&&a.s-a.y<u&&a.y<cy-24*u&&a.y>cy-46*u;
      });
      if(front<0)continue;
      const face=extent(sliders[front]),top=face.y;
      const back=walls.find(t=>t.s-t.y<u&&t.x<bed.x-6*u&&t.r>bed.r&&t.r<desk.x-10*u&&t.y>other.s+7*u&&t.y<other.s+26*u);
      if(!back)continue;
      const base=back.y;
      const bath=walls.find(t=>abs(t.y-base)<4*u&&t.s>base+14*u&&t.r-t.x<u&&abs(t.x-back.x)<4*u);
      const head=walls.find(t=>t.r-t.x<u&&abs(t.x-face.x)<4*u&&abs(t.y-top)<5*u&&abs(t.s-base)<5*u);
      const end=walls.find(t=>t.r-t.x<u&&abs(t.x-face.r)<4*u&&t.y<top-2*u&&t.y>top-14*u&&t.s>base);
      if(!bath||!head||!end||bath.x>head.x-7*u||bath.x<head.x-15*u||
         [...access,...screens].some(t=>t.y<base-u&&t.s>top+u&&t.x<bed.x+u&&t.r>bath.x-2*u))continue;
      const outer=scan(bath.x-2*u,bath.x+u,x=>vertical(x,top,base+15*u),.69);
      const inner=scan(head.x-1*u,head.x+u,x=>vertical(x,top+5*u,base-5*u),.55);
      let edge=scan(top-24*u,top-12*u,y=>horizontal(y,outer,inner),.70);
      while(edge>top-24*u&&horizontal(edge-1,outer,inner)>.6)edge--;
      if(!Number.isFinite(outer+inner+edge)||inner-outer<7*u||inner-outer>14*u||
        vertical(outer,edge,top)<.6||horizontal(base,inner,back.r)<.35||
        vertical(end.x,top+5*u,base)<.56||vertical(outer-3*u,top,base)>.35)continue;
      const left=outer-.5,right=inner+.5,mid=(left+right)/2;
      if(!fixRing(q=>q.x>left-4*u&&q.x<bed.x+22*u&&q.y>=edge-3*u&&q.y<base+2*u,(a,b)=>{
        if(abs(a.x-left)>4*u||a.y<base||b.x<bed.r||abs(b.y-top)>10*u)return;
        return [p(left,base+u),p(left,edge),p(right,edge),p(right,b.y)];
      }))continue;
      [head,end,back,bath].forEach(t=>replace.add(t.t));
      // The dashed projection in front of two neighbouring bays may
      // staircase the slab halfway across a continuous sill. Require
      // repeated tiny steps, clear space and a solid jamb at the far end.
      const adjacent=screens.find(t=>abs(t.x-end.x)<5*u&&abs(t.y-top)<3*u&&
        t.s-t.y<u&&t.r-t.x>60*u&&t.r-t.x<205*u);
      if(adjacent){
        const post=scan(adjacent.r-6*u,adjacent.r+2*u,x=>vertical(x,edge+u,top-5*u),.8);
        const sill=scan(top-6*u,top-2*u,y=>horizontal(y,right+u,post-u),.78);
        const clear=horizontal((edge+top)/2,right+u,post-u)<.17;
        const blocked=[...access,...screens,...walls].some(t=>!replace.has(t.t)&&t.x>right+u&&t.x<post-u&&
          t.s>edge+3*u&&t.y<sill-u&&t.s-t.y>4*u);
        if(Number.isFinite(post+sill)&&clear&&!blocked&&horizontal(edge,post,post+6*u)>.57){
          fixRing(q=>q.x>right-u&&q.x<post&&q.y>edge-2*u&&q.y<top-u,(a,b)=>{
            if(abs(a.x-left)>u||abs(a.y-edge)>u||abs(b.y-edge)>2*u||b.x<post)return;
            const steps=rings.flat().map(px).filter(q=>q.x>end.x&&q.x<post&&abs(q.y-edge)<1.8*u);
            if(steps.length<8||!steps.every((q,i)=>!i||q.x>=steps[i-1].x-u))return;
            return [p(right,edge),p(right,sill),p(post,sill),p(post,b.y)];
          });
        }
      }
      const g=2*(bath.x-left);
      const foot=walls.find(t=>t.x>back.r&&abs(t.r-end.x)<2*u&&t.s-t.y<u&&t.y>base+32*u&&t.y<end.s&&t.y>end.s-11*u);
      const toe=foot&&access.some(t=>abs(t.r-foot.x)<u&&abs(t.y-foot.y)<u)?foot.y+(foot.t.widthPct??0)*w/200:end.s;
      add.push(line(mid,edge,mid,base,right-left),line(left,base,back.r,base,4*u),
        line(bath.x,base,bath.x,bath.s,g),line(end.x,top,end.x,toe,2.4*u));
      // Three telescoping leaves show two distinct drops in the
      // central rail. Compare both sides of each joint, not the span
      // alone. A uniform sill or four equal steps must stay unchanged.
      const rail=(f:number)=>{
        const x=right+f*(end.x-right);
        return (horizontal(top,x-2*u,x+2*u)+horizontal(top-u,x-2*u,x+2*u))/2;
      };
      const thirds=[.33,.66].every(f=>rail(f-.042)-rail(f+.042)>.066)&&
        [.25,.5,.75].every(f=>rail(f-.035)-rail(f+.035)<.065);
      sliders[front]={...sliders[front],a:p(right,top),b:p(end.x,top),...(thirds?{panels:3}:{})};
      // Read the fine end of the hatch separately from the dark return
      // behind the desk. A lamp cannot serve as the end of the worktop.
      const cap=walls.find(t=>t.s-t.y<u&&abs(t.r-end.x)<u&&t.x<desk.x&&
        t.x>desk.x-9*u&&t.y>desk.s+2*u&&t.y<desk.s+8*u);
      const support=(y:number)=>horizontal(y,desk.x+u,desk.r-u);
      const nose=scan(top+8*u,top+13*u,support,.205);
      const heel=scan(desk.s-u,desk.s+2*u,support,.68);
      if(cap&&Number.isFinite(nose+heel)&&nose<desk.y&&cap.y-heel>2*u&&cap.y-heel<6*u&&
         support(nose+2*u)<.16&&support(heel-2*u)<.19&&
         vertical(desk.x,nose,heel)>.16&&vertical(end.x-2*u,nose,heel)>.26&&
         ![...access,...screens].some(q=>q.r>desk.x&&q.x<end.x&&q.s>nose&&q.y<cap.y)&&
         !walls.some(t=>t!==cap&&t!==end&&t.r>desk.x&&t.x<end.x&&t.s>nose&&t.y<cap.y)){
        const rear=end.x-1.2*u,lip=rear-(desk.r-desk.x);
        replace.add(cap.t);
        const far=cap.y+(cap.t.widthPct??0)*w/200;
        const tip=scan(cap.x-4*u,cap.x,x=>vertical(x,heel,cap.y),.5);
        add.push(line(Number.isFinite(tip)?tip:cap.x,(heel+far)/2,end.x,(heel+far)/2,far-heel));
        consoles[level.consoles.indexOf(desk.q)]=[p(rear,heel),p(rear,nose-.25),p(lip,nose-.25),p(lip,heel)];
      }
      insets=insets?.map(q=>{
        const d=bounds(q);
        return abs(d.y-top)<4*u&&abs(d.x-head.x)<4*u&&abs(d.s-base)<5*u?
          [p(right,top),p(right,base),p(end.x,base),p(end.x,top)]:q;
      });
    }
    if(bedWidth<36||bedWidth>48)continue;
    // The terrace has two parallel long lines. The outer one ends at
    // the jamb. A section mark pierces both and continues onto a hatch.
    // A prepared drawing can split both long edges at the pool corners.
    // Read through the splits only when the ink continues across each join.
    const bottom=walls.find(t=>t.s-t.y<u&&t.x<bed.x-8*u&&t.x>bed.x-33*u&&t.r>desk.r-6*u&&t.y>cy+67*u&&t.y<cy+96*u);
    if(!bottom)continue;
    const edge=bottom.y;
    const alongEdge=walls.filter(t=>t.s-t.y<1.5*u&&abs(t.y-edge)<3*u&&t.x>=bottom.x-2*u&&t.r-t.x>16*u);
    const across=alongEdge.filter(t=>t.r>desk.r+170*u&&t.r<desk.r+360*u).sort((a,b)=>a.r-b.r)[0];
    if(!across)continue;
    const opposite=walls.find(t=>abs(t.x-across.r)<5*u&&t.r-t.x<u&&abs(t.s-edge)<5*u&&t.y<edge-67*u);
    if(!opposite)continue;
    const nearRail=walls.find(t=>t.s-t.y<u&&abs(t.x-desk.r)<14*u&&t.r>desk.r+62*u&&t.y>edge-23*u&&t.y<edge-9*u);
    // A recessed pool can leave an entire central span free of walls.
    // The outer runs and the opposite return must bound the same clear
    // span. Validate both drawn lines, but never fill the opening with wall.
    const farRail=walls.find(t=>t.s-t.y<u&&abs(t.r-opposite.x)<6*u&&abs(t.x-across.x)<6*u&&
      t.y>edge-23*u&&t.y<edge-9*u&&t.r-t.x>64*u);
    const gap=across.x-bottom.r;
    const pool=!!farRail&&gap>65*u&&gap<195*u&&abs(bottom.r-desk.r)<16*u&&
      !alongEdge.some(t=>t!==bottom&&t!==across&&t.r>bottom.r+u&&t.x<across.x-u);
    const rail=pool?{...farRail!,x:bottom.r}:nearRail;
    if(!rail)continue;
    const sidePane=screens.find(t=>abs(t.x-desk.r)<11*u&&t.r-t.x<u&&abs(t.s-rail.y)<9*u&&t.s-t.y>31*u);
    const split=across!==bottom||abs(rail.r-opposite.x)>6*u;
    const otherPane=screens.find(t=>t.r-t.x<u&&t.x>bed.x-17*u&&t.x<bed.x&&abs(t.s-rail.y)<9*u&&t.s-t.y>31*u);
    if(split&&(!sidePane||!otherPane))continue;
    const base=split?scan(rail.y-4*u,rail.y+4*u,y=>horizontal(y,bed.x,opposite.x),.62):rail.y;
    if(!Number.isFinite(base))continue;
    const innerRuns=walls.filter(t=>t.s-t.y<1.5*u&&abs(t.y-base)<5*u&&t.x>=desk.r-10*u&&t.r-t.x>16*u);
    function contiguous(runs:typeof walls,start:number,y:number){
      let end=start;
      for(const q of runs.slice().sort((a,b)=>a.x-b.x)){
        if(q.x>opposite!.x+u||q.r<=start)continue;
        if(q.x>end+10*u||q.r>opposite!.x+6*u||horizontal(y,max(start,q.x),q.r)<.54)return false;
        if(q.x>end+u&&horizontal(y,end,q.x)<.45)return false;
        if(end>start&&horizontal(y,end-4*u,end+4*u)<.48)return false;
        end=max(end,q.r);
      }
      return abs(end-opposite!.x)<6*u;
    }
    if(pool){
      const solid=(y:number)=>[0,1,2,3,4,5].every(i=>horizontal(y,bottom.r+gap*i/6,bottom.r+gap*(i+1)/6)>.53);
      if(!solid(edge)||!solid(base)||horizontal(edge,bed.x,bottom.r)<.58||
        horizontal(edge,across.x,opposite.x)<.58||horizontal(base,across.x,opposite.x)<.58)continue;
    }else if(split&&(!contiguous(alongEdge,bed.x,edge)||!contiguous(innerRuns,rail.x,base)))continue;
    const cut=walls.find(t=>t.r-t.x<u&&abs(t.x-rail.x)<(split?16:9)*u&&abs(t.x-desk.r)<11*u&&t.y<base+6*u&&t.y>base-53*u&&t.s>edge+18*u&&t.s<edge+65*u);
    const jamb=walls.find(t=>t.r-t.x<u&&abs(t.x-desk.r)<13*u&&t.x>rail.x+u&&t.y<cy-30*u&&t.s>base-5*u&&t.s<edge)
      ??(sidePane&&walls.find(t=>t!==cut&&abs(t.x-sidePane.x)<8*u&&t.r-t.x<u&&abs(t.y-base)<7*u&&t.s<=base+10*u&&t.s>base+u))
      ??(sidePane&&walls.find(t=>t!==cut&&abs(t.x-sidePane.x)<3*u&&t.r-t.x<u&&abs(t.s-base)<5*u&&t.y>=base-8*u));
    const near=walls.filter(t=>t.r-t.x<u&&t.x<bed.x-5*u&&t.x>bed.x-21*u&&abs(t.s-edge)<5*u).sort((a,b)=>a.x-b.x)[0];
    if(!cut||!jamb||!near)continue;
    const outer=scan(near.x-(pool?8:2)*u,near.x+2*u,x=>vertical(x,cy-33*u,edge-3*u),.69);
    const inner=scan(bed.x-(pool?8:6)*u,bed.x-(pool?1:2)*u,x=>vertical(x,base+3*u,edge-2*u),.72);
    if(!Number.isFinite(inner+outer)||inner-outer<7*u||inner-outer>14*u||
      horizontal(edge,inner,opposite.x)<.65||horizontal(base,inner,opposite.x)<.62||
      horizontal((edge+base)/2,inner,opposite.x)>.28||vertical(cut.x,base,cut.s)<.61||
      vertical(cut.x-3*u,edge+3*u,cut.s)>.47||vertical(cut.x+3*u,edge+3*u,cut.s)>.47)continue;
    const left=outer-.5,stop=inner+.5;
    const head=walls.find(t=>t.s-t.y<2*u&&t.x<inner+4*u&&t.r>bed.r&&t.y<bed.y-11*u&&t.y>bed.y-38*u);
    if(!head||access.some(t=>t.y<edge&&t.s>base-8*u&&t.r>left&&t.x<opposite.x)||[...access,...screens].some(t=>t.s>base+3*u&&t.y<cut.s&&t.x<opposite.x&&t.r>left-25*u&&!(pool&&t.x>=bottom.r-4*u&&t.r<=across.x+4*u&&t.s-t.y<2*u&&t.s<=edge+3*u))||
      [...level.stairs??[],...level.serviceVoids??[]].map(bounds).some(q=>q.s>edge&&q.y<cut.s&&q.r>left-40*u&&q.x<opposite.x))continue;
    const lip=edge+u;
    const cheek=scan(opposite.x+6*u,opposite.x+13*u,x=>vertical(x,cy+6*u,edge-3*u),.76);
    const outside=Number.isFinite(cheek)&&horizontal(edge,opposite.x,cheek)>.64&&
      vertical(cheek+2*u,cy+6*u,edge-4*u)<.35?cheek+.5:opposite.x+u;
    if(!fixRing(q=>(q.y>=edge-12*u&&q.y<=cut.s+6*u&&q.x>left-55*u&&q.x<opposite.x+6*u)||
      (abs(q.x-left)<6*u&&q.y>head.y+u&&q.y<edge)||
      (outside>opposite.x+4*u&&q.x>opposite.x-2*u&&q.x<=outside+2*u&&q.y>cy-8*u&&q.y<edge),(a,b)=>{
      if(abs(a.x-opposite.x)>13*u||abs(b.x-left)>4*u||b.y>edge||a.y>edge||a.y<cy-85*u)return;
      return [p(outside,a.y),p(outside,lip),p(left,lip)];
    }))continue;
    if(split)for(const t of [...alongEdge,...innerRuns])if(t.x<opposite.x&&t.r<=opposite.x+6*u)replace.add(t.t);
    [cut,bottom,rail,opposite,jamb].forEach(t=>replace.add(t.t));
    // Preserve the short return at the headboard, but terminate the pool
    // divider on the inner rail and never extend it across the fascia.
    const inside=scan(desk.r-1*u,desk.r+3*u,x=>vertical(x,cy+3*u,base-6*u),.5);
    const end=Number.isFinite(inside)?inside-.5:rail.x;
    const width=max(2*u,min(9*u,jamb.x-end));
    const divider=jamb.x-width/2;
    if(pool){
      add.push(line(left,edge,bottom.r,edge,2*u),line(across.x,edge,outside,edge,2*u),
        line(across.x,base,opposite.x,base,2*u));
      if(bottom.r>end+u)add.push(line(end,base,bottom.r,base,2*u));
    }else add.push(line(left,edge,outside,edge,2*u),line(end,base,opposite.x,base,2*u));
    if(outside>opposite.x+4*u){
      const corner=(opposite.x+outside-u)/2;
      add.push(line(opposite.x,opposite.y,opposite.x,cy,2*u),line(corner,cy,corner,edge,outside-opposite.x+u));
    }else add.push(line(opposite.x,opposite.y,opposite.x,edge,2*u));
    const cap=walls.find(t=>abs(t.x-stop)<3*u&&t.r-t.x<u&&t.y<base&&t.y>base-22*u&&abs(t.s-edge)<4*u);
    if(cap)replace.add(cap.t);
    const front=screens.find(t=>abs(t.y-base)<8*u&&t.r-t.x>68*u&&abs(t.x-stop)<9*u&&abs(t.r-end)<8*u);
    const existing=sliders.findIndex(t=>t===front?.t);
    if(front)drop.add(front.t);
    const track={...(existing>=0?sliders[existing]:{}),a:p(stop,base),b:p(end,base),panels:3};
    if(existing>=0)sliders[existing]=track;else sliders.push(track);
    for(const t of walls)if(t.s-t.y<2*u&&abs(t.y-base)<3*u&&t.x>left&&t.r<=end+u)replace.add(t.t);
    const y0=head.y+((head.t.widthPct??0)*w/200||u);
    const side=screens.filter(t=>t.x>left-u&&t.r<=stop+2*u&&t.s>y0+u&&t.y<base-u);
    if(!side.length&&near.y<=y0&&vertical(outer,y0,base)>.69&&
      vertical(inner-2*u,y0,base)>.54&&!access.some(t=>t.x<stop+u&&t.r>left-u&&t.s>y0&&t.y<base)){
      const upper=scan(cy-13*u,cy-6*u,y=>horizontal(y,outer,inner),.70);
      const lower=scan(cy-6*u,cy+3*u,y=>horizontal(y,outer,inner),.70);
      const bar=(upper+lower)/2;
      if(Number.isFinite(bar)){
        replace.add(near.t);
        if(near.y<y0)add.push(line(near.x,near.y,near.x,y0,2*u));
        const mid=(left+stop)/2;
        pane(mid,y0,bar-3*u,stop-left);pane(mid,bar+3*u,base-2*u,stop-left);
        add.push(line(mid,bar-3*u,mid,bar+3*u,stop-left),line(mid,base-2*u,mid,edge,stop-left));
      }
    }
    if(!replace.has(near.t)){
      if(abs(near.s-edge)>0){replace.add(near.t);add.push(line(near.x,near.y,near.x,edge,2*u));}
      if(!walls.some(t=>t!==cap&&t.r-t.x<u&&abs(t.x-stop)<2*u&&t.y<=base+u&&abs(t.s-edge)<u))
        add.push(line(stop-u,base,stop-u,edge,2*u));
    }
    // Stop the lower desk at its own transverse ink, before the
    // curtain. Preserve the step from solid wall to fixed side glass.
    const deskEdge=(y:number)=>horizontal(y,desk.x+2*u,desk.r-u);
    const cutoff=scan(desk.s-3*u,desk.s,deskEdge,.65);
    const atHead=scan(desk.y,desk.y+2*u,deskEdge,.5)+.5;
    if(Number.isFinite(cutoff+atHead)&&desk.s-cutoff>.5*u&&atHead>desk.y&&
       cutoff-atHead>60*u&&deskEdge(cutoff-2*u)<.35&&abs(end-desk.r)<3*u&&
       !access.some(t=>t.x<end&&t.r>desk.x&&t.y<cutoff&&t.s>atHead)){
      const lip=end-(desk.r-desk.x);
      consoles[level.consoles.indexOf(desk.q)]=[p(end,cutoff),p(end,atHead),p(lip,atHead),p(lip,cutoff)];
    }
    const sideGlass=sidePane;
    if(sideGlass){
      if(jamb.y<sideGlass.y-u)add.push(line(jamb.x,jamb.y,jamb.x,sideGlass.y,2*u));
      for(const t of walls)if(t.r-t.x<u&&abs(t.x-sideGlass.x)<8*u&&abs(t.y-base)<5*u&&t.s<=base+10*u)replace.add(t.t);
      const depth=(sideGlass.t as {glassPct?:number}).glassPct;
      if(sideGlass.s<base)add.push(line(sideGlass.x,sideGlass.s,sideGlass.x,base,depth?depth*w/100:width));
    }else{
      const change=scan(cy-6*u,cy+6*u,y=>along(1,7,d=>tone(end+2*u,y-d*u)-tone(end+2*u,y+d*u)),.29);
      if(Number.isFinite(change)&&vertical(jamb.x-.5*u,cy+8*u,base-6*u)>.55&&vertical(end+2*u,cy+8*u,base-6*u)<.34){
        for(const t of walls)if(abs(t.x-end)<3*u&&t.r-t.x<u&&t.y>head.y-2*u&&t.s<base+u)replace.add(t.t);
        add.push(line(jamb.x,jamb.y,jamb.x,head.y,2*u),line(divider,head.y,divider,change,width),line(divider,base-2*u,divider,base,width));
        pane(divider,change,base-2*u,width);
      }else add.push(line(jamb.x,jamb.y,jamb.x,base,2*u));
    }
    // A perpendicular bedroom wall on the far side of the terrace can
    // overrun both supports. Use the clear track between them only.
    const far=walls.find(t=>t.x>jamb.x+65*u&&t.r-t.x<u&&t.y<cy-60*u&&abs(t.s-cy)<14*u&&t.x<opposite.x-65*u);
    const span=far&&walls.find(t=>abs(t.x-far.x)<8*u&&abs(t.r-opposite.x)<10*u&&t.s-t.y<u&&abs(t.y-far.s)<7*u);
    if(far&&span&&span.x<far.x&&span.r>opposite.x&&horizontal(span.y,far.x,opposite.x)>.67&&
      ![...screens,...access].some(t=>t.r>far.x+u&&t.x<opposite.x-u&&abs(t.y-span.y)<6*u)){
      replace.add(span.t);replace.add(far.t);
      add.push(line(far.x,far.y,far.x,span.y+u,far.t.widthPct?far.t.widthPct*w/100:2*u));
      const track=along(1,5,d=>horizontal(span.y+d*u,far.x+5*u,opposite.x-5*u));
      if(track>.43&&horizontal(span.y+8*u,far.x+5*u,opposite.x-5*u)<.25&&horizontal(span.y-8*u,far.x+5*u,opposite.x-5*u)<.25)
        sliders.push({a:p(far.x,span.y),b:p(opposite.x,span.y),panels:3});
      else add.push(line(far.x,span.y,opposite.x,span.y,2*u));
    }
  }
  if(!replace.size)return level;
  return {...level,consoles,structuralWalls:[...level.structuralWalls.filter(t=>!replace.has(t)),...add],
    openings:[...(level.openings??[]).filter(t=>!drop.has(t)),...glass],sliders,footprints:rings,...(insets?{bedroomInsets:insets}:{})};
}
