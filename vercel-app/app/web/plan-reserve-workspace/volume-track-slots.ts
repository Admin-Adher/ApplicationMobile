import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import { insideRoom } from './volume-geometry';

// A coloured overhead support and the thinner tracks beside it can each
// cut a rectangular slit in the extracted slab. Require both patterns,
// a measured room jamb and a floor all around the actual slit.
export function trackSlots(sheet:SheetPixels,level:VolumeLevel,sites:Point[]){
  const rings=level.footprints??[],walls=level.structuralWalls??[];
  const result=new Map<Point[],Point[]>();
  if(!sites.length||sites.length>12||!level.rooms.length||level.rooms.length>24||
     rings.length<2||rings.length>32||!walls.length||walls.length>160)return result;
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const supported=(p:Point)=>rings.reduce((hit,r)=>hit!==insideRoom(p,r),false);
  for(const ring of rings){
    if(ring.length!==4)continue;
    const marks=sites.filter(site=>ring.some((p,i)=>{
      const q=ring[(i+1)%4];
      return Math.hypot((p.x+q.x)/2-site.x,(p.y+q.y)/2-site.y)<1e-7;
    }));
    if(!marks.length)continue;
    const xs=ring.map(p=>px(p).x),ys=ring.map(p=>px(p).y);
    if(new Set(xs).size!==2||new Set(ys).size!==2)continue;
    const dx=Math.max(...xs)-Math.min(...xs),dy=Math.max(...ys)-Math.min(...ys);
    const vertical=dy>dx,span=Math.max(dx,dy),depth=Math.min(dx,dy);
    if(depth<5||depth>extent*.022||span<Math.max(58,depth*5)||span>extent*.2)continue;
    const along=(p:Point)=>vertical?px(p).y:px(p).x,across=(p:Point)=>vertical?px(p).x:px(p).y;
    const lo=Math.min(...ring.map(along)),hi=lo+span;
    const left=Math.min(...ring.map(across)),right=left+depth;
    const point=(s:number,t:number)=>({x:(vertical?t:s)*100/w,y:(vertical?s:t)*100/h});
    const overlaps=(r:Point[])=>Math.max(...r.map(along))>lo&&Math.min(...r.map(along))<hi&&
      Math.max(...r.map(across))>left&&Math.min(...r.map(across))<right;
    if(supported(point((lo+hi)/2,(left+right)/2))||
       !rings.some(r=>r!==ring&&ring.every(p=>insideRoom(p,r)))||
       rings.some(r=>r!==ring&&overlaps(r)&&!ring.every(p=>insideRoom(p,r)))||
       ![.05,.5,.95].every(t=>supported(point(lo+span*t,left-1))&&supported(point(lo+span*t,right+1))&&
         supported(point(lo-1,left+depth*t))&&supported(point(hi+1,left+depth*t))))continue;
    const lines=[walls,level.rails,level.posts,level.sliders,level.doors,level.passages,level.openings,
      level.sideAccess,level.suiteAccess,level.slidingAccess,level.thresholds,level.panelTracks,level.swingPairs,level.halls];
    if(lines.some(l=>l?.some(e=>overlaps([e.a,e.b])))||level.stairs?.some(overlaps)||level.decks?.some(overlaps))continue;
    function marked(offset:number,sign:number){
      const start=Math.min((left-offset)*sign,(right-offset)*sign);
      if(start<4||start>extent*.02)return false;
      const rows:{dark:number;tinted:number}[]=[];
      for(let d=.5;d<extent*.042;d++){
        let dark=0,tinted=0;
        for(let i=1;i<=31;i++){
          const s=lo+span*i/32,t=offset+sign*d;
          const x=Math.floor(vertical?t:s),y=Math.floor(vertical?s:t);
          if(x<0||y<0||x>=w||y>=h)return false;
          const c=pixels[y*w+x],r=c&255,g=c>>>8&255,b=c>>>16&255;
          if(r+g+b<465)dark++;
          else if(Math.max(r,g,b)>195&&Math.max(r,g,b)-Math.min(r,g,b)>30)tinted++;
        }
        rows.push({dark,tinted});
      }
      // A solid, bounded coloured band. Beyond it require the same tint,
      // and on the room side several distinct tracks, not a single rail.
      for(let i=8;i<rows.length-16;i++){
        if(rows[i].dark<30||rows[i-1].dark<30)continue;
        let tracks=0;
        for(let k=0;k<i-1;k++)if(rows[k].dark>=10&&(!k||rows[k-1].dark<10))tracks++;
        if(tracks<3||!rows.slice(0,4).some(r=>r.dark>=30))continue;
        for(let j=i+16;j<rows.length-4;j++){
          if(rows[j].dark<30||rows[j+1].dark<28||rows[j+3].tinted<24)continue;
          if(rows.slice(i+1,j).filter(r=>r.tinted>=25).length<(j-i-1)*.86)continue;
          const band=Math.abs(start-i-1)<=2&&Math.abs(start+depth-j)<=2;
          const track=start+depth<=i&&[start,start+depth].every(t=>
            rows.some((r,k)=>Math.abs(t-k)<1.6&&r.dark>=30));
          if(band||track)return true;
        }
      }
      return false;
    }
    const match=level.rooms.some(r=>r.kind==='room'&&!r.axis&&!r.reference&&!r.inferred&&!r.candidate&&!r.learned&&!r.confirmed&&
      r.polygon?.some((p,i,poly)=>{
        const q=poly[(i+1)%poly.length];
        const a=Math.min(along(p),along(q)),b=Math.max(along(p),along(q));
        if(Math.abs(across(p)-across(q))>.1||a>lo+1||b<hi-1||Math.min(lo-a,b-hi)>5)return false;
        const sign=across(p)<left?1:-1;
        return insideRoom(point((lo+hi)/2,across(p)-sign*3),poly)&&marked(across(p),sign);
      }));
    if(match)result.set(ring,marks);
  }
  return result;
}
