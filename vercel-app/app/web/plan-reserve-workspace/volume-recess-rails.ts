import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

export function recessRails(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  return balconyRails(sheet,slattedRecess(sheet,level));
}

// Side-by-side openings: one is recessed behind a balcony, the other
// sits on its front line. Follow the already identified outer rail.
function balconyRails(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,openings,rails}=level;
  if(level.purpose||level.cover||!level.footprints?.length||!walls?.length||walls.length>900||
     !openings?.length||openings.length>128||!rails?.length||rails.length>128||
     !Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<200||Math.max(w,h)>2400||pixels.length!==w*h)return level;
  for(const guard of rails)for(const origin of [guard.a,guard.b]){
    const far=origin===guard.a?guard.b:guard.a;
    const dx=(origin.x-far.x)*w/100,dy=(origin.y-far.y)*h/100,L=Math.hypot(dx,dy);
    if(!(L>48&&L<180))continue;
    const c=dx/L,s=dy/L;
    const local=(q:Point)=>{
      const x=(q.x-origin.x)*w/100,y=(q.y-origin.y)*h/100;
      return {x:x*c+y*s,y:y*c-x*s};
    };
    const span=(q:WallTrace)=>{
      const a=local(q.a),b=local(q.b);
      return {q,l:Math.min(a.x,b.x),r:Math.max(a.x,b.x),t:Math.min(a.y,b.y),b:Math.max(a.y,b.y)};
    };
    const glass=openings.map(span).filter(v=>v.b-v.t<1&&v.r-v.l>.75*L&&v.r-v.l<1.08*L);
    const inset=glass.find(v=>Math.abs(v.l+L)<.1*L&&Math.abs(v.r)<.1*L&&v.t>-1.2*L&&v.b<-.7*L);
    const front=glass.find(v=>Math.abs(v.l)<3&&v.t>-.27*L&&v.b<-.13*L);
    if(!inset||!front)continue;
    const y=front.t,traces=walls.map(q=>({...span(q),q}));
    const lip=traces.find(v=>!v.q.widthPct&&Math.abs(v.l-inset.l)<3&&Math.abs(v.r-front.l)<1&&
      Math.abs(v.t-y)<1&&v.b-v.t<1);
    const cheek=traces.find(v=>Math.abs(v.l-front.r)<1&&v.r>front.r+2&&Math.abs(v.r-L)<.1*L&&
      Math.abs(v.t-y)<1&&v.b-v.t<1);
    if(!lip||!cheek||!traces.some(v=>Math.abs(v.l)<3&&v.r-v.l<1&&Math.abs(v.b-y)<2&&v.t<=inset.t+2))continue;
    const edge=traces.filter(v=>!v.q.widthPct&&v.l>=-1&&v.r<=cheek.r+1&&v.t>-1&&v.b<1)
      .sort((a,b)=>a.l-b.l);
    const last=edge[edge.length-1];
    if(!last||Math.abs(edge[0].l)>1||Math.abs(last.r-cheek.r)>1||
       edge.some((v,i)=>i&&Math.abs(v.l-edge[i-1].r)>4))continue;
    const remove=new Set([lip.q,...edge.map(v=>v.q)]);
    if([...rails.filter(q=>q!==guard),...openings.filter(q=>q!==front.q),...level.sliders??[],
        ...level.doors??[],...level.passages??[],...level.thresholds??[],...level.slidingAccess??[],
        ...walls.filter(q=>q!==cheek.q&&!remove.has(q))]
      .map(span).some(v=>v.l<cheek.r-2&&v.r>lip.l+2&&v.t<2&&v.b>y+2))continue;
    const ink=(x:number,t:number)=>{
      const i=Math.floor(origin.x*w/100+c*x-s*t),j=Math.floor(origin.y*h/100+s*x+c*t);
      if(i<0||i>=w||j<0||j>=h)return 0;
      const z=pixels[i+j*w];
      return 255-((z&255)+(z>>>8&255)+(z>>>16&255))/3;
    };
    // Both spans share the same two fine rails and a clear exterior strip.
    // The wider overlapping leaf must occur only at the forward glazing.
    const row=(l:number,r:number,t:number)=>{
      let sum=0,n=0;
      for(let x=l+4;x<r-4;x++){sum+=ink(x,t);n++;}
      return sum/n;
    };
    if([inset,front].some(({l,r})=>row(l,r,y)<175||row(l,r,.7*y)<160||row(l,r,.4*y)>40||row(l,r,0)<165)||
      row(inset.l,inset.r,inset.t)<160||row(inset.l,inset.r,y*1.25)>45||row(front.l,front.r,y*1.25)<150)continue;
    let gap=false;
    for(let x=1;x<cheek.r-1;x++)if(Math.max(ink(x,-.75),ink(x,0),ink(x,.75))<85)gap=true;
    if(gap)continue;
    const end=local(last.q.a).x>local(last.q.b).x?last.q.a:last.q.b;
    return {...level,structuralWalls:walls.filter(q=>!remove.has(q)),rails:[...rails,lip.q,{a:origin,b:end}]};
  }
  return level;
}

// Two glazed rooms separated by a slatted recess. The parallel lines
// outside the tracks describe the sill and the slab edge.
function slattedRecess(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{structuralWalls:walls,sliders,footprints}=level;
  if(level.purpose||!walls?.length||walls.length>900||!sliders?.length||sliders.length>80||
     !footprints?.length||!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<200||
     Math.max(w,h)>2400||pixels.length!==w*h)return level;
  const fixed=[...level.rails??[],...level.openings??[],...level.doors??[],...level.passages??[],
    ...level.thresholds??[],...level.sideAccess??[],...level.slidingAccess??[],...level.panelTracks??[],
    ...level.posts??[],...level.jambs??[],...level.suiteAccess??[],...level.swingPairs??[]];
  for(const bay of sliders)for(const origin of [bay.a,bay.b]){
    if(bay.panels!==4)continue;
    const end=origin===bay.a?bay.b:bay.a;
    const dx=(end.x-origin.x)*w/100,dy=(end.y-origin.y)*h/100,L=Math.hypot(dx,dy);
    if(!(L>100&&L<320))continue;
    const c=dx/L,s=dy/L;
    const local=(q:Point)=>{
      const x=(q.x-origin.x)*w/100,y=(q.y-origin.y)*h/100;
      return {x:x*c+y*s,y:y*c-x*s};
    };
    const p=(x:number,y:number)=>({x:origin.x+(x*c-y*s)*100/w,y:origin.y+(y*c+x*s)*100/h});
    const bounds=({a,b}:WallTrace)=>{
      const u=local(a),v=local(b);
      return {l:Math.min(u.x,v.x),r:Math.max(u.x,v.x),t:Math.min(u.y,v.y),b:Math.max(u.y,v.y)};
    };
    const mates=sliders.filter(q=>{
      const {l,r,t,b}=bounds(q);
      return r<-.25*L&&r>-.8*L&&r-l>.4*L&&r-l<.7*L&&t>-.04*L&&b<.02*L&&b-t<2;
    });
    if(mates.length!==1)continue;
    const {l:left,r:split}=bounds(mates[0]);
    const traces=walls.map(q=>({q,...bounds(q)}));
    const outer=traces.filter(({q,l,r,t,b})=>!q.widthPct&&Math.abs(l-left)<4&&Math.abs(r-L)<.05*L&&
      b-t<2&&t>-.17*L&&b<-.09*L);
    if(outer.length!==1)continue;
    const edge=outer[0],back=(edge.t+edge.b)/2;
    const inner=traces.filter(({q,l,r,t,b})=>!q.widthPct&&l>=split-2&&r<=L+2&&r-l>5&&
      b-t<2&&t>back*.6&&b<back*.28).sort((a,b)=>a.l-b.l);
    const first=inner[0],last=inner[inner.length-1];
    if(!first||Math.abs(first.l-split)>2||Math.abs(last.r-L)>4||
       inner.some((v,i)=>Math.abs(v.t-first.t)>2||(i&&Math.abs(v.l-inner[i-1].r)>4)))continue;
    const front=(first.t+last.b)/2;
    if(![left,split,0].every(x=>traces.some(v=>Math.abs(v.l-x)<3&&v.r-v.l<2&&
       v.t<front+2&&v.b>-back)))continue;
    // Both ends must actually sit on the same perimeter, with no protected
    // passage, extra glazing, transverse partition or already fitted rail.
    if(!footprints.some(ring=>[left,L].every(x=>ring.some(q=>{
      const u=local(q);return Math.abs(u.x-x)<6&&Math.abs(u.y-back)<4;
    }))))continue;
    const remove=new Set([edge.q,...inner.map(v=>v.q)]);
    const across=(v:ReturnType<typeof bounds>)=>v.r>left+3&&v.l<L-3&&v.b>back-2&&v.t<2;
    if([...fixed,...sliders.filter(q=>q!==bay&&q!==mates[0])].map(bounds).some(across)||
      traces.some(v=>!remove.has(v.q)&&across(v)&&
        ![0,split].some(x=>Math.max(Math.abs(v.l-x),Math.abs(v.r-x))<3)))continue;
    const ink=(x:number,y:number)=>{
      const q=p(x,y),i=Math.floor(q.x*w/100),j=Math.floor(q.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const z=pixels[i+j*w];
      return 255-((z&255)+(z>>>8&255)+(z>>>16&255))/3;
    };
    const mean=(a:number,b:number,f:(n:number)=>number)=>{
      let sum=0,count=0;
      for(let n=a;n<b;n++){sum+=f(n);count++;}
      return count?sum/count:0;
    };
    const row=(x:number,r:number,y:number)=>mean(x,r,u=>ink(u,y));
    const band=(x:number,r:number,y:number)=>Math.max(...[-1,0,1].map(d=>row(x,r,y+d)));
    if([[left+6,split-5],[split+5,-5],[6,L-6]].some(([x,r])=>
       band(x,r,back)<140||band(x,r,front)<140||row(x,r,(back+front)/2)>72)||
       band(left+6,split-5,0)<150||band(6,L-6,2)<155||row(split+5,-5,1)>35)continue;
    // Look for repeated dark uprights separated by clear gaps. A continuous
    // solid line or a dimension chain must never qualify as a balustrade.
    let bars=0,dark=false;
    for(let x=split+4;x< -4;x++){
      const tone=mean(front*.8,front*.4,y=>ink(x,y));
      if(tone>135&&!dark){bars++;dark=true;}
      if(tone<75)dark=false;
    }
    if(bars<8)continue;
    // At each overlap the visible track moves one step towards the room.
    // Reject a solid infill. Count two leaves on the short track only if
    // the opposite step is visible one matching panel from the inner jamb.
    const pitch=L/4;
    const step=(x:number,y:number)=>row(x+.08*pitch,x+.34*pitch,y)-row(x-.34*pitch,x-.08*pitch,y);
    if([1,2,3].some(i=>step(i*pitch,2-i)<45))continue;
    const mate=mates[0];
    const paired=mate.panels===4&&Math.abs(split-left-2*pitch)<.32*pitch&&step(split-pitch,-1)<-45;
    const rails=[...level.rails??[],edge.q,{a:p(split,front),b:p(0,front)}];
    const result={...level,rails,structuralWalls:walls.filter(q=>!remove.has(q)),
      sliders:paired?sliders.map(q=>q===mate?{...q,panels:2}:q):sliders};
    // The shallow closet and the deeper wet room share a divider.
    // Neither of their rear walls is the face of the recess.
    const depth=-split;
    const divider=traces.find(v=>v.r-v.l<1&&v.l>split*.7&&v.r<split*.3&&
      v.t>.65*depth&&v.t<1.2*depth&&v.b-v.t>.2*depth);
    if(!divider||!traces.some(v=>Math.abs(v.l-split)<2&&Math.abs(v.r-divider.l)<2&&
      v.b-v.t<1&&v.t>divider.t+7&&v.b<divider.b-5))return result;
    const x=divider.l,y=divider.t;
    const head=traces.find(v=>v.l>-2&&v.r<2&&v.t<0&&v.b>.25*y&&v.b<.68*y);
    const jamb=traces.find(v=>v.l>-2&&v.r<2&&v.t>y*.7&&v.t<y&&v.b>divider.b);
    if(!head||!jamb||!traces.some(v=>Math.abs(v.l-split)<2&&v.t<0&&v.b>y+3))return result;
    const protectedLines=[...fixed,...sliders].map(bounds);
    if([...protectedLines,...traces.filter(v=>v!==divider)].some(v=>v.l< -2&&v.r>split+2&&v.b>y-3&&v.t<y+5)||
      level.fittings?.some(f=>f.ring.map(local).some(q=>q.x>split&&q.x<0&&Math.abs(q.y-y)<5)))return result;
    // Read both faces across the entire span. A short gap matters even
    // when the rest of the line is dark enough to pass an average test.
    const coverage=(t:number)=>mean(split+2,-2,u=>+(Math.max(ink(u,t-.6),ink(u,t),ink(u,t+.6))>125));
    const face=[y-.5,y,y+.5].find(t=>row(split+2,-2,t)>180&&coverage(t)>.98);
    if(face===undefined||row(split+4,-4,face-3)>48)return result;
    const innerFace=[2.5,3,3.5,4].find(d=>row(split+2,-2,face+d)>135&&coverage(face+d)>.94);
    if(!innerFace||row(split+4,x-4,face+6)>62||row(x+4,-4,face+9)>62)return result;
    const axis=face+innerFace/2;
    result.structuralWalls.push({a:p(split,axis),b:p(jamb.l,axis),widthPct:innerFace*100/w});
    // A sliding leaf retracts into the side wall. Mark its sill only
    // when the jambs, the thin track and the isolated arrow all agree.
    const a=Math.round(head.b),b=Math.round(jamb.t);
    if(b-a<17||b-a>depth*.65||[...protectedLines,...traces].some(v=>
      v.l<6&&v.r> -2&&v.b>a+1&&v.t<b-1))return result;
    const ends=[];
    for(let i=a;i<=b;i++)if(row(-1,5,i)>165)ends.push(i);
    const start=ends.filter(i=>i<=a+4).pop(),stop=ends.find(i=>i>=b-6);
    if(start===undefined||stop===undefined||stop-start<15)return result;
    const mid=(start+stop)/2;
    const track=[1,2,3].find(u=>mean(start+2,stop-1,v=>ink(u,v))>165&&
      [u-3,u+3].every(z=>mean(start+2,mid-3,v=>ink(z,v))<35&&mean(mid+3,stop-1,v=>ink(z,v))<35)&&
      mean(mid-2,mid+3,v=>ink(u+3,v))>115);
    if(!track)return result;
    const gap={a:p(track,start),b:p(track,stop)};
    // The jamb trace can end a few pixels short of the printed stop.
    // Extend only inside that solid band, retaining the existing axis.
    if(jamb.t>stop+1&&mean(stop,b,v=>row(-1,5,v))>145){
      const {q}=jamb,u=local(q.a),v=local(q.b);
      const tip=p(u.x+(v.x-u.x)*(stop-u.y)/(v.y-u.y),stop);
      result.structuralWalls[result.structuralWalls.indexOf(q)]=u.y<v.y?{...q,a:tip}:{...q,b:tip};
    }
    return {...result,slidingAccess:[...level.slidingAccess??[],gap],thresholds:[...level.thresholds??[],gap]};
  }
  return level;
}
