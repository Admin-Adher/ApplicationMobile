import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Repair={walls:WallTrace[];gap:WallTrace;entry?:WallTrace};
type Ink=(x:number,y:number)=>number;
const equipment=['beds','chairs','loungers','tables','coffeeTables','sofas','armchairs','lowTables','sideTables',
  'rugs','baths','basins','toilets','bidets','serviceSinks','serviceCounters','serviceCabinets','insetCounters',
  'wardrobes','nightstands','consoles','bayCabinets','benches','decks'] as const;

// The facade is also the slab boundary. Never move it. Require a second,
// independent swing directed into the landing, a continuous leaf and a
// thin threshold on the original edge before splitting its wall trace.
function entrySwing(ink:Ink,interior:number,depth:number) {
  const found:{r:number;score:number}[]=[];
  for(let r=16;r<=Math.min(30,depth-6);r+=.5){
    if(Math.abs(r-interior)>3)continue;
    let leaf=0,centered=0,sill=0,clear=0;
    for(let i=1;i<=16;i++){
      const t=r*i/17;
      if(ink(r,t)>115)centered++;
      if(Math.max(ink(r-.7,t),ink(r,t),ink(r+.7,t))>115)leaf++;
      if(Math.max(ink(t,-.6),ink(t,0),ink(t,.6))>105)sill++;
      for(const d of [-3,-5,3,5])if(ink(t,d)<75)clear++;
    }
    if(leaf<14||sill<14||clear<45)continue;
    let total=0,groups=0,thin=0;
    for(const start of [.08,.66,1.28]){
      let hits=0;
      for(let j=0;j<5;j++){
        const a=start+j*.05;
        const at=(d:number)=>ink(r-(r+d)*Math.cos(a),(r+d)*Math.sin(a));
        if(Math.max(at(-.8),at(0),at(.8))>105){
          hits++;
          if(at(-2.2)<100&&at(2.2)<100)thin++;
        }
      }
      total+=hits;
      if(hits>=3)groups++;
    }
    if(groups===3&&total>=12&&thin>=6)found.push({r,score:leaf+sill+total+thin+centered*.5});
  }
  if(found.length&&found.at(-1)!.r-found[0].r<=2)return found.sort((a,b)=>b.score-a.score)[0].r;
}

// A leaf parked against the stair cheek may coincide with the wall.
// Check the latch, clear floor, sill and three independent fragments
// of the swing. A straight threshold or a single curve is insufficient.
function landingSwing(ink:Ink,depth:number,span:number) {
  const candidates:{radius:number;score:number}[]=[];
  for(let r=16;r<=30;r+=.5){
    if(r<span*.62||r>span*1.04||depth<r*1.18)continue;
    let latch=0,clear=0,sill=0;
    for(let i=1;i<=10;i++) {
      const x=r*i/11;
      if(ink(x,depth)>130)sill++;
      const y=depth-r*(.15+.023*i);
      if(Math.max(ink(r-.55,y),ink(r,y),ink(r+.55,y))>120)latch++;
      for(const d of [-.45,-.27,.23,.39,.52])if(ink(x,depth+r*d)<95)clear++;
    }
    if(sill<9||latch<7||clear<39)continue;
    for(const offset of [-1,0,1]){
      let total=0,strong=0,thin=0,groups=0;
      for(const start of [.09,.66,1.28]){
        let hits=0;
        for(let i=0;i<5;i++){
          const angle=start+i*.05;
          const at=(d:number)=>ink((r+d)*Math.sin(angle),depth+offset-(r+d)*Math.cos(angle));
          const peak=Math.max(at(-.65),at(0),at(.65));
          if(peak>100){
            hits++;
            if(peak>150)strong++;
            if(at(-2.2)<100&&at(2.2)<100)thin++;
          }
        }
        if(hits>=3)groups++;
        total+=hits;
      }
      if(groups===3&&total>=12&&strong>=9&&thin>=6)
        candidates.push({radius:r,score:total+strong+thin*.5+latch});
    }
  }
  if(!candidates.length)return;
  const best=candidates.sort((a,b)=>b.score-a.score)[0];
  if(candidates.some(c=>Math.abs(c.radius-best.radius)>2))return;
  return best.radius;
}

// Work in the flight's own frame. Its last tread fixes the direction
// of the return. The outer wall is a separate observed facade segment.
export function stairLandingJoints(sheet:SheetPixels,level:VolumeLevel):Repair|undefined {
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls,stairs=level.stairs;
  if(!walls?.length||!stairs?.length||!level.footprints?.length||walls.length>512||stairs.length>32||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<50||
    scale<.75||scale>1.2||w*h!==pixels.length)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const gaps=[...level.posts??[],...level.jambs??[],...level.rails??[],...level.thresholds??[],
    ...level.swingPairs??[],...level.panelTracks??[],...level.doors??[],...level.passages??[],...level.slidingAccess??[],
    ...level.openings??[],...level.sliders??[],...level.suiteAccess??[],...level.sideAccess??[],...level.halls??[]];
  let result:Repair|undefined;
  for(const [index,ring] of stairs.entries()){
    const steps=level.stairRuns?.[index]?.steps;
    if(ring.length!==4||!steps||!Number.isInteger(steps)||steps<8||steps>48)continue;
    const [a,b,c,d]=ring.map(px);
    for(const [o,end,back] of [[d,c,a],[c,d,b],[a,b,d],[b,a,c]]){
      const span=Math.hypot(end.x-o.x,end.y-o.y),length=Math.hypot(o.x-back.x,o.y-back.y);
      if(!(span>=16&&span<=46&&length>span*2))continue;
      const u=(end.x-o.x)/span,v=(end.y-o.y)/span;
      if(Math.abs((o.x-back.x)*u+(o.y-back.y)*v)>1)continue;
      const sign=Math.sign((o.y-back.y)*u-(o.x-back.x)*v);
      const local=(p:Point)=>{
        const q=px(p),dx=q.x-o.x,dy=q.y-o.y;
        return {x:dx*u+dy*v,y:(dy*u-dx*v)*sign};
      };
      const world=(x:number,y:number)=>({x:(o.x+u*x-v*y*sign)*scale*100/w,y:(o.y+v*x+u*y*sign)*scale*100/h});
      const lines=walls.map(line=>({line,a:local(line.a),b:local(line.b)}));
      const sides=lines.filter(({a,b})=>Math.abs(a.x-b.x)<1.5&&
        Math.min(a.x,b.x)>=span-1&&Math.max(a.x,b.x)<=span+6&&
        Math.min(a.y,b.y)<-length*.65&&Math.abs(Math.max(a.y,b.y))<2);
      if(sides.length!==1)continue;
      const side=sides[0],tip=side.a.y>side.b.y?side.a:side.b;
      const faces=lines.filter(({a,b})=>Math.min(a.y,b.y)<-span&&Math.max(a.y,b.y)>span*2&&
        Math.abs(a.x-b.x)<.11*Math.abs(a.y-b.y)&&Math.min(a.x,b.x)>tip.x);
      const targets=faces.map(face=>({face,x:face.a.x+(face.b.x-face.a.x)*(tip.y-face.a.y)/(face.b.y-face.a.y)}))
        .filter(({x})=>x>tip.x+3&&x<tip.x+span*.65);
      if(targets.length!==1)continue;
      const {x:target,face}=targets[0];
      const bars=lines.filter(({a,b})=>Math.abs(a.y-b.y)<.8&&a.y>span&&a.y<span*1.85&&
        Math.min(a.x,b.x)<-3&&Math.min(a.x,b.x)>-span*.8&&Math.abs(Math.max(a.x,b.x)-target)<6);
      if(bars.length!==1)continue;
      const bar=bars[0],depth=bar.a.y-bar.a.x*(bar.b.y-bar.a.y)/(bar.b.x-bar.a.x);
      const cheeks=lines.filter(({a,b})=>Math.max(Math.abs(a.x),Math.abs(b.x))<1.6&&
        Math.abs(Math.max(a.y,b.y)-depth)<1&&Math.min(a.y,b.y)>2&&Math.min(a.y,b.y)<depth*.55);
      if(cheeks.length!==1)continue;
      const cheek=cheeks[0];
      const blocked=({a,b}:WallTrace)=>Math.max(a.x,b.x)>-2&&Math.min(a.x,b.x)<target+2&&
        Math.max(a.y,b.y)>-2&&Math.min(a.y,b.y)<depth+2;
      if(gaps.some(g=>blocked({a:local(g.a),b:local(g.b)}))||
        lines.some(l=>l!==bar&&l!==cheek&&l!==side&&l!==face&&blocked(l)))continue;
      const overlaps=(q:Point[])=>{
        const points=q.map(local),xs=points.map(p=>p.x),ys=points.map(p=>p.y);
        return blocked({a:{x:Math.min(...xs),y:Math.min(...ys)},b:{x:Math.max(...xs),y:Math.max(...ys)}});
      };
      if(equipment.some(k=>level[k]?.some(overlaps))||stairs.some(s=>s!==ring&&overlaps(s))||
        level.basinFaces?.some(q=>q&&overlaps(q)))continue;
      // Exactly one boundary in the landing, coincident with the facade.
      // Reject any other outline (including a small courtyard or a notch).
      const slope=(face.b.x-face.a.x)/(face.b.y-face.a.y);
      const facade=(y:number)=>target+(y-tip.y)*slope;
      let boundary=0,inside=false,conflict=false;
      for(const polygon of level.footprints){
        const pts=polygon.map(local);
        for(let i=0;i<pts.length;i++){
          const a=pts[i],b=pts[(i+1)%pts.length];
          if((a.y>depth/2)!==(b.y>depth/2)&&a.x+(b.x-a.x)*(depth/2-a.y)/(b.y-a.y)>span/2)inside=!inside;
          if(!blocked({a,b}))continue;
          if(Math.min(a.y,b.y)<-2&&Math.max(a.y,b.y)>depth+2&&
            Math.max(Math.abs(a.x-facade(a.y)),Math.abs(b.x-facade(b.y)))<.01)boundary++;
          else conflict=true;
        }
      }
      if(conflict||!inside||boundary!==1)continue;
      const ink:Ink=(x,y)=>{
        const i=Math.floor((o.x+u*x-v*y*sign)*scale),j=Math.floor((o.y+v*x+u*y*sign)*scale);
        if(i<0||j<0||i>=w||j>=h)return 0;
        const p=pixels[j*w+i];
        return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      let bridge=0,lining=0;
      for(let i=1;i<=16;i++){
        const x=tip.x+(target-tip.x)*i/17,y=depth*i/17;
        if(Math.max(ink(x,tip.y-.6),ink(x,tip.y),ink(x,tip.y+.6))>130)bridge++;
        if(Math.max(ink(-.6,y),ink(0,y),ink(.6,y))>130)lining++;
      }
      if(bridge<15||lining<15)continue;
      const radius=landingSwing(ink,depth,span);
      if(!radius||Math.max(bar.a.x,bar.b.x)<radius+3)continue;
      if(result)return; // multiple equally plausible landings
      const gap={a:world(0,depth),b:world(radius,depth+radius*(bar.b.y-bar.a.y)/(bar.b.x-bar.a.x))};
      const left=bar.a.x<bar.b.x?bar.line.a:bar.line.b,right=left===bar.line.a?bar.line.b:bar.line.a;
      const repaired=walls.flatMap(line=>line===bar.line?[{a:left,b:gap.a},{a:gap.b,b:right}]:
        line===cheek.line?[{a:world(0,0),b:gap.a}]:[line]);
      const corner=world(target,tip.y);
      repaired.push({a:tip===side.a?side.line.a:side.line.b,b:corner});
      const outer=entrySwing((t,d)=>ink(target+t*slope-d,tip.y+t+d*slope),radius,depth-tip.y);
      if(outer){
        const entry={a:corner,b:world(facade(tip.y+outer),tip.y+outer)};
        const first=face.a.y<face.b.y?face.line.a:face.line.b,last=first===face.line.a?face.line.b:face.line.a;
        repaired.splice(repaired.indexOf(face.line),1,{a:first,b:entry.a},{a:entry.b,b:last});
        result={walls:repaired,gap,entry};
      }else result={walls:repaired,gap};
    }
  }
  return result;
}
