import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Pier=WallTrace & {square:true};
type Point=WallTrace['a'];

// Some rotated wings wrap around a column grid aligned to the page.
// Search only the narrow channel between the perimeter and its inset.
// The two wall traces and a dark outline around a grey core are required.
export function insetPiers(sheet:SheetPixels,level:VolumeLevel):Pier[]{
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],rings=level.footprints??[],posts=level.posts??[];
  if(!walls.length||walls.length>512||!rings.length||rings.length>128||posts.length>=200||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||scale<.75||scale>1.2||
    w*h>4_000_000||w*h!==pixels.length)return [];
  const px=(p:Point)=>({x:w*p.x/100,y:h*p.y/100});
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const frame=({a,b}:WallTrace)=>{
    const start=px(a),end=px(b),dx=end.x-start.x,dy=end.y-start.y,length=Math.hypot(dx,dy);
    const u=dx/length,v=dy/length;
    const along=(p:Point)=>u*(p.x-start.x)+v*(p.y-start.y);
    const side=(p:Point)=>u*(p.y-start.y)-v*(p.x-start.x);
    return {start,end,length,u,v,along,side};
  };
  const keep=[...posts,...level.sliders??[],...level.openings??[],...level.doors??[],...level.passages??[],
    ...level.slidingAccess??[],...level.suiteAccess??[],...level.halls??[],...level.sideAccess??[],...level.thresholds??[]];
  if(keep.length>600||[...walls,...keep].some(q=>!valid(q?.a)||!valid(q.b)))return [];
  const lines=walls.map(frame),blocked=keep.map(frame);
  const tone=(x:number,y:number)=>{
    const c=pixels[y*w+x];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const radius=Math.round(5*scale);
  const score=(x:number,y:number)=>{
    if(x<2*radius||x>=w-2*radius||y<2*radius||y>=h-2*radius)return 0;
    let rim=0,fill=0,white=0,clear=0;
    const m=radius-2;
    for(const dir of [-1,1]){
      let hEdge=0,vEdge=0;
      for(let j=-m;j<=m;j++){
        if(tone(x+j,y+dir*radius)<82)hEdge++;
        if(tone(x+dir*radius,y+j)<82)vEdge++;
        if(tone(x+j,y+dir*(radius+2))>185)clear++;
        if(tone(x+dir*(radius+2),y+j)>185)clear++;
      }
      if(Math.min(hEdge,vEdge)<(2*m+1)*.7)return 0;
      rim+=hEdge+vEdge;
    }
    if(clear<2*m)return 0;
    for(let i=-m;i<=m;i++)for(let j=-m;j<=m;j++){
      const c=tone(x+i,y+j);
      if(c>=87&&c<=157)fill++;
      if(c>178)white++;
    }
    if(white>1||fill<(2*m+1)**2*.56)return 0;
    return rim*3+fill+clear*.2;
  };
  const found:{x:number;y:number;merit:number}[]=[];
  let budget=18000;
  for(const ring of rings){
    if(ring.length!==4||!ring.every(valid))continue;
    for(let i=0;i<4;i++){
      const edge=frame({a:ring[i],b:ring[(i+1)%4]});
      if(!(edge.length>80*scale&&Math.min(Math.abs(edge.u),Math.abs(edge.v))>.09))continue;
      const parallel=lines.filter(l=>l.length>=34*scale&&Math.abs(edge.u*l.v-edge.v*l.u)<.025);
      const outer=parallel.filter(l=>Math.max(Math.abs(edge.side(l.start)),Math.abs(edge.side(l.end)))<1.5*scale);
      for(const inset of parallel){
        const d=(edge.side(inset.start)+edge.side(inset.end))/2;
        if(Math.abs(d)<10*scale||Math.abs(d)>16*scale)continue;
        for(const wall of outer){
          const lo=Math.max(0,Math.min(edge.along(wall.start),edge.along(wall.end)),Math.min(edge.along(inset.start),edge.along(inset.end)));
          const hi=Math.min(edge.length,Math.max(edge.along(wall.start),edge.along(wall.end)),Math.max(edge.along(inset.start),edge.along(inset.end)));
          for(let t=lo+radius;t<=hi-radius;t++)for(const k of [-1,0,1]){
            if(--budget<0)return [];
            const x=Math.round(edge.start.x+edge.u*t-edge.v*(d/2+k));
            const y=Math.round(edge.start.y+edge.v*t+edge.u*(d/2+k));
            const merit=score(x,y);
            if(!merit)continue;
            const p={x,y};
            if([inset,wall].some(l=>Math.abs(l.side(p))>radius*(Math.abs(l.u)+Math.abs(l.v))+1.9*scale)||
              blocked.some(l=>Math.abs(l.side(p))<radius*1.5&&l.along(p)>-radius*1.5&&l.along(p)<l.length+radius*1.5))continue;
            const other=found.find(q=>Math.hypot(x-q.x,y-q.y)<radius*2);
            if(!other)found.push({x,y,merit});
            else if(other.merit<merit)Object.assign(other,{x,y,merit});
            if(found.length>32||posts.length+found.length>200)return [];
          }
        }
      }
    }
  }
  // A printed border can occupy two adjacent samples. Centre on all
  // supported pixel centres, independently of the direction of the scan.
  return found.map(({x,y})=>{
    const candidates:Point[]=[];
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      if(score(x+i,y+j))candidates.push({x:x+i+.5,y:y+j+.5});
    }
    const cx=candidates.reduce((s,p)=>s+p.x,0)/candidates.length;
    const cy=candidates.reduce((s,p)=>s+p.y,0)/candidates.length;
    return {a:{x:(cx-radius)*100/w,y:cy*100/h},b:{x:(cx+radius)*100/w,y:cy*100/h},square:true};
  });
}
