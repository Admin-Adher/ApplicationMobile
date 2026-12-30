import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Gallery = { walls:WallTrace[]; posts:WallTrace[]; rails:WallTrace[] };

// A narrow hatched perimeter strip can dominate a line detector even when
// the PDF shows an open gallery. Require both parallel outlines, individual
// solid piers between them, the walking strip and a second facade beyond.
// Orientation and spacing of neighbouring piers never generate new ones.
export function galleryProfile(raster:SheetPixels,footprints:Point[][],outside:boolean) {
  const {width:w,height:h,pixels}=raster;
  const points=footprints.flat();
  function inspect(vertical:boolean,reverse:boolean) {
    const cols=vertical?h:w,rows=vertical?w:h;
    const u=(p:Point)=>(vertical?p.y:p.x)*cols/100;
    const v=(p:Point)=>(reverse?100-(vertical?p.x:p.y):(vertical?p.x:p.y))*rows/100;
    const at=(x:number,y:number)=>{
      if(x<0||x>=cols||y<0||y>=rows)return 255;
      const row=reverse?rows-1-y:y;
      const p=pixels[vertical?x*w+row:row*w+x];
      return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    const startX=Math.round(Math.min(...points.map(u))), endX=Math.round(Math.max(...points.map(u)))-1;
    const edge=Math.round(Math.min(...points.map(v)));
    const span=endX-startX+1;
    if(span<Math.max(120,cols*.28))return;
    const extent=Math.round(Math.max(...points.map(v)));
    // A clipped room perimeter may stop several wall widths short of the
    // gallery ends. Scan the printed rails themselves for their extents.
    // The displaced slab remains a check, never the source of the rail.
    function independent() {
      const first=Math.max(0,edge-Math.ceil(span*.22));
      const last=Math.min(rows-1,edge+Math.ceil(span*.08));
      const minimum=Math.max(150,cols*.34,span*.78);
      const candidates:{left:number;right:number;y:number}[]=[];
      // A qualifying run covers at least floor(width / 8) samples and
      // misses at most 5% of its width. Reject only impossible rows,
      // then find the exact ends and density using all their pixels.
      const required=Math.floor(minimum*(1/8-.05))-1;
      for(let y=first;y<=last;y++){
        let hits=0;
        for(let x=0;x<cols&&hits<required;x+=8)if(at(x,y)<165)hits++;
        if(hits<required)continue;
        let start=0,miss=0,dark=0;
        for(let x=0;x<=cols;x++){
          if(x<cols&&at(x,y)<165){if(!dark)start=x;dark++;miss=0;continue;}
          if(x<cols&&++miss<=2)continue;
          const right=x===cols?x-1-miss:x-miss;
          const width=right-start+1;
          if(width>=minimum && dark>=width*.95 &&
            Math.min(endX,right)-Math.max(startX,start)+1>=width*.76){
            candidates.push({left:start,right,y});
            if(candidates.length>64)return;
          }
          miss=dark=0;

        }
      }
      // Three parallel printed lines must agree on both end returns.
      for(let i=0;i<candidates.length-2;i++){
        const a=candidates[i];
        if(!outside&&Math.abs(edge-a.y)>3)continue;
        const tolerance=Math.max(4,span*.008);
        const parallel=candidates.slice(i+1).filter(b=>b.y>a.y+1&&b.y-a.y<span*.055&&
          Math.abs(a.left-b.left)<tolerance&&Math.abs(a.right-b.right)<tolerance);
        if(parallel.length<2||parallel[parallel.length-1].y-parallel[0].y<6)continue;
        const found=read(a.left,a.right,a.y,true);
        if(found?.sides)return found;
      }
    }
    function read(left:number,right:number,anchor:number,direct:boolean) {
      const span=right-left+1;
      if(span<Math.max(150,cols*.34))return;
      function ink(y:number,threshold:number) {
        let count=0;
        for(let x=left;x<=right;x++)if(at(x,y)<threshold)count++;
        return count/span;
      }
      const limit=direct?165:135;
      const strong=(y:number)=>{
        let missed=0;
        for(let x=left;x<=right;x++)if(at(x,y)>=limit&&++missed>span*.08)return false;
        return (span-missed)/span>.92;
      };
      const end=Math.min(rows-1,anchor+Math.max(22,Math.ceil(span*.047)));
      const bands:{start:number;end:number}[]=[];
      for(let y=direct?anchor:Math.max(0,anchor-(outside?Math.ceil(span*.14):2));y<=end;y++) {
        if(!strong(y))continue;
        const band=bands[bands.length-1];
        if(band&&band.end===y-1)band.end=y;
        else bands.push({start:y,end:y});
        if(bands.length===3&&y===bands[2].start)break;
      }
      if(bands.length!==3)return;
      const [rim,inner,back]=bands;
      const hatch=inner.start-rim.end-1,depth=back.start-inner.end-1;
      if((!outside && Math.abs(rim.start-edge)>3)||hatch<1||depth<6||depth>span*.038||
        hatch>depth*.85||inner.end-inner.start>depth*.4)return;
      const pattern=ink(rim.end+Math.ceil(hatch/2),direct?155:180);
      if(pattern<.12||pattern>.88||ink(rim.end+Math.ceil(hatch/2),90)<.05)return;
      const point=(x:number,y:number)=>{
        const along=x*100/cols, across=(reverse?rows-y:y)*100/rows;
        return vertical?{x:across,y:along}:{x:along,y:across};
      };
      const posts:WallTrace[]=[];
      let first=-1,start=-1,last=-1,occupied=0,clear=0;
      for(let x=left;x<=right+1;x++){
        let dark=0,front=0,heavy=0;
        const half=Math.floor(depth/2);
        if(x<=right)for(let y=inner.end+1;y<back.start;y++)if(at(x,y)<183){
          dark++;
          if(at(x,y)<140)heavy++;
          if(y<=inner.end+half)front++;
        }
        if(x<=right&&(direct?heavy:dark)<=Math.max(2,depth*.34))clear++;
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
      let blank=0,total=0,facade=0;
      for(let y=back.start+2;y<Math.min(rows,back.start+depth*14);y++){
        const occupancy=ink(y,195);
        if(occupancy>.53&&ink(y,105)>.4&&y+1<rows&&ink(y+1,125)>.4){
          if(total>=2.4*depth&&blank>=total*.76)facade=y;
          break;
        }
        if(occupancy<.16)blank++;
        total++;
      }
      if(!facade)return;
      const y=(rim.start+inner.end+1)*.5;
      const rails:WallTrace[]=[];
      for(let x=left;x<=right;x++){
        if(at(x,rim.start)>=limit)continue;
        const x0=x;
        while(x<=right&&at(x,rim.start)<limit)x++;
        if(x-x0>depth)rails.push({a:point(x0,y),b:point(x,y)});
      }
      if(!rails.length||rails.length>8)return;
      const tolerance=Math.max(2,Math.round(span*.004));
      function hasReturn(x:number) {
        for(let i=x-tolerance;i<=x+tolerance;i++){
          let hits=0;
          for(let y=back.start+1;y<facade;y++)if(at(i,y)<185)hits++;
          if(hits>=(facade-back.start-1)*.92)return true;
        }
        return false;
      }
      const sides=hasReturn(left)&&hasReturn(right);
      return {u,v,at,point,left,right,span,top:rim.start,inner:inner.end,back:back.start,
        facade,extent,sides,vertical,reverse,posts,rails};
    }
    const local=read(startX,endX,edge,false);
    if(local?.sides)return local;
    return independent()??local;
  }
  const matches=[inspect(false,false),inspect(false,true),inspect(true,false),inspect(true,true)]
    .filter(g=>!!g);
  return matches.length===1 ? matches[0] : undefined;
}

export function traceGallery(raster:SheetPixels,walls:WallTrace[],footprints:Point[][]):Gallery {
  const {width:w,height:h,pixels}=raster;
  const unchanged={walls,posts:[],rails:[]};
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||!walls.length||walls.length>480||
    !footprints.length||footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||!r.every(valid))||walls.some(s=>!valid(s.a)||!valid(s.b)))return unchanged;

  const profile=galleryProfile(raster,footprints,false);
  if(!profile)return unchanged;
  const {u,v,top,inner,left,span,posts,rails}=profile;
  const candidates=walls.filter(({a,b})=>Math.abs(v(a)-v(b))<1.6&&Math.abs(u(a)-u(b))>span*.018);
  const line=candidates.filter(({a,b})=>
    Math.min(v(a),v(b))>=top-1&&Math.max(v(a),v(b))<=inner+1.6);
  const covered=new Uint8Array(span);
  for(const {a,b} of line) {
    const first=Math.max(0,Math.floor(Math.min(u(a),u(b)))-left);
    const last=Math.min(span,Math.ceil(Math.max(u(a),u(b)))-left);
    if(last>first)covered.fill(1,first,last);
  }
  if(!profile.sides&&covered.reduce((n,c)=>n+c,0)<span*.75)return unchanged;

  const removed=new Set(line);
  return {walls:walls.filter(s=>!removed.has(s)),posts,rails};
}
