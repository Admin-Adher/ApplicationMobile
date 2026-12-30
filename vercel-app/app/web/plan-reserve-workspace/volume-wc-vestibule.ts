import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(s:number,t:number)=>number;
const valid=(p:Point)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const samples=(n:number,test:(f:number)=>boolean)=>{
  let count=0;
  for(let i=0;i<n;i++)if(test((i+.5)/n))count++;
  return count;
};

// The open leaf, three distinct dashed sectors and a clear sweep must
// agree. A parallel pair of pocket tracks cannot prove a hinged door.
function upperSwing(ink:Ink,entry:number,slope:number){
  let best=0,top=0,radius=0;
  for(let t=-33;t<=-21;t+=.25){
    const x=entry+slope*t;
    const leaf=samples(20,f=>ink(x-2-17*f,t+slope*(2+17*f))>115);
    if(leaf<15)continue;
    for(let r=19;r<=25;r+=.25){
      if(t+r>-2.5||t+r< -9)continue;
      let total=0,weak=0;
      for(const mid of [.13,.785,1.44]){
        let hits=0;
        for(let j=-4;j<=4;j++){
          const angle=mid+j*.028,c=Math.cos(angle),s=Math.sin(angle);
          const mark=(d:number)=>ink(x-(r+d)*c,t+(r+d)*s);
          const value=Math.max(mark(0),mark(-.6),mark(.6));
          if(value>105&&mark(-2.2)<100&&mark(2.2)<100){hits++;total+=value;}
        }
        if(hits<4)weak++;
      }
      if(!weak&&total+leaf*105>best){best=total+leaf*105;top=t;radius=r;}
    }
  }
  if(!best||samples(16,f=>ink(entry-radius*f*.65,top+radius*.42)<75)<13)return;
  return {top,stop:top+radius};
}

// A short hand basin opposite a single pan, a hinged entrance, a
// second door along the WC front and a perpendicular sliding span.
// Work in the entrance frame. The fixtures refine the local bearing.
export function wcVestibule(sheet:SheetPixels,level:VolumeLevel):
  {walls:WallTrace[];doors:WallTrace[];slidingAccess:WallTrace[];posts?:VolumeLevel['posts']}|undefined{
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const {structuralWalls:walls=[],doors=[],slidingAccess:slides=[],toilets=[],basins=[]}=level;
  const groups=[level.sliders,level.passages,level.halls,level.openings,level.sideAccess,level.suiteAccess,
    level.thresholds,level.rails,level.panelTracks,level.jambs,level.swingPairs,level.posts];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h!==pixels?.length||
     w*h>4e6||scale<.75||scale>1.2||!walls.length||walls.length>512||doors.length<2||doors.length>150||
     !slides.length||slides.length>100||!toilets.length||toilets.length>64||!basins.length||basins.length>100||
     groups.some(g=>g&&g.length>200))return;
  const fixed=groups.flatMap(g=>g??[]);
  if(fixed.length>640||[...fixed,...walls,...doors,...slides].some(l=>!valid(l?.a)||!valid(l.b))||
     [...toilets,...basins].some(q=>q?.length!==4||!q.every(valid)))return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const changes=new Map<WallTrace,WallTrace[]>(),added:WallTrace[]=[],posts=[...level.posts??[]];
  for(const entry of doors)for(const [origin,end] of [[entry.a,entry.b],[entry.b,entry.a]]){
    const a=px(origin),b=px(end),width=dist(a,b);
    if(width<17||width>25)continue;
    const u=(b.x-a.x)/width,v=(b.y-a.y)/width;
    const x=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const across=(p:Point)=>(px(p).y-a.y)*u-(px(p).x-a.x)*v;
    const pans=toilets.filter(([p,,,q])=>x(p)>61&&x(p)<84&&x(p)-x(q)>10&&x(p)-x(q)<16&&
      Math.abs(across(p))<20&&Math.abs(across(p)-across(q))<1);
    if(pans.length!==1)continue;
    const [pan,,,nose]=pans[0],slope=(across(nose)-across(pan))/(x(pan)-x(nose));
    if(Math.abs(slope)>.035)continue;
    const access=slides.filter(l=>Math.abs(x(l.a)-x(l.b))<2&&x(l.a)>width+2&&x(l.a)<width+17&&
      Math.abs(across(l.a)-across(l.b))>18&&Math.min(Math.abs(across(l.a)),Math.abs(across(l.b)))>22&&
      Math.max(Math.abs(across(l.a)),Math.abs(across(l.b)))<78);
    if(access.length!==1)continue;
    const slide=access[0],sign=Math.sign(across(slide.a)),y=(p:Point)=>across(p)*sign,k=slope*sign;
    const foot=y(slide.a)<y(slide.b)?slide.a:slide.b;
    const axis=(t:number)=>x(foot)+k*(t-y(foot));
    const at=(s:number,t:number)=>({x:(a.x+u*s-v*t*sign)*100*scale/w,y:(a.y+v*s+u*t*sign)*100*scale/h});
    const ink=(s:number,t:number)=>{
      const i=Math.floor((a.x+u*s-v*t*sign)*scale),j=Math.floor((a.y+v*s+u*t*sign)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const z=pixels[j*w+i];
      return 255-((z&255)+(z>>>8&255)+(z>>>16&255))/3;
    };
    const center=(y(pan)+y(pans[0][1]))/2;
    const hand=basins.filter(([p,,q])=>x(p)>axis(center)+1&&x(p)<axis(center)+6&&x(q)>x(p)+6&&
      Math.abs((y(p)+y(q))/2-center)<4);
    if(hand.length!==1)continue;
    const project=(line:WallTrace)=>{
      const [p,q]=x(line.a)<x(line.b)?[line.a,line.b]:[line.b,line.a];
      const [first,last]=y(p)<y(q)?[p,q]:[q,p];
      return {line,p,q,first,last,s:x(p),e:x(q),lo:y(first),hi:y(last)};
    };
    const traces=walls.map(project),gates=doors.map(project);
    const fronts=gates.filter(l=>Math.abs(l.lo-center-17)<4&&l.hi-l.lo<1.5&&
      l.s>axis(center)+5&&l.s<axis(center)+14&&l.e-l.s>15&&l.e-l.s<22);
    if(fronts.length!==1)continue;
    const gate=fronts[0],front=y(gate.p),rear=center-16;
    const side=traces.filter(l=>l.e-l.s<3&&Math.abs(l.s-axis(center))<4&&l.lo<=rear+2&&l.hi>=front-2);
    const backs=traces.filter(l=>Math.abs(l.s-axis(rear))<4&&Math.abs(l.e-x(pan))<5&&
      l.hi-l.lo<2&&Math.abs(l.lo-rear)<5);
    const lips=traces.filter(l=>dist(px(l.q),px(gate.p))<1&&Math.abs(l.s-axis(front))<4&&l.hi-l.lo<2);
    const jambs=traces.filter(l=>dist(px(l.p),b)<1&&Math.abs(l.e-axis(0))<6&&l.hi-l.lo<2);
    if([side,backs,lips,jambs].some(group=>group.length!==1))continue;
    const wall=side[0],back=backs[0],lip=lips[0],jamb=jambs[0];
    if(gates.filter(l=>dist(px(l.q),b)<1).length!==1)continue;
    if([wall,back,lip,jamb].some(l=>changes.has(l.line)))continue;
    const near=axis(center);
    const nubs=traces.filter(l=>l!==wall&&l.lo>front&&l.hi<=y(foot)+1&&l.e-l.s<1.5&&
      Math.abs(l.s-near)<3&&l.hi-l.lo<4);
    if(nubs.length>1)continue;
    // Measure both sides of the transverse partition. Fine callouts and
    // isolated extension lines cannot move its centre.
    let first=Infinity,last=-Infinity;
    for(let t=rear-5;t<=rear+5;t+=.25){
      const marks=samples(32,f=>{
        const s=near+6+f*(x(pan)-near-10);
        return ink(s,t-k*(s-near))>135;
      });
      if(marks>=26){first=Math.min(first,t);last=t;}
    }
    if(!(last-first>=1.5&&last-first<7))continue;
    const roof=(first+last)/2;
    const touches=(s:number,t:number)=>Math.max(ink(s-2,t),ink(s,t),ink(s+2,t))>112;
    if(samples(32,f=>{const t=roof+(front-roof)*f;return touches(axis(t),t);})<29||
      samples(12,f=>touches(axis(front+f*(y(foot)-front)),front+f*(y(foot)-front)))<10)continue;
    const upper=gates.filter(l=>l!==gate&&Math.abs(l.s-near)<5&&l.e-l.s<2&&
      Math.abs(l.hi-roof)<6&&l.hi-l.lo>17&&l.hi-l.lo<27);
    if(upper.length>1)continue;
    const local=new Map<WallTrace,WallTrace[]>();
    let swing:WallTrace|undefined;
    let pier:(WallTrace & {square:true})|undefined;
    const head=at(axis(roof),roof);
    if(!upper.length){
      const studs=traces.filter(l=>l.e-l.s<2&&Math.abs(l.s-width)<2&&l.lo< -36&&l.lo> -58&&Math.abs(l.hi)<1);
      if(studs.length!==1||wall.lo>roof-8||wall.lo<roof-23||near-width<8||!nubs.length)continue;
      const arc=upperSwing(ink,width,k);
      if(!arc||arc.top<studs[0].lo+5||Math.abs(arc.stop-roof)>3||
        samples(16,f=>ink(width+4.5,arc.top+1+(arc.stop-arc.top-2)*f)<70)<12)continue;
      const outer=(t:number)=>at(width+k*t,t);
      swing={a:outer(arc.top),b:outer(arc.stop)};
      const collision=({s,e,lo,hi}:ReturnType<typeof project>)=>
        e>width-1&&s<near+1&&hi>arc.top+.5&&lo<arc.stop-.5;
      if(traces.some(l=>l!==studs[0]&&l!==wall&&l!==back&&collision(l))||
        [...fixed,...doors,...slides].some(l=>collision(project(l))))continue;
      // True solid pier at the pivot: verify all four edges and the
      // grey fill. The jamb stops at the pier instead of cutting through it.
      let cap=swing.a;
      const base=arc.top,s=width+1;
      if(base-studs[0].lo>12&&samples(16,f=>Math.min(ink(s+10*f,base),ink(s+10*f,base-10),
        ink(s,base-10*f),ink(s+10,base-10*f))>145)>=12&&
        samples(25,f=>{
          const i=Math.floor(f*25),z=ink(s+2+i%5*1.5,base-2-Math.floor(i/5)*1.5);
          return z>=100&&z<=177;
        })>=11&&!fixed.some(l=>{
          const span=project(l);
          return span.e>s-1&&span.s<s+11&&span.lo<base&&span.hi>base-10;
        })){
        cap=outer(base-10);
        pier={a:at(s,base-5),b:at(s+10,base-5),square:true};
      }
      local.set(studs[0].line,[{a:studs[0].first,b:cap},{a:swing.b,b:end}]);
    }else if(Math.abs(wall.lo-upper[0].hi)>2||wall.hi-y(foot)>2)continue;
    const crossing=(l:ReturnType<typeof project>)=>l.e>near-2&&l.s<near+2&&l.hi>roof+2&&l.lo<y(foot)-1;
    if(traces.some(l=>![wall,lip,jamb,...nubs].includes(l)&&crossing(l))||
      [...fixed,...doors,...slides].some(l=>l!==slide&&l!==entry&&crossing(project(l))))continue;
    const links:WallTrace[]=[{a:head,b:foot}];
    const roofAt=(s:number)=>at(s,roof-k*(s-axis(roof)));
    let left=head,right=back.e;
    if(upper.length){
      const base=upper[0].last;
      if(x(base)<axis(roof)-.75&&y(base)<roof-1){
        left=roofAt(x(base));
        links.push({a:base,b:left});
      }
    }
    local.set(wall.line,links);
    for(const l of nubs)local.set(l.line,[]);
    local.set(jamb.line,[{a:end,b:at(axis(0),0)}]);
    local.set(lip.line,[{a:at(axis(front),front),b:gate.p}]);
    // At a rear T the drawing can continue beyond the pan. Preserve
    // that continuation only where both faces reach another inked edge.
    const east=traces.filter(l=>l.e-l.s<2&&Math.abs(l.s-back.e)<5&&l.lo<rear+2&&l.hi>front-2);
    const opposite=traces.filter(l=>dist(px(l.p),px(gate.q))<1&&l.hi-l.lo<2&&l.e>x(pan)-3);
    if(east.length===1&&opposite.length===1&&Math.abs(east[0].hi-front)<2&&Math.abs(east[0].lo-roof)<5){
      const edge=east[0],end=opposite[0];
      if(dist(px(edge.last),px(end.q))<1&&samples(24,f=>touches(edge.s,roof+(front-roof)*f))>20){
        const outer=traces.filter(l=>l.s>edge.e+4&&l.s<edge.e+13&&l.lo<roof-16&&l.hi>front+12&&l.e-l.s<3);
        if(outer.length===1){
          const stop=outer[0].s;
          if(samples(20,f=>{
            const s=edge.e+(stop-edge.e)*f,t=roof-k*(s-axis(roof));
            return Math.max(ink(s,t),ink(s,t-1.5),ink(s,t+1.5))>130;
          })>=18)right=stop;
        }
        local.set(edge.line,[{a:roofAt(edge.e),b:end.q}]);
      }
    }
    // An unusually thick wall along a stair can generate one trace per
    // face. Collapse only the overlapping run, preserving the offset
    // continuation behind the vanities and the two independent landings.
    if(east.length===2&&opposite.length===1){
      const [inside,outside]=east.sort((l,r)=>l.s-r.s);
      const end=opposite[0],depth=outside.s-inside.s;
      const spans=traces.filter(l=>l.e-l.s>12&&Math.abs(l.e-inside.s)<1&&
        l.lo>front+48&&l.hi<front+78&&l.hi-l.lo<2);
      const stairs=traces.filter(l=>l.s>outside.s&&l.s<outside.s+5&&l.e-l.s>25&&
        Math.abs(outside.hi-l.lo)<1&&l.hi-l.lo<1.5);
      const tails=traces.filter(l=>l.s<inside.s-10&&l.e>outside.s+8&&
        Math.abs(inside.hi-l.hi)<4&&l.hi-l.lo<2);
      if(depth<3||depth>6||inside.lo<rear-4||outside.lo>rear-18||inside.hi<outside.hi+20||
        end.e<outside.s||end.e>outside.s+5||spans.length!==1||stairs.length!==1||tails.length!==1)continue;
      const shelf=spans[0],step=stairs[0],tail=tails[0],joint=y(shelf.q);
      const stubs=traces.filter(l=>l.s>shelf.s-1&&l.s<shelf.s+1&&l.e<shelf.e-5&&
        l.lo>joint-3&&l.hi<=joint&&l.e-l.s<8);
      const connecting=gates.filter(l=>Math.abs(l.e-shelf.s)<1&&Math.abs(l.hi-joint)<2&&l.hi-l.lo<1);
      if(connecting.length!==1||stubs.length!==1||dist(px(stubs[0].p),px(connecting[0].q))>1)continue;
      if([...fixed,...slides,...doors].some(l=>{
        const r=project(l);
        return r.s<outside.e+1&&r.e>inside.s-1&&r.hi>outside.lo&&r.lo<inside.hi;
      }))continue;
      if(traces.some(l=>![inside,outside,back,end,shelf,tail].includes(l)&&
        l.s<outside.e+1&&l.e>inside.s-1&&l.hi>roof+2&&l.lo<joint))continue;
      const axis=(inside.s+outside.s)/2;
      if(samples(56,f=>{
        const t=front+2+(joint-front-4)*f;
        return ink(inside.s,t)>125&&Math.max(ink(outside.s,t),ink(outside.s+1,t))>125&&
          Math.max(ink(axis,t),ink(axis+.75,t))>100;
      })<48||samples(24,f=>ink(shelf.s+1+f*(inside.s-shelf.s-2),joint)>120)<18)continue;
      const on=(l:typeof tail,s:number)=>at(s,y(l.p)+(s-l.s)*(y(l.q)-y(l.p))/(l.e-l.s));
      const landing=at(outside.s,joint),corner=at(outside.s,y(step.p)),start=connecting[0].q;
      const meet=at(axis,y(start)+(joint-y(start))*(axis-x(start))/(outside.s-x(start)));
      const turn=at(inside.s,y(start)+(joint-y(start))*(inside.s-x(start))/(outside.s-x(start)));
      right=axis;
      local.set(inside.line,[{a:turn,b:on(tail,inside.s)}]);
      local.set(outside.line,[{a:at(axis,outside.lo),b:meet},{a:landing,b:corner}]);
      local.set(end.line,[{a:gate.q,b:at(axis,y(gate.q))}]);
      local.set(step.line,[{a:corner,b:step.q}]);
      local.set(shelf.line,[{a:start,b:landing}]);
      local.set(stubs[0].line,[]);
    }
    local.set(back.line,[{a:left,b:roofAt(right)}]);
    if([...local.keys()].some(l=>changes.has(l)))continue;
    for(const [l,parts] of local)changes.set(l,parts);
    if(swing)added.push(swing);
    if(pier)posts.push(pier);
  }
  if(!changes.size||doors.length+added.length>150||posts.length>200)return;
  const result=walls.flatMap(l=>changes.get(l)??l);
  if(result.length<=512&&[...result,...added,...posts].every(l=>valid(l.a)&&valid(l.b)&&dist(l.a,l.b)>0))
    return {walls:result,doors:[...doors,...added],slidingAccess:slides,posts};
}
