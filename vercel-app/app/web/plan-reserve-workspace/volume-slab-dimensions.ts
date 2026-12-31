import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// A thin offset dimension chain can be mistaken for the slab edge. Only
// clip a single closed step when two dark parallel tracks continue along
// the original facade, the return wall agrees, and grey crosses the line.
export function slabDimensions(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,{footprints:rings,structuralWalls:walls}=level;
  if(!level.roofPatches?.length||level.purpose||level.cover||!rings?.length||!walls?.length||
    walls.length>480||rings.length>96||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||
    Math.min(w,h)<320||Math.max(w,h)>2400||w*h>4e6||pixels.length!==w*h)return level;
  const isPoint=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const obstacles=[...level.decks??[],...level.stairs??[],...level.walkways??[],...level.beds??[],...level.tables??[],
    ...level.loungers??[],...level.baths??[],...level.roofPatches,...level.kitchens?.map(q=>q.top)??[],
    ...level.chairs??[],...level.sofas??[],...level.basins??[],...level.toilets??[],...level.equipment??[],
    ...level.rooms.flatMap(q=>q.polygon?[q.polygon]:[])];
  const lines=[...walls,...level.sliders??[],...level.doors??[],...level.openings??[],...level.rails??[],
    ...level.thresholds??[],...level.posts??[],...level.passages??[],...level.halls??[]];
  const all=[...rings,...obstacles];
  if(all.length>750||lines.length>1200||all.reduce((n,r)=>n+r.length,0)>9500||
    all.some(r=>r.length<3||r.length>512||!r.every(isPoint))||lines.some(q=>!isPoint(q.a)||!isPoint(q.b)))return level;
  const paths=rings.map(q=>q.map(px));
  for(const line of walls)for(const [a,b] of [[px(line.a),px(line.b)],[px(line.b),px(line.a)]]){
    const len=Math.hypot(b.x-a.x,b.y-a.y);
    if(len<70||len>Math.max(w,h)*.15)continue;
    const c=(b.x-a.x)/len,s=(b.y-a.y)/len;
    for(const dir of [1,-1]){
      const local=(p:Point)=>({x:(p.x-a.x)*c+(p.y-a.y)*s,y:dir*((p.x-a.x)*s-(p.y-a.y)*c)});
      const point=(x:number,y:number)=>({x:(a.x+x*c+y*s*dir)*100/w,y:(a.y+x*s-y*c*dir)*100/h});
      const ink=(x:number,y:number)=>{
        const u=Math.floor(a.x+x*c+y*s*dir),v=Math.floor(a.y+x*s-y*c*dir);
        if(u<0||u>=w||v<0||v>=h)return 255;
        const p=pixels[v*w+u];
        return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      };
      for(let k=0;k<paths.length;k++){
        if(paths[k].length<10)continue;
        if(!paths[k].some(p=>{const x=p.x-a.x,y=p.y-a.y,d=dir*(x*s-y*c);return d>=1&&d<=6&&x*c+y*s>len*.18&&x*c+y*s<len*.67;}))continue;
        const path=paths[k].map(local);
        for(let i=0;i<path.length;i++){
          const start=path[i];
          if(start.y<1||start.y>6||start.x<len*.18||start.x>len*.67)continue;
          for(const jump of [1,-1]){
            const at=(j:number)=>(i+j*jump+path.length)%path.length;
            if(path[at(1)].y<=6||path[at(-1)].y>6)continue;
            let peak=0,n=1;
            for(;n<path.length;n++){
              const p=path[at(n)];
              if(p.y<=6)break;
              if(p.x<start.x-3||p.x>2*len||p.y>55)break;
              peak=Math.max(peak,p.y);
            }
            if(n<6||n>=path.length||peak<18)continue;
            const end=path[at(n)],span=end.x-start.x;
            if(end.y>6||end.y< -12||end.x<len*1.1||end.x>len*2||span<peak*3||span>peak*8)continue;
            const outline=Array.from({length:n-1},(_,j)=>path[at(j+1)]);
            if(outline.some(p=>p.x>end.x+3)||outline.filter(p=>p.y>peak-4).length<n*.33)continue;
            if(!walls.some(q=>{
              const p=local(px(q.a)),z=local(px(q.b));
              return Math.max(Math.abs(p.x-end.x),Math.abs(z.x-end.x))<5&&
                Math.max(p.y,z.y)<3&&Math.max(p.y,z.y)>-14&&Math.min(p.y,z.y)<-span*.5;
            }))continue;
            let tracks=0,grey=0,check=0;
            for(let x=start.x+5;x<end.x-5;x++){
              check++;
              if(Math.min(ink(x,-2),ink(x,-1),ink(x,0),ink(x,1))<120&&
                 Math.min(ink(x,2),ink(x,3),ink(x,4),ink(x,5))<125)tracks++;
              const pale=(i:number)=>i>=215&&i<=241;
              if(pale(ink(x,peak*.36))&&pale(ink(x,peak+5)))grey++;
            }
            if(tracks<check*.87||grey<check*.44)continue;
            const outside=(q:Point[])=>{
              const localPoints=q.map(p=>local(px(p)));
              return localPoints.some((p,j)=>{
                const z=localPoints[(j+1)%q.length];
                return Math.max(p.x,z.x)>=start.x&&Math.min(p.x,z.x)<=end.x&&Math.max(p.y,z.y)>6&&Math.min(p.y,z.y)<=peak+2;
              });
            };
            if(lines.some(l=>outside([l.a,l.b]))||obstacles.some(outside)||rings.some((q,j)=>j!==k&&outside(q)))continue;
            const corner=point(end.x,start.y);
            if(!isPoint(corner))continue;
            const take=jump===1?i:at(n);
            const first=(take+n)%path.length;
            const kept=Array.from({length:path.length-n+1},(_,j)=>rings[k][(first+j)%path.length]);
            const trimmed=[...kept,corner];
            return {...level,footprints:rings.map((q,j)=>j===k?trimmed:q)};
          }
        }
      }
    }
  }
  return level;
}
