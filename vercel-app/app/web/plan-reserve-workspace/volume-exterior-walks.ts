import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';

// A thin outline in front of a facade can be the outer edge of a paved
// walk. Require repeated signed spot levels on both surfaces, on distinct
// sides of a single slab. Never turn this annotation into a storey height.
export function exteriorWalks(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines'],gaps:WallTrace[]){
  const walls=level.structuralWalls??[],rings=level.footprints??[];
  if(!Array.isArray(lines)||lines.length>3500||gaps.length<3||gaps.length>12||
     walls.length<4||walls.length>200||!rings.length||rings.length>48)return;
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const point=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const tone=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return 255;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const supported=(p:Point)=>rings.reduce((hit,r)=>hit!==insideRoom(p,r),false);
  const marks=new Map<number,Point[]>();
  for(const row of lines){
    if(!Array.isArray(row))return;
    const [x,y,text]=row;
    if(typeof text!=='string'||!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>100||y<0||y>100)return;
    const match=/^([+−-])\s*(\d{1,4}[.,]\d{2,3})$/.exec(text.trim());
    if(!match)continue;
    const height=Math.round(Number(match[2].replace(',','.'))*1000)*(match[1]==='+'?1:-1);
    const group=marks.get(height)??[];
    if(group.some(p=>Math.hypot((p.x-x)*w,(p.y-y)*h)<300))continue;
    group.push({x,y});
    if(group.length>64||marks.size>24)return;
    marks.set(height,group);
  }
  const repeated=[...marks].filter(([,m])=>m.length>=2).sort(([a],[b])=>a-b);
  if(repeated.length!==2)return;
  const [[low,outer],[high,inner]]=repeated;
  if(high-low<15||high-low>180||inner.length<4||inner.length<outer.length||
     inner.some(p=>!supported(p))||outer.length>8)return;
  const host=rings.find(r=>gaps.every(g=>r.includes(g.a)));
  if(!host||inner.some(p=>!insideRoom(p,host)))return;
  const corners=(q:Point[])=>{
    const c=q.reduce((u,p)=>({x:u.x+p.x/4,y:u.y+p.y/4}),{x:0,y:0});
    return supported(c)&&q.every(p=>supported({x:p.x*.85+c.x*.15,y:p.y*.85+c.y*.15}));
  };
  // Only a narrow, uninterrupted single outline facing a substantial
  // parallel wall qualifies. Reject internal voids, tracks and double rims.
  function strip(edge:WallTrace,flank=false){
    const a=px(edge.a),b=px(edge.b),len=Math.hypot(b.x-a.x,b.y-a.y);
    if(len<extent*.025||len>extent*.28||Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))>1e-5)return;
    const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
    const along=(p:Point)=>(p.x-a.x)*u+(p.y-a.y)*v;
    const across=(p:Point)=>(p.y-a.y)*u-(p.x-a.x)*v;
    const at=(s:number,t:number)=>point(a.x+s*u-t*v,a.y+s*v+t*u);
    const ink=(s:number,t:number)=>tone(a.x+s*u-t*v,a.y+s*v+t*u);
    const parallels=walls.flatMap(l=>{
      const x=px(l.a),y=px(l.b),d=across(x);
      if(Math.abs(d-across(y))>.5||d<extent*.008||d>extent*.025)return [];
      const overlap=Math.min(len,Math.max(along(x),along(y)))-Math.max(0,Math.min(along(x),along(y)));
      return overlap>2?[{d,overlap}]:[];
    });
    const depth=parallels.sort((a,b)=>b.overlap-a.overlap)[0]?.d;
    if(!depth||parallels.filter(p=>Math.abs(p.d-depth)<2).reduce((s,p)=>s+p.overlap,0)<len*(flank?.8:.52))return;
    const quad=[edge.a,edge.b,at(len,depth),at(0,depth)];
    if(!corners(quad)||!insideRoom(at(len/2,depth*.5),host!)||
       inner.some(p=>insideRoom(p,quad)))return;
    const intersects=(q:Point[])=>{
      const pts=q.map(px),s=pts.map(along),t=pts.map(across);
      return Math.max(...s)>0&&Math.min(...s)<len&&Math.max(...t)>0&&Math.min(...t)<depth;
    };
    if(rings.some(r=>r!==host&&intersects(r))||level.stairs?.some(intersects)||level.decks?.some(intersects)||
       [level.rails,level.posts,level.sliders,level.thresholds,level.panelTracks].some(lines=>lines?.some(l=>intersects([l.a,l.b]))))return;
    if(flank&&[level.openings,level.doors,level.passages,level.halls,level.sideAccess,level.suiteAccess,
      level.slidingAccess,level.swingPairs,level.jambs].some(lines=>lines?.some(l=>intersects([l.a,l.b]))))return;
    let thin=0,solid=0,open=0,outside=0;
    for(let i=1;i<=59;i++){
      const s=len*i/60;
      let rim=0,face=0,paper=0;
      for(let j=-2.5;j<=3.5;j++)if(ink(s,j)<165)rim++;
      for(let j=-5;j<=5;j++)if(ink(s,depth+j)<180)face++;
      for(let j=1;j<=7;j++)if(ink(s,depth*(.12+j*.09))>208)paper++;
      if(!rim||!supported(at(s,depth*.35))||!supported(at(s,depth*.8)))return;
      if(!supported(at(s,-3)))outside++;
      if(rim>=2&&rim<=4&&ink(s,2.5)>190)thin++;
      if(face>=3)solid++;
      if(paper>=5)open++;
    }
    if(outside<48||thin<47||solid<32||open<39)return;
    for(let t=3.5;t<depth*.65;t++){
      let continuous=0;
      for(let i=1;i<=43;i++)if(ink(i*len/44,t)<175)continuous++;
      if(continuous>=34)return;
    }
    return {quad,depth,u,v};
  }
  const found=gaps.flatMap(e=>strip(e)??[]);
  if(found.length<3||!found.some(p=>found.some(q=>p.u*q.u+p.v*q.v<-.99)))return;
  const depth=found.map(f=>f.depth).sort((a,b)=>a-b)[Math.floor(found.length/2)];
  if(found.some(f=>Math.abs(f.depth-depth)>depth*.2))return;
  const anchor=found.find(f=>outer.some(p=>insideRoom(p,f.quad)));
  if(!anchor)return;
  // Independently confirm the same lower notation beside a perpendicular
  // facade, bounded by its own printed outside line.
  const second=outer.some(p=>{
    const m=px(p);
    if(found.some(f=>insideRoom(p,f.quad)))return false;
    return walls.some(l=>{
      const a=px(l.a),b=px(l.b),len=Math.hypot(b.x-a.x,b.y-a.y);
      if(len<depth*2)return false;
      const u=(b.x-a.x)/len,v=(b.y-a.y)/len;
      const s=(m.x-a.x)*u+(m.y-a.y)*v,d=(m.y-a.y)*u-(m.x-a.x)*v;
      if(Math.abs(u*anchor.u+v*anchor.v)>.01||s<depth||s>len-depth||
         Math.abs(d)<4||Math.abs(d)>depth*.87)return false;
      for(let j=Math.round(depth*.75);j<=depth*1.35;j++){
        if(j<Math.abs(d)+3)continue;
        let marks=0;
        for(let i=-16;i<=16;i++){
          const t=s+i*depth/16,n=Math.sign(d)*j;
          if(tone(a.x+t*u-n*v,a.y+t*v+n*u)<180)marks++;
        }
        if(marks>=31)return true;
      }
      return false;
    });
  });
  if(!second)return;
  const walkways=found.map(f=>f.quad),removed:WallTrace[]=[];
  // A return is removable only when it starts at a confirmed corner
  // and its whole length is backed by the same measured passage.
  const candidates=level.walkways?.map(q=>({a:q[0],b:q[1]}))??walls;
  for(const wall of candidates){
    if(found.some(f=>f.quad[0].x===wall.a.x&&f.quad[0].y===wall.a.y&&f.quad[1].x===wall.b.x&&f.quad[1].y===wall.b.y))continue;
    for(const edge of [wall,{a:wall.b,b:wall.a}]){
      const p=px(edge.a),q=px(edge.b);
      const touch=found.find(f=>[f.quad[0],f.quad[1]].some(t=>
        Math.hypot(px(t).x-p.x,px(t).y-p.y)<2&&Math.abs((q.x-p.x)*f.u+(q.y-p.y)*f.v)<.5));
      if(!touch)continue;
      const side=strip(edge,true);
      if(!side||side.depth<depth*.55||side.depth>depth*1.3)continue;
      walkways.push(side.quad);removed.push(wall);break;
    }
  }
  if(!removed.length||walkways.length>16)return;
  return {walkways,removed,walls:walls.filter(w=>!removed.includes(w))};
}
