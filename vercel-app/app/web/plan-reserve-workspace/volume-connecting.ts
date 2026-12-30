import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { WallTrace } from './volume-walls';
import type { DoorCut } from './volume-entrance';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;
const arc=Array.from({length:20},(_,i)=>{
  const t=.14+1.26*i/19;
  return {c:Math.cos(t),s:Math.sin(t)};
});

// In a short connecting lobby the two doors open inwards and the two
// parked leaves run along opposite returns. Check the entire quarter arc
// and its straight threshold independently at each end.
function swing(ink:Ink,width:number,height:number){
  // A parked leaf can share pixels with its return. Require an extra
  // short stroke along the hinge half, not just the full-width return.
  const parked:number[]=[];
  for(let y=0;y<=5;y++){
    let darker=0;
    for(let i=0;i<9;i++){
      const x=width*(.15+.025*i);
      if(ink(x,y)>90&&ink(x,y)-ink(width-x,y)>50)darker++;
    }
    if(darker>=6)parked.push(y);
  }
  if(!parked.length)return;
  let best:{x:number;y:number;r:number;score:number}|undefined;
  for(let x=-1;x<=4;x++)for(let y=0;y<=5;y++){
    if(!parked.some(d=>Math.abs(d-y)<=1))continue;
    for(let r=16;r<=26;r++){
      if(y+r>height+.5||y+r<height-9||r<width*.39||r>width*.65)continue;
      let sill=0,leaf=0;
      for(let j=1;j<=12;j++){
        const d=r*j/13;
        if(Math.max(ink(x-1,y+d),ink(x,y+d),ink(x+1,y+d))>115)sill++;
        if(Math.max(ink(x+d,y-.75),ink(x+d,y),ink(x+d,y+.75))>90)leaf++;
        if(sill+12-j<11||leaf+12-j<10)break;
      }
      if(sill<11||leaf<10)continue;
      let hits=0,strong=0,thin=0;
      const bins=[0,0,0,0];
      for(const [index,{c,s}] of arc.entries()){
        const at=(dr:number)=>ink(x+(r+dr)*c,y+(r+dr)*s);
        const peak=Math.max(at(-.7),at(0),at(.7));
        if(peak>87){
          bins[Math.floor(index/5)]++;
          hits++;
          if(peak>141)strong++;
          if(at(-2.3)<88&&at(2.3)<88)thin++;
        }
      }
      if(Math.min(...bins)<3||hits<17||strong<11||thin<9)continue;
      const score=hits+strong*.7+thin*.5+leaf*.4+sill*.4+(parked.includes(y)?2:0);
      if(!best||score>best.score)best={x,y,r,score};
    }
  }
  return best;
}

// The ink in a fixed pair of returns does not change while checking
// successive wall repairs. Keep just those readings for one sheet and
// rerun the obstruction, alignment and ambiguity checks on every edit.
type Sweeps={left:ReturnType<typeof swing>;right:ReturnType<typeof swing>};
export function connectionChecks(sheet:SheetPixels){
  const readings=new Map<string,Sweeps>();
  return (walls:WallTrace[],gate:(gap:WallTrace)=>boolean)=>scan(sheet,walls,gate,undefined,readings);
}

// A single arc must never justify opening another room. Find two
// transverse returns and two opposing swings, then check the full route
// for dividers and call the floor and obstruction veto on both doors.
export function connectingDoors(sheet:SheetPixels,walls:WallTrace[],gate:(gap:WallTrace)=>boolean,
  onPair?:(a:WallTrace,b:WallTrace)=>void){
  return scan(sheet,walls,gate,onPair);
}
function scan(sheet:SheetPixels,walls:WallTrace[],gate:(gap:WallTrace)=>boolean,
  onPair?:(a:WallTrace,b:WallTrace)=>void,readings?:Map<string,Sweeps>){
  const found=new Map<WallTrace,DoorCut[]>();
  const pairs:{gaps:WallTrace[];cuts:{wall:WallTrace;cut:DoorCut}[]}[]=[];
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  if(scale<.75||scale>1.2||w*h!==pixels.length||walls.length>512)return found;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const lines=walls.map(line=>({line,a:px(line.a),b:px(line.b)}));
  const caps=lines.filter(({a,b})=>{
    const len=Math.hypot(a.x-b.x,a.y-b.y);
    return len>=28&&len<=52;
  });
  let budget=60;
  for(let i=0;i<caps.length;i++){
    const {a,b}=caps[i],width=Math.hypot(a.x-b.x,a.y-b.y);
    const u=(b.x-a.x)/width,v=(b.y-a.y)/width;
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    for(let j=i+1;j<caps.length;j++){
      const other=caps[j],x=along(other.a),X=along(other.b);
      if(Math.abs(Math.min(x,X))>3||Math.abs(Math.max(x,X)-width)>3)continue;
      const da=across(other.a),db=across(other.b),height=Math.abs((da+db)/2),side=Math.sign(da);
      if(Math.abs(da-db)>1.5||height<20||height>36||height<width*.54||height>width*.91)continue;
      if(--budget<0)return found;
      const depth=(p:Point)=>across(p)*side;
      const ink:Ink=(x,y)=>{
        const col=Math.floor((a.x+u*x-v*y*side)*scale),row=Math.floor((a.y+v*x+u*y*side)*scale);
        if(col<0||col>=w||row<0||row>=h)return 0;
        const c=pixels[row*w+col];
        return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      // The centre of a partition may project a little past the returns,
      // but no wall may continue through the shared lobby.
      if(lines.some(s=>Math.max(along(s.a),along(s.b))>5&&Math.min(along(s.a),along(s.b))<width-5&&
        Math.max(depth(s.a),depth(s.b))>height*.26&&Math.min(depth(s.a),depth(s.b))<height*.74))continue;
      let clear=true;
      for(let t=0;t<=width;t++){
        let solid=0;
        const offset=t<6||t>width-6?2:1;
        for(let k=1;k<=12;k++){
          const d=height*(.18+.05*k);
          if(ink(t-offset,d)>110&&ink(t,d)>110&&ink(t+offset,d)>110)solid++;
        }
        if(solid>=10)clear=false;
      }
      for(const end of [0,width]){
        let blank=0;
        for(let d=5;d<=17;d+=2)for(let k=1;k<=10;k++)
          if(ink(end+(end?d:-d),height*k/11)<78)blank++;
        if(blank<59)clear=false;
      }
      if(!clear)continue;
      for(const sign of [-1,1]){
        const key=readings?[a.x,a.y,b.x,b.y,height,side,sign].join('/'):'';
        let pair=readings?.get(key);
        if(!pair){
          const left=swing((x,y)=>ink(x,sign===1?y:height-y),width,height);
          const right=left&&swing((x,y)=>ink(width-x,sign===1?height-y:y),width,height);
          pair={left,right};
          readings?.set(key,pair);
        }
        const {left,right}=pair;
        if(!left||!right||Math.abs(left.r-right.r)>2)continue;
        const distance=width-left.x-right.x;
        if(distance<1.53*Math.max(left.r,right.r)||distance>2.1*Math.min(left.r,right.r))continue;
        const cuts:{wall:WallTrace;cut:DoorCut}[]=[];
        const gaps:WallTrace[]=[];
        let valid=true;
        for(const [end,match] of [[0,left],[width,right]] as const){
          const forward=(end===0)===(sign===1);
          const lo=forward?match.y:height-match.y-match.r,hi=lo+match.r;
          const faces=lines.filter(s=>Math.abs(along(s.a)-end)<=4&&Math.abs(along(s.b)-end)<=4&&
            Math.min(depth(s.a),depth(s.b))<=lo+1&&Math.max(depth(s.a),depth(s.b))>=hi-1);
          if(faces.length>1){valid=false;break;}
          const face=faces[0];
          const world=(t:number)=>{
            const near=face?along(face.a)+(along(face.b)-along(face.a))*(t-depth(face.a))/(depth(face.b)-depth(face.a)):end;
            return {x:(a.x+u*near-v*t*side)*scale*100/w,y:(a.y+v*near+u*t*side)*scale*100/h};
          };
          const gap={a:world(lo),b:world(hi)};
          // A second, partial wall must not be mistaken for an open side.
          if(!unobstructed(sheet,walls,gap,face?.line)||!gate(gap)){valid=false;break;}
          gaps.push(forward?gap:{a:gap.b,b:gap.a});
          if(!face)continue;
          const p=depth(face.a),q=depth(face.b);
          if(Math.abs(q-p)*scale<22){valid=false;break;}
          const t=(lo-p)/(q-p),T=(hi-p)/(q-p);
          cuts.push({wall:face.line,cut:{lo:Math.max(0,Math.min(t,T)),hi:Math.min(1,Math.max(t,T))}});
        }
        if(valid)pairs.push({gaps,cuts});
      }
    }
  }
  // Ambiguous pairs cannot be used to adjust the floor or the walls.
  for(const pair of pairs){
    if(pairs.some(other=>other!==pair&&pair.gaps.some(a=>other.gaps.some(b=>sameOpening(sheet,a,b)))))continue;
    onPair?.(pair.gaps[0],pair.gaps[1]);
    for(const {wall,cut} of pair.cuts)found.set(wall,[...found.get(wall)??[],cut]);
  }
  return found;
}

function sameOpening({width:w,height:h}:SheetPixels,a:WallTrace,b:WallTrace){
  return Math.hypot((a.a.x+a.b.x-b.a.x-b.b.x)*w/200,(a.a.y+a.b.y-b.a.y-b.b.y)*h/200)<Math.max(w,h)/200;
}

// Keep a gap unlabelled if a wall crosses its centre, including an
// oblique segment or another face of the same thick partition.
function unobstructed({width:w,height:h}:SheetPixels,walls:WallTrace[],{a,b}:WallTrace,cut?:WallTrace){
  const dx=(b.x-a.x)*w,dy=(b.y-a.y)*h,length2=dx*dx+dy*dy;
  if(!(length2>0))return false;
  const along=(p:Point)=>((p.x-a.x)*w*dx+(p.y-a.y)*h*dy)/length2;
  const across=(p:Point)=>((p.y-a.y)*h*dx-(p.x-a.x)*w*dy)/length2;
  return walls.every(line=>line===cut||
    Math.min(along(line.a),along(line.b))>=.85||Math.max(along(line.a),along(line.b))<=.15||
    Math.min(across(line.a),across(line.b))>=.24||Math.max(across(line.a),across(line.b))<=-.24);
}

export function connectedPassages(sheet:SheetPixels,before:WallTrace[],after:WallTrace[],
  known:WallTrace[],gate:(gap:WallTrace)=>boolean):WallTrace[]{
  const gaps:WallTrace[]=[];
  if(after.length>512||known.length>=64)return gaps;
  connectingDoors(sheet,before,gate,(a,b)=>{
    if(!unobstructed(sheet,after,a)||!unobstructed(sheet,after,b))return;
    for(const gap of [a,b]){
      if(known.length+gaps.length>=64||!unobstructed(sheet,before,gap))continue;
      if(![...known,...gaps].some(g=>sameOpening(sheet,g,gap)))gaps.push(gap);
    }
  });
  return gaps;
}

// A swing can be found on one edge of the sill and split a short trace
// there, leaving the true wall returns on the other edge. Merge only
// double returns that straddle the same two-line threshold at both ends.
export function joinDoorReturns(sheet:SheetPixels,walls:WallTrace[],doors:WallTrace[],
  protectedLines:WallTrace[],gate:(gap:WallTrace)=>boolean){
  const keep={walls,doors};
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  if(scale<.75||scale>1.2||w*h!==pixels.length||walls.length>512||doors.length>64||
     protectedLines.length>1200||walls.length<6)return keep;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const changes=new Map<WallTrace,WallTrace|undefined>();
  const adjusted=doors.slice();
  for(const [index,door] of doors.entries()){
    if(protectedLines.includes(door))continue;
    const a=px(door.a),b=px(door.b),length=Math.hypot(a.x-b.x,a.y-b.y);
    if(!(length>=16&&length<=26))continue;
    const u=(b.x-a.x)/length,v=(b.y-a.y)/length;
    const X=(p:Point)=>(px(p).x-a.x)*u+(px(p).y-a.y)*v;
    const Y=(p:Point)=>(px(p).y-a.y)*u-(px(p).x-a.x)*v;
    const near=({a,b}:WallTrace)=>Math.min(X(a),X(b))<length+10&&Math.max(X(a),X(b))> -10&&
      Math.min(Y(a),Y(b))<4&&Math.max(Y(a),Y(b))> -4;
    const local=walls.filter(near);
    if(local.length!==6||local.some(l=>changes.has(l))||
      protectedLines.some(near)||doors.some(l=>l!==door&&near(l)))continue;
    const end=(t:number,s:number)=>{
      const x=(p:Point)=>(X(p)-t)*s;
      const lines=local.map(line=>{
        const [p,q]=x(line.a)<x(line.b)?[line.a,line.b]:[line.b,line.a];
        return {p,q,line};
      });
      const tiny=lines.filter(({p,q})=>Math.abs(x(p))<.01&&Math.abs(Y(p))<.01&&
        x(q)>1.5&&x(q)<9&&Math.abs(Y(q))<.2);
      const full=lines.filter(({p,q})=>x(p)>=-1.25&&x(p)<=.5&&x(q)>22&&
        Math.abs(Y(p))>.6&&Math.abs(Y(p))<2.6&&Math.abs(Y(q)-Y(p))<.2);
      const caps=lines.filter(({p,q})=>x(p)>1&&x(q)<9&&x(q)-x(p)<.2&&
        Math.min(Math.abs(Y(p)),Math.abs(Y(q)))<2.6&&Math.abs(Y(p)-Y(q))>26);
      if(tiny.length!==1||full.length!==1||caps.length!==1)return;
      const cap=caps[0],far=Math.abs(Y(cap.p))<Math.abs(Y(cap.q))?cap.q:cap.p;
      if(Math.abs(Y(far))>54||x(far)>x(tiny[0].q)+.5)return;
      return {tiny:tiny[0].line,full:full[0],cap:cap.line,far};
    };
    const left=end(0,-1),right=end(length,1);
    if(!left||!right||Math.abs(Y(left.far)-Y(right.far))>2||Y(left.full.p)*Y(right.full.p)<=0)continue;
    const outer=Math.abs(Y(left.full.p))>Math.abs(Y(right.full.p))?Y(left.full.p):Y(right.full.p);
    if(Math.abs(outer)<1.6||Math.abs(outer)>2.4||outer*Y(left.far)>=0)continue;
    const ink=(x:number,y:number)=>{
      const i=Math.floor((a.x+u*x-v*y)*scale),j=Math.floor((a.y+v*x+u*y)*scale);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const c=pixels[j*w+i];
      return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    let channel=0;
    for(let i=1;i<=16;i++){
      const t=length*(.12+.76*i/17);
      if(Math.min(ink(t,0),ink(t,outer))>ink(t,outer/2)+65&&
         Math.min(ink(t,0),ink(t,outer))>170&&ink(t,4)<80&&ink(t,-4)<80)channel++;
    }
    if(channel<14)continue;
    // Confirm the two printed continuations of the wall beyond the
    // opening. A second rail confined to the threshold is insufficient.
    let support=0;
    for(let i=1;i<=14;i++){
      if(ink(-i,outer/2)>140&&ink(length+i,outer/2)>140&&
         ink(-i,outer)>140&&ink(length+i,outer)>140)support++;
    }
    if(support<12)continue;
    const point=(x:number,y:number)=>({x:(a.x+u*x-v*y)*scale*100/w,y:(a.y+v*x+u*y)*scale*100/h});
    const gap={a:point(0,outer/2),b:point(length,outer/2)};
    if(!gate(gap)||!gate(door))continue;
    const repair=(e:typeof left,p:Point)=>{
      const {full,cap,far}=e;
      const t=cap.a===far?X(cap.b):X(cap.a);
      const corner=point(t,outer/2+(Y(full.q)-outer/2)*(t-X(p))/(X(full.q)-X(p)));
      changes.set(e.tiny,undefined);
      changes.set(full.line,full.p===full.line.a?{a:p,b:full.q}:{a:full.q,b:p});
      changes.set(cap,cap.a===far?{a:far,b:corner}:{a:corner,b:far});
    };
    repair(left,gap.a);repair(right,gap.b);
    adjusted[index]=gap;
  }
  return changes.size?{walls:walls.flatMap(l=>changes.has(l)?changes.get(l)??[]:l),doors:adjusted}:keep;
}
