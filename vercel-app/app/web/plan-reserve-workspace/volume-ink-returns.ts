import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

// A review point alone cannot close a wall. Require two measured junctions
// and uninterrupted ink across a matching slab edge. The caller re-audits.
export function inkReturns(sheet:SheetPixels,level:VolumeLevel,gaps:WallTrace[],access:WallTrace[],occupied:Point[][]){
  const out:WallTrace[]=[],walls=level.structuralWalls,{pixels,width:w,height:h}=sheet;
  if(!walls?.length||walls.length>480||!gaps.length||gaps.length>12||level.purpose||
    w*h!==pixels.length||Math.min(w,h)<600||Math.max(w,h)>2400||access.length>480||occupied.length>512)return out;
  const fixed=[...access,...level.jambs??[],...level.posts??[],...level.rails??[],...level.thresholds??[],
    ...level.openings??[],...level.doors??[],...level.passages??[],...level.sliders??[],...level.panelTracks??[]];
  const scale={x:w/100,y:h/100};
  for(const gap of gaps){
    const u=gap.a.x===gap.b.x?'y':'x',v=u==='x'?'y':'x';
    if(gap.a[v]!==gap.b[v])continue;
    const rect=(q:Point[])=>{
      const x=q.map(p=>p[u]*scale[u]),y=q.map(p=>p[v]*scale[v]);
      return {x:Math.min(...x),r:Math.max(...x),y:Math.min(...y),b:Math.max(...y)};
    };
    const box=(line:WallTrace)=>rect([line.a,line.b]);
    const g=box(gap),near=walls.map(box).filter(p=>p.y<=g.y+10&&p.b>=g.y-10);
    if(!(g.r-g.x>=48&&g.r-g.x<=220))continue;
    const bars=near.filter(p=>p.b-p.y<.2&&p.r-p.x>=24);
    const posts=near.filter(p=>p.r-p.x<.2&&p.b-p.y>=28&&Math.min(Math.abs(p.y-g.y),Math.abs(p.b-g.y))<=7);
    const left=bars.filter(p=>Math.abs(p.r-g.x)<2),right=bars.filter(p=>Math.abs(p.x-g.r)<2);
    const first=posts.filter(p=>Math.abs(p.x-g.x)<=4),last=posts.filter(p=>Math.abs(p.x-g.r)<=4);
    let start=0,end=0,axis=0,corner=0;
    const partition=first.length===1&&last.length===1&&!left.length&&!right.length;
    const seam=left.length===1&&right.length===1&&!first.length&&!last.length;
    if(partition){
      const a=first[0],b=last[0],k=Math.abs(a.y-g.y)<5?'y':'b';
      if(Math.abs(a[k]-g.y)>5||Math.abs(b[k]-g.y)>5||Math.abs(a[k]-b[k])>1.5)continue;
      start=a.x;end=b.x;axis=(a[k]+b[k])/2;
    }else if(seam){
      const a=left[0],b=right[0];
      if(Math.abs(a.y-b.y)>1.5||Math.abs(a.y-g.y)>2)continue;
      start=a.r;end=b.x;axis=(a.y+b.y)/2;
    }else if(last.length===1&&!right.length){
      // A long facade needs two separate measured rims, a parallel wall
      // entering the first, and a perpendicular return on the far end.
      const prior=gaps.filter(q=>q.a[v]===q.b[v]).map(box).filter(q=>q.r<g.x&&g.r-q.x<320&&Math.abs(q.y-g.y)<7);
      if(prior.length!==1)continue;
      const candidates=bars.filter(p=>p.r<prior[0].x&&p.r>prior[0].x-38&&Math.abs(p.y-prior[0].y)<4);
      if(candidates.length!==1)continue;
      const a=candidates[0],b=last[0];
      start=a.r;end=b.x;axis=a.y;corner=b.y;
      if(!(corner-axis>=2&&corner-axis<=10&&Math.abs(corner-g.y)<2))continue;
    }else continue;
    const top=Math.min(axis,g.y)-4,bottom=Math.max(axis,g.y)+4;
    if(!Number.isFinite(start+end+axis+corner)||start<10||end>scale[u]*100-10||top<8||bottom>scale[v]*100-8)continue;
    const hits=(p:ReturnType<typeof rect>)=>p.r>start-2&&p.x<end+2&&p.b>top&&p.y<bottom;
    if(fixed.some(l=>hits(box(l)))||occupied.some(q=>hits(rect(q)))||[...walls,...out].some(l=>{
      const p=box(l);return hits(p)&&p.r>start+1&&p.x<end-1;
    }))continue;
    const ink=(i:number,j:number)=>{
      const p=pixels[u==='x'?j*w+i:i*w+j];
      return Math.max(p&255,p>>>8&255,p>>>16&255);
    };
    const from=Math.ceil(start),to=Math.floor(end),length=to-from;
    let valid=true;
    for(let i=from;i<to;i++){
      let dark=0,pale=0;
      for(let j=Math.floor(top);j<=bottom;j++){
        const tone=ink(i,j);if(tone<(seam?155:120))dark++;if(tone<180)pale++;
      }
      if(!dark||pale<(corner?6:seam?4:3)){valid=false;break;}
    }
    if(!valid)continue;
    const rows:number[]=[];
    for(let j=Math.ceil(top);j<=bottom;j++){
      let dark=0,pale=0;
      for(let i=from;i<to;i++){const t=ink(i,j);if(t<120)dark++;if(t<180)pale++;}
      if(pale>=.98*length&&dark>=.85*length)rows.push(j);
    }
    if(!rows.length||Math.min(...rows.map(j=>Math.abs(j-axis)))>2)continue;
    if(seam){
      let hatch=0;
      for(let i=from;i<to;i++)if(Math.min(ink(i,rows[0]+2),ink(i,rows[0]+3))<120)hatch++;
      if(hatch<.7*length||hatch>.97*length)continue;
    }else if(rows[rows.length-1]-rows[0]<(corner?5:2))continue;
    if(partition){
      const middle=Math.floor((rows[0]+rows[rows.length-1])/2);
      let clear=0;
      for(let i=from;i<to;i++)if(ink(i,middle)>190)clear++;
      if(clear<.75*length)continue;
    }
    const point=(i:number,j:number)=>u==='x'?{x:i/scale.x,y:j/scale.y}:{x:j/scale.x,y:i/scale.y};
    if(corner){
      for(let j=Math.floor(axis);j<=corner;j++)if(Math.min(ink(Math.floor(end)-1,j),ink(Math.floor(end),j),ink(Math.floor(end)+1,j))>120)valid=false;
      if(!valid)continue;
      out.push({a:point(end,axis),b:point(end,corner)});
    }
    out.push({a:point(start,axis),b:point(end,axis)});
  }
  return out;
}
