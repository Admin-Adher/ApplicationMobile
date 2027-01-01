import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';

// Two recessed glazing runs span the gap between the same projecting wings.
// The lateral windows bound the search, never the positions of the rails.
export function facingTracks(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,{structuralWalls:walls,sliders}=level;
  if(level.envelope?.kind!=='garden'||level.terracePools?.length!==1||sliders?.length!==4||
     !walls?.length||walls.length>512||w*h!==pixels.length||Math.max(w,h)>2400||
     !Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<200)return level;
  type Line=typeof sliders[number];
  const bounds=({a,b}:Line)=>({x:(a.x+b.x)*w/200,dx:Math.abs(a.x-b.x)*w/100,
    top:Math.min(a.y,b.y)*h/100,bottom:Math.max(a.y,b.y)*h/100});
  const ends=sliders.map(bounds).sort((a,b)=>a.top-b.top);
  const top=Math.max(ends[0].bottom,ends[1].bottom),bottom=Math.min(ends[2].top,ends[3].top);
  const length=bottom-top;
  const left=Math.max(...[0,2].map(i=>Math.min(ends[i].x,ends[i+1].x)));
  const right=Math.min(...[0,2].map(i=>Math.max(ends[i].x,ends[i+1].x)));
  if(!(length>100&&length<h/2&&right-left>length&&left>20&&right<w-20)||
     ends.some(e=>!(e.dx<1&&e.top>=0&&e.bottom<=h&&e.bottom-e.top>length*.3))||
     ends.some((e,i)=>Math.abs(i<2?e.bottom-top:e.top-bottom)>length*.06))return level;
  const candidates=walls.filter(wall=>{
    const b=bounds(wall);
    return b.dx<.5&&b.x>left&&b.x<right&&Math.abs(b.top-top)<length*.12&&Math.abs(b.bottom-bottom)<length*.12;
  }).sort((a,b)=>bounds(a).x-bounds(b).x);
  if(candidates.length!==2||bounds(candidates[1]).x-bounds(candidates[0]).x<length)return level;
  const tone=(x:number,y:number)=>{
    const c=pixels[y*w+x];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const glass:Line[]=[],retained=walls.filter(wall=>!candidates.includes(wall));
  for(const [i,wall] of candidates.entries()){
    const side=i===0?1:-1,b=bounds(wall);
    // Both rails must be continuous, even between the three moving leaves.
    const columns:number[]=[];
    for(let x=Math.floor(b.x)-12;x<=Math.floor(b.x)+12;x++){
      let misses=0;
      for(let y=Math.ceil(top+.06*length);y<bottom-.06*length;y++)if(tone(x,y)>100)misses++;
      if(misses<.02*length)columns.push(x);
    }
    const lo=columns[0],hi=columns[columns.length-1];
    if(!(hi-lo>=5&&hi-lo<=13&&lo<=b.x&&hi+1>=b.x))return level;
    const x=(lo+hi+1)/2;
    // Locate the jambs on the terrace side, then check the four mullions
    // and three isolated sliding arrows on the opposite side.
    const jamb=(end:number,dir:number)=>{
      for(let j=Math.round(.06*length);j>=0;j--){
        const y=Math.floor(end+dir*j);
        let hits=0;
        for(let d=3;d<=9;d++)if(tone((side>0?lo:hi)-side*d,y)<85)hits++;
        if(hits>=6)return y+.5;
      }
    };
    const start=jamb(top,1),stop=jamb(bottom,-1);
    if(start===undefined||stop===undefined||b.top>start||b.bottom<stop)return level;
    const step=(stop-start)/5;
    for(let j=1;j<=4;j++){
      const y=Math.floor(start+j*step);
      let joint=false;
      for(let k=y-2;k<=y+2;k++){
        let gaps=0;
        for(let u=lo;u<=hi;u++)if(tone(u,k)>140)gaps++;
        if(gaps<=1)joint=true;
      }
      if(!joint)return level;
      if(j===4)break;
      const mid=Math.floor(start+(j+.5)*step),rail=side>0?hi:lo;
      let light=false;
      for(let u=lo+1;u<hi;u++)if(tone(u,mid)>190)light=true;
      if(!light)return level;
      let arrow=false;
      for(let d=1;d<=4;d++){
        const u=rail+side*d,offset=Math.round(step*.32);
        let contrast=0;
        for(let v=-3;v<=3;v++)contrast+=Math.min(tone(u,mid+v-offset),tone(u,mid+v+offset))-tone(u,mid+v);
        if(contrast>7*65)arrow=true;
      }
      if(!arrow)return level;
    }
    // Keep the solid return beyond the jamb. Never cut through another
    // partition, protected opening or an independent parallel trace.
    if([...retained,...level.doors??[],...level.openings??[],...level.passages??[]].some(l=>{
      const q=bounds(l);
      return q.bottom>start+1&&q.top<stop-1&&Math.abs(q.x-x)<(q.dx+hi-lo+1)/2;
    }))return level;
    const point=(y:number)=>({x:x*100/w,y:y*100/h});
    glass.push({a:point(start),b:point(stop),panels:5,widthPct:(hi-lo+1)*100/w});
    const [a,z]=wall.a.y<wall.b.y?[wall.a,wall.b]:[wall.b,wall.a];
    // A transverse wall can already occupy the full stub at the jamb.
    const covered=(y:number,end:number)=>retained.some(l=>{
      const q=bounds(l);
      return q.bottom-q.top<.5&&Math.abs(q.x-b.x)<=q.dx/2&&
        Math.max(Math.abs(q.top-y),Math.abs(q.top-end))<=(hi-lo+2)/2;
    });
    if(b.top<start&&!covered(b.top,start))retained.push({...wall,a,b:{...a,y:start*100/h}});
    if(b.bottom>stop&&!covered(b.bottom,stop))retained.push({...wall,a:{...z,y:stop*100/h},b:z});
  }
  if(Math.abs(glass[0].a.y-glass[1].a.y)*h/100>2||Math.abs(glass[0].b.y-glass[1].b.y)*h/100>2)return level;
  return {...level,structuralWalls:retained,sliders:[...sliders,...glass]};
}
