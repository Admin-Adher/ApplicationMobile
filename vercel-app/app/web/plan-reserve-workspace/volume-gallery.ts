import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Gallery = { walls:WallTrace[]; posts:WallTrace[]; rails:WallTrace[] };

// A narrow hatched perimeter strip can dominate a line detector even when
// the PDF shows an open gallery. Require both parallel outlines, individual
// solid piers between them, the walking strip and a second facade beyond.
// Orientation and spacing of neighbouring piers never generate new ones.
export function traceGallery(raster:SheetPixels,walls:WallTrace[],footprints:Point[][]):Gallery {
  const {width:w,height:h,pixels}=raster;
  const unchanged={walls,posts:[],rails:[]};
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||!walls.length||walls.length>480||
    !footprints.length||footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||!r.every(valid))||walls.some(s=>!valid(s.a)||!valid(s.b)))return unchanged;

  const points=footprints.flat();
  function inspect(vertical:boolean,reverse:boolean):Gallery|undefined {
    const cols=vertical?h:w,rows=vertical?w:h;
    const u=(p:Point)=>(vertical?p.y:p.x)*cols/100;
    const v=(p:Point)=>(reverse?100-(vertical?p.x:p.y):(vertical?p.x:p.y))*rows/100;
    const left=Math.round(Math.min(...points.map(u))), right=Math.round(Math.max(...points.map(u)))-1;
    const edge=Math.round(Math.min(...points.map(v)));
    const span=right-left+1;
    if(span<Math.max(150,cols*.34))return;
    const candidates=walls.filter(({a,b})=>Math.abs(v(a)-v(b))<1.6&&
      Math.abs(v(a)-edge)<Math.max(7,span*.009)&&Math.abs(u(a)-u(b))>span*.018);
    if(!candidates.length)return;
    const at=(x:number,y:number)=>{
      const row=reverse?rows-1-y:y;
      const p=pixels[vertical?x*w+row:row*w+x];
      return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    function ink(y:number,threshold:number) {
      let count=0;
      for(let x=left;x<=right;x++)if(at(x,y)<threshold)count++;
      return count/span;
    }
    const strong=(y:number)=>ink(y,106)>.92;
    const end=Math.min(rows-1,edge+Math.max(22,Math.ceil(span*.047)));
    const bands:{start:number;end:number}[]=[];
    for(let y=Math.max(0,edge-2);y<=end;y++) {
      if(!strong(y))continue;
      const band=bands[bands.length-1];
      if(band&&band.end===y-1)band.end=y;
      else bands.push({start:y,end:y});
      if(bands.length===3&&y===bands[2].start)break;
    }
    if(bands.length!==3)return;
    const [rim,inner,back]=bands;
    const hatch=inner.start-rim.end-1,depth=back.start-inner.end-1;
    if(Math.abs(rim.start-edge)>3||hatch<1||depth<6||depth>span*.038||
      hatch>depth*.85||inner.end-inner.start>depth*.4)return;
    const pattern=ink(rim.end+Math.ceil(hatch/2),180);
    if(pattern<.12||pattern>.88||ink(rim.end+Math.ceil(hatch/2),90)<.05)return;
    const line=candidates.filter(({a,b})=>
      Math.min(v(a),v(b))>=rim.start-1&&Math.max(v(a),v(b))<=inner.end+1.6);
    const covered=new Uint8Array(span);
    for(const {a,b} of line) {
      const first=Math.max(0,Math.floor(Math.min(u(a),u(b)))-left);
      const last=Math.min(span,Math.ceil(Math.max(u(a),u(b)))-left);
      if(last>first)covered.fill(1,first,last);
    }
    if(covered.reduce((n,c)=>n+c,0)<span*.75)return;

    const point=(x:number,y:number)=>{
      const along=x*100/cols, across=(reverse?rows-y:y)*100/rows;
      return vertical?{x:across,y:along}:{x:along,y:across};
    };
    const posts:WallTrace[]=[];
    let first=-1,start=-1,last=-1,occupied=0,clear=0;
    for(let x=left;x<=right+1;x++){
      let dark=0,front=0;
      const half=Math.floor(depth/2);
      if(x<=right)for(let y=inner.end+1;y<back.start;y++)if(at(x,y)<183){
        dark++;
        if(y<=inner.end+half)front++;
      }
      if(x<=right&&dark<=depth*.32)clear++;
      // A recessed pier face has two dark returns and a printed solid
      // web across its outer half. Do not split it into two supports.
      if(dark>=depth*.84||(dark>=depth*.56 && front>=half*.9)){
        if(start<0)start=x;
        continue;
      }
      if(start<0)continue;
      const length=x-start;
      if(length>depth*2.15)return;
      if(length>=Math.max(4,depth*.42)){
        let solid=0,fill=0;
        for(let i=start;i<x;i++)for(let y=inner.end+1;y<back.start;y++){
          const value=at(i,y);
          if(value<77)solid++;
          else if(value<166)fill++;
        }
        // Filled material with an outline. Reject single gridlines,
        // black dashed annotation leaders and empty rectangles.
        if(solid>=length*depth*.14&&fill>=length*depth*.18){
          const y=(inner.end+1+back.start)/2;
          posts.push({a:point(start,y),b:point(x,y)});
          if(first<0)first=start;
          last=x;occupied+=length;
        }
      }
      start=-1;
    }
    if(posts.length<4||posts.length>80||last-first<span*.77||clear<span*.49||
      occupied<span*.06||occupied>span*.48)return;

    // There must be a clear aisle and a separate, sustained wall line
    // beyond it. A hatched solid wall or a row of symbols is insufficient.
    let blank=0,total=0,facade=false;
    for(let y=back.start+2;y<Math.min(rows,back.start+depth*14);y++){
      const occupancy=ink(y,195);
      if(occupancy>.53&&ink(y,105)>.4&&y+1<rows&&ink(y+1,125)>.4){
        facade=total>=2.4*depth&&blank>=total*.76;
        break;
      }
      if(occupancy<.16)blank++;
      total++;
    }
    if(!facade)return;
    const y=(rim.start+inner.end+1)*.5;
    const rails:WallTrace[]=[];
    for(let x=left;x<=right;x++){
      if(at(x,rim.start)>=106)continue;
      const x0=x;
      while(x<=right&&at(x,rim.start)<106)x++;
      if(x-x0>depth)rails.push({a:point(x0,y),b:point(x,y)});
    }
    if(!rails.length||rails.length>8)return;
    const removed=new Set(line);
    return {walls:walls.filter(s=>!removed.has(s)),posts,rails};
  }
  // Opposite or competing detections need an explicit review.
  const matches=[inspect(false,false),inspect(false,true),inspect(true,false),inspect(true,true)]
    .filter((g):g is Gallery=>!!g);
  return matches.length===1 ? matches[0] : unchanged;
}

