import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';

type Kind='vanitySingle'|'vanityRight'|'vanityDouble';
type Item=[Kind,[number,number][]];
type Interior=[number,[number,number][]];
type Ink=(x:number,y:number)=>number;
type Bowl={x:number;rim:number;front:number};
const range=(a:number,b:number)=>Array.from({length:Math.max(0,b-a+1)},(_,i)=>a+i);
const sides=[-1,1],shoulder=range(3,9);
const abs=Math.abs;

// Local horizontal coordinates put the plumbing at the top. Look for an
// empty, inset bowl with two rear strokes separated by a white channel.
// The tap crosses that channel and continues towards the wall. Neither a
// plain rectangle nor a label inside a rectangular frame is a match.
function bowl(ink:Ink,x:number,rim:number,right:boolean):Bowl|undefined{
  const rear=(y:number)=>sides.every(k=>shoulder.filter(i=>ink(x+i*k,y)>96).length>=6);
  if(!rear(rim))return;
  const core=(y:number)=>Math.max(ink(x-1,y),ink(x,y),ink(x+1,y));
  const white=(y:number)=>sides.every(k=>shoulder.filter(i=>ink(x+i*k,y)<38).length>=6);
  const channel=range(rim-2,rim-1).find(y=>white(y)&&core(y)>75&&
    (rear(y-1)||rear(y-2)));
  if(channel===undefined)return;
  // A faucet has a narrow stem, not a row of text or a dimension line.
  const stem=range(channel-6,channel-2).filter(y=>core(y)>88&&
    sides.every(k=>ink(x+3*k,y)<88));
  const spout=range(rim+1,rim+5).filter(y=>core(y)>140&&white(y));
  if(right?spout.length<3:stem.length<2)return;
  if(range(rim+2,rim+7).filter(white).length<6||core(rim+7)>48)return;
  if(!sides.every(k=>range(11,13).some(distance=>
    range(rim,rim+8).filter(y=>ink(x+k*distance,y)>94).length>=8)))return;
  // A lighter rim on an offset hand basin can span two antialiased rows.
  const front=range(rim+9,rim+12).find(y=>rear(y)||right&&sides.every(k=>
    shoulder.every(i=>ink(x+i*k,y)+ink(x+i*k,y+1)>124)));
  if(front===undefined||!white(front-2))return;
  return {x,rim,front};
}

// A segmented void can be the white interior of a printed bowl. Trace it
// independently of the slab. Require uninterrupted ink on all four sides
// and a completely blank interior, not just the tap and the two shoulders.
function closedRim(ink:Ink,{x,rim,front}:Bowl){
  const y=Math.floor((rim+front)/2);
  const edge=(dx:number,dy:number)=>range(1,14).find(i=>ink(x+dx*i,y+dy*i)>=48);
  const l=x-(edge(-1,0)??0),r=x+(edge(1,0)??0),t=y-(edge(0,-1)??0),b=y+(edge(0,1)??0);
  if(r-l<22||r-l>26||b-t<9||b-t>12||abs(t-rim)>1||abs(b-front)>1)return;
  for(let u=l;u<=r;u++)for(let v=t;v<=b;v++){
    const dark=ink(u,v);
    if(u===l||u===r||v===t||v===b?dark<95:dark>=48)return;
  }
  return {l,r,t,b};
}

// Measure a light, continuous countertop face and back strip, separate
// from the dark outline of the bowl. Require a clear approach in front.
function counter(ink:Ink,length:number,right:boolean){
  const found:Bowl[]=[];
  for(let x=14;x<length-13;x++){
    if(right&&(x<length*.68||x>length*.78))continue;
    for(let y=6;y<=15;y++){
      if(ink(x,y)<95||ink(x-6,y)<90||ink(x+6,y)<90)continue;
      const hit=bowl(ink,x,y,right);
      if(!hit)continue;
      if(found.some(b=>abs(b.x-x)<4&&abs(b.rim-y)<3))continue;
      found.push(hit);
      if(found.length>2)return;
    }
  }
  if(!found.length)return;
  const [a,b]=found;
  let kind:Kind=right?'vanityRight':'vanitySingle';
  let left=0,end=length;
  const column=(x:number,from:number,to:number,threshold:number)=>
    range(from,to).filter(y=>ink(x,y)>threshold).length/(to-from+1);
  if(b){
    const spacing=b.x-a.x;
    if(right||spacing<54||spacing>68||abs(a.front-b.front)>1||abs(a.rim-b.rim)>1)return;
    // Each end must have its own printed vertical return. Never infer a
    // second bowl or extend the top to the full length of the room.
    const cap=(u:number)=>range(Math.round(u)-3,Math.round(u)+3)
      .find(x=>column(x,2,a.front+1,60)>.87);
    const l=cap(a.x-spacing/2),r=cap(b.x+spacing/2);
    if(l===undefined||r===undefined||l< -1||r>length+1||abs(l+r-a.x-b.x)>4)return;
    left=Math.max(0,l);end=Math.min(length,r+1);kind='vanityDouble';
  }else{
    if(length<57||length>80||(!right&&abs(a.x-length/2)>3))return;
    if(![0,length].every(x=>range(x-4,x+4).some(k=>column(k,2,a.front,132)>.8)))return;
  }
  const span=range(left+2,end-3);
  const fraction=(y:number,low:number,high:number)=>span.filter(x=>{
    const v=ink(x,y);return v>=low&&v<=high;
  }).length/span.length;
  const front=range(a.front+2,a.front+8).reverse().find(y=>fraction(y,40,158)>.78&&
    fraction(y+1,0,36)>.62);
  if(front===undefined)return;
  if(!range(-7,1).some(y=>fraction(y,143,255)>.75))return;
  const rear=b||right?0:range(2,a.rim-2).find(y=>fraction(y,48,150)>.81);
  if(rear===undefined||front-rear<17||front-rear>29)return;
  // Both the length and the depth are observed. Reject shelf-like marks,
  // isolated appliance symbols and the reference grid behind a callout.
  const ratio=(front-rear)/(end-left);
  if(b?ratio<.18||ratio>.24:ratio<.23||ratio>.37)return;
  return {kind,left,right:end,back:rear,front,bowl:a};
}

/** Raster fallback only. Pass these candidates through fitServiceSymbols. */
export function vanitySymbols(sheet:SheetPixels,level:VolumeLevel,wetInteriors?:Interior[],offset=0):Item[]{
  const {pixels,width:w,height:h}=sheet;
  if(!(level.width>0&&level.height>0)||level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length||
      !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.max(w,h)<1950||Math.max(w,h)>2050||
      Math.min(w,h)<800||w*h!==pixels.length||level.rooms.length>400||
      abs(w*level.height/(h*level.width)-1)>.006)return [];
  const out:Item[]=[];
  const profiles:Interior[]=[];
  let budget=18000;
  for(const room of level.rooms){
    if(room.kind!=='room'||!room.polygon||room.polygon.length!==4||room.reference||room.candidate||
       room.inferred||room.learned||room.axis||typeof room.label!=='string')continue;
    const label=room.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
    const right=/\bTOCADOR\b/.test(label);
    if(!right&&!/\b(S\.?\s*S|BANOS?|BATHROOMS?|SALLE DE BAINS?|WASHROOM)\b/.test(label))continue;
    if(/\b(WC|INODORO|DUCHA|SHOWER|DOUCHE|TOILETS?|PASILLO|CIRCULACION|CORRIDOR|TERRAZA|TERRACE)\b/.test(label))continue;
    const corners=room.polygon.map(p=>[Math.round(p.x*w/100),Math.round(p.y*h/100)]);
    if(corners.some(([x,y])=>!Number.isFinite(x+y)||x<9||y<9||x>w-9||y>h-9))continue;
    const xs=new Set(corners.map(p=>p[0])),ys=new Set(corners.map(p=>p[1]));
    if(xs.size!==2||ys.size!==2||new Set(corners.map(([x,y])=>x+y*w)).size!==4||
        corners.some(([x,y],i)=>{const [u,v]=corners[(i+1)%4];return x!==u&&y!==v;}))continue;
    const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
    if(Math.min(r-l,b-t)<48||Math.max(r-l,b-t)>300)continue;
    const options:Item[]=[];
    let profile:[number,number][]|undefined;
    for(const [x,y,dx,dy] of [[l,t,1,0],[r,t,0,1],[r,b,-1,0],[l,b,0,-1]]){
      const length=dx?r-l:b-t;
      if(length<57||(length>80&&(length<110||right)))continue;
      budget-=length;
      if(budget<0)return [];
      const ink:Ink=(u,v)=>{
        const col=Math.floor(x+(u+.5)*dx-(v+.5)*dy),row=Math.floor(y+(u+.5)*dy+(v+.5)*dx);
        const p=pixels[row*w+col];
        return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      const top=counter(ink,length,right);
      if(!top)continue;
      const at=(u:number,v:number):[number,number]=>[(x+dx*u-dy*v)*100/w,(y+dy*u+dx*v)*100/h];
      options.push([top.kind,[at(top.left,top.back),at(top.right,top.back),
        at(top.right,top.front),at(top.left,top.front)]]);
      if(!wetInteriors||top.kind!=='vanitySingle'||level.footprints.length>64)continue;
      const rim=closedRim(ink,top.bowl);
      if(!rim)continue;
      // The void must follow the exact pixel edges of this blank region.
      // Supply the measured stroke centres for the independent fitting checks.
      const {l:left,r:end,t:rear,b:front}=rim;
      const blank=[at(left+1,rear+1),at(end,rear+1),at(end,front),at(left+1,front)];
      if(level.footprints.some(q=>q.length===4&&blank.every(([u,v])=>
        q.some(p=>abs(p.x-u)*w<1&&abs(p.y-v)*h<1)))){
        profile=[at(left+.5,rear+.5),at(end+.5,rear+.5),at(end+.5,front+.5),at(left+.5,front+.5)];
      }
    }
    if(options.length===1){
      if(profile)profiles.push([offset+out.length,profile]);
      out.push(options[0]);
    }
  }
  if(out.length>32)return [];
  wetInteriors?.push(...profiles);
  return out;
}
