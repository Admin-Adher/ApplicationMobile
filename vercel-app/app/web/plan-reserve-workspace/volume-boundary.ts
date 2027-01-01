import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import { insideRoom, type VolumeLevel } from './volume-geometry';
import { recoverKitchenFloor } from './volume-kitchen';
import { traceOutdoor } from './volume-outdoor';

// The deck is a finishing surface. When the drawing shows continuous
// paving, integrate its three exposed edges into the slab rather than
// drawing two overlapping polygons with an even-odd seam.
export function restoreBoundary(sheet:SheetPixels,level:VolumeLevel,analysis:PlanAnalysis):VolumeLevel {
  const {width:w,height:h,pixels}=sheet;
  const {envelope:m,decks,terracePools,footprints,structuralWalls:walls}=level;
  if(m?.kind!=='garden'||level.cover||analysis.partial||level.stairs?.length||
    decks?.length!==1||decks[0].length!==4||terracePools?.length!==1||terracePools[0].length!==4||
    !walls?.length||walls.length>512||level.sliders?.length!==4||!footprints||footprints.length<2||footprints.length>64||
    footprints.flat().length>3000||level.rooms.length>512||analysis.lines.length>3500||
    w*h!==pixels.length||w*h>4000000||w<900||w>2400||h<600||h>2400)return level;
  const x=(p:Point)=>p.x*w/100,y=(p:Point)=>p.y*h/100;
  const p=(u:number,v:number)=>({x:u*100/w,y:v*100/h});
  const [a,b,c,d]=decks[0], [low,high,far]=terracePools[0];
  const front=x(a),start=y(a),end=y(d),scale=(y(low)-y(high))/m.pool;
  const close=(u:number,v:number,epsilon=.1)=>Math.abs(u-v)<=epsilon;
  if(!(scale>10&&scale<60&&m.width>m.pool&&m.terrace>m.depth&&m.length>m.terrace)||
    !close(x(low),x(high))||!close(x(far)-x(high),m.depth*scale,2)||
    !close(x(a),x(d))||!close(x(b),x(c))||!close(y(a),y(b))||!close(y(c),y(d))||
    !(front<x(low)&&x(far)<x(b)&&start<y(high)&&y(low)<end))return level;
  const match=footprints.filter(r=>r.length===4&&r.every((q,i)=>close(x(q),x(decks[0][i]))&&close(y(q),y(decks[0][i]))));
  if(match.length!==1)return level;
  // The dimension chain locates the wall axes, not their outer faces.
  // Search outward for the actual uninterrupted heavy strokes on paper.
  const mid=(start+end)/2,axis=front+m.terrace*scale,back=front+m.length*scale;
  const half=m.width*scale/2,margin=Math.ceil(scale*.26);
  if(!(axis>x(b)&&axis-x(b)<scale&&front>2&&back+margin<w&&mid-half>margin&&mid+half+margin<h))return level;
  const ink=(u:number,v:number)=>(pixels[Math.floor(v)*w+Math.floor(u)]&255)<150;
  function run(from:number,to:number,at:(n:number)=>boolean){
    let gap=0,n=0;
    for(let i=Math.ceil(from);i<to;i++){
      if(at(i)){gap=0;n++;}
      else if(++gap>Math.max(2,scale*.1))return false;
    }
    return n>=(to-from)*.94;
  }
  function edge(center:number,dir:number,at:(n:number)=>boolean){
    for(let i=margin;i>=0;i--){
      const v=Math.floor(center)+dir*i+.5;
      if(at(v)&&at(v-dir))return v;
    }
    return NaN;
  }
  const along=(v:number)=>run(axis,back,u=>ink(u,v));
  const top=edge(mid-half,-1,along),bottom=edge(mid+half,1,along);
  if(!(top<start&&bottom>end&&start-top<scale&&bottom-end<scale))return level;
  const right=edge(back,1,u=>run(top,bottom,v=>ink(u,v)));
  const left=edge(axis,-1,u=>ink(u,top)&&ink(u,bottom)&&ink(u,top+1)&&ink(u,bottom-1));
  if(!(left>x(b)&&left<right&&right>back-1)||
    !run(start,end,v=>ink(front,v)||ink(front-1,v))||
    ![start,end].every(v=>run(front,left,u=>ink(u,v)||ink(u,v-1))))return level;

  const others=footprints.filter(q=>q!==match[0]);
  const main=others.filter(r=>insideRoom(p(axis+scale,mid),r)&&insideRoom(p(back-scale,mid),r));
  if(main.length!==1)return level;
  const outer=main[0];
  // Retain the recessed entry. It must return to the outside edge on
  // both sides and agree with a parallel threshold in the drawing.
  const sill=outer.flatMap((u,i)=>{
    const v=outer[(i+1)%outer.length];
    if(!close(y(u),y(v))||x(u)-x(v)<scale*2||x(v)<right-scale*(m.annex+.3)||
       bottom-y(u)<scale*.6||bottom-y(u)>scale*1.6||right-x(u)>scale*.6||x(u)>=right)return [];
    return walls.some(l=>close(y(l.a),y(l.b))&&close(y(l.a),y(u),scale*.2)&&
      Math.min(x(l.a),x(l.b))<=x(v)&&Math.max(x(l.a),x(l.b))>=x(u))?[{u,v}]:[];
  });
  if(sill.length!==1)return level;
  const {u,v}=sill[0];
  const deck=[p(left,end),d,a,p(left,start)];
  const outline=[p(left,top),p(right,top),p(right,bottom),p(x(u),bottom),u,v,p(x(v),bottom),p(left,bottom),...deck];
  // Reject unexpected notches, disconnected components and changes of
  // scope. Keep every internal void unless separately evidenced below.
  const jamb=Math.min(...level.sliders.map(l=>x(l.a)));
  for(const q of outer){
    if(x(q)<left-scale||x(q)>right+scale*2.2||y(q)<top-scale*2.2||y(q)>bottom+scale)return level;
    if(x(q)>left+scale*.25&&x(q)<right-scale*.35&&y(q)>top+scale*.15&&y(q)<bottom-scale*.35&&
       !(x(q)<=jamb+1&&y(q)<=start+scale*.4)&&
       !(x(q)>=x(v)-1&&y(q)>=y(v)-1))return level;
  }
  const holes:Point[][]=[];
  for(const ring of others){
    if(ring===outer)continue;
    if(!ring.length||!ring.every(t=>insideRoom(t,outer)))return level;
    if(ring.every(t=>y(t)<=top+1)||ring.every(t=>y(t)>=bottom))continue;
    if(!ring.every(t=>insideRoom(t,outline)))return level;
    holes.push(ring);
  }
  const floor=[outline,...holes];
  const rooms=level.rooms.filter(r=>!r.axis&&!r.reference&&r.kind==='room');
  const anchors=analysis.features.filter(f=>f.kind==='room'&&!f.axis&&!f.reference&&!f.candidate&&
    !f.polygon?.length&&rooms.some(r=>r.id===f.id&&r.x===f.x&&r.y===f.y&&!r.confirmed));
  // A verified same-sheet polygon does not invalidate its printed text.
  // Still require the kitchen island with both sink and hob, both labels,
  // and a hole free of stairs, void marks and nested contours.
  const recovered=recoverKitchenFloor(sheet,floor,[...anchors,...analysis.lines.map(([x,y,label])=>({x,y,label}))
    .filter(f=>/\b(terrace|terrasse|terraza|patio|pool|piscina|piscine|void|vide|vac[ií]o|escalier|escalera|stairs?)\b/i.test(f.label))]);
  const restored=floor.filter(r=>!recovered.includes(r));
  if(restored.some(r=>level.rooms.some(t=>t.confirmed&&insideRoom(t,r))))return level;
  const kitchens=restored.length&&!level.kitchens?.length?
    traceOutdoor(sheet,analysis.interiors,level.sliders,recovered).kitchens?.filter(k=>
      k.hob&&k.sink&&restored.some(r=>k.top.every(q=>insideRoom(q,r)))):undefined;

  // A short boxed room number can be flood-filled as a rectangular hole.
  // Only ignore matching repeated boxes centred on their own room code.
  const labels=holes.filter(r=>{
    const xs=r.map(x),ys=r.map(y),dx=Math.max(...xs)-Math.min(...xs),dy=Math.max(...ys)-Math.min(...ys);
    if(r.length>8||dy<scale*.16||dy>scale*.38||dx<dy*3.4||dx>dy*5.2)return false;
    return analysis.lines.some(([x,y,n])=>/^\d+$/.test(n)&&insideRoom({x,y},r)&&
      rooms.some(t=>t.label.endsWith(' '+n)&&t.polygon&&insideRoom({x,y},t.polygon)&&!t.confirmed));
  });
  const clean=recovered.filter(r=>!labels.some(q=>q===r&&labels.some(z=>z!==r&&
    close(Math.max(...z.map(x))-Math.min(...z.map(x)),Math.max(...r.map(x))-Math.min(...r.map(x)),2))));
  // A thin alignment line can otherwise obstruct the entire garden.
  const kept=walls.filter(l=>{
    if(!close(x(l.a),x(l.b))||!close(y(l.a),top,margin)||!close(y(l.b),bottom,margin))return true;
    const at=x(l.a);
    if(!analysis.lines.some(([u,v,label])=>/^ALINEAR$/i.test(label)&&
      Math.abs(u*w/100-at)<scale&&Math.abs(v*h/100-mid)<scale))return true;
    if(!rooms.some(r=>/\bjard[ií]n\b/i.test(r.label)&&x(r)>at&&x(r)<at+m.annex*scale))return true;
    let thin=0;
    for(let i=1;i<40;i++){
      const row=start+(end-start)*i/40;
      if(ink(at,row)&&!ink(at-2,row)&&!ink(at+2,row))thin++;
    }
    return thin<32;
  });
  // Extend the front return only along the two verified faces of the wall.
  const structuralWalls=kept.map(l=>{
    if(!close(y(l.a),y(l.b))||!close(y(l.a),top,margin)||x(l.b)<right-margin||
      x(l.a)<=left||x(l.a)>jamb+1||jamb-left>2*scale)return l;
    if(![top,top+margin*.72].every(row=>run(left,x(l.a),n=>ink(n,row))))return l;
    return {...l,a:p(left,y(l.a))};
  });
  return {...level,structuralWalls,footprints:clean,decks:[deck],...(kitchens?.length?{kitchens}:{})};
}

// A written clear width can run through the same horizontal stroke as
// the lintel. Retain the gap only between two independently drawn jambs.
export function clearAisle(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel {
  const {width:w,height:h,pixels}=sheet,{envelope:m,structuralWalls:walls}=level;
  const panes=level.sliders?.filter(l=>l.panels===5);
  const pool=level.terracePools?.[0];
  if(m?.kind!=='garden'||panes?.length!==2||!walls||pool?.length!==4||
    w*h!==pixels.length||w*h>4000000||lines.length>3500)return level;
  const x=(t:Point)=>t.x*w/100,y=(t:Point)=>t.y*h/100;
  const scale=(y(pool[0])-y(pool[1]))/m.pool;
  const edge=y(panes[0].b);
  if(!(scale>10&&scale<60)||Math.abs(y(panes[1].b)-edge)>2)return level;
  const marks=lines.filter(([u,v,label])=>label==='MANTENER'&&u*w/100>x(panes[0].b)+scale&&
    u*w/100<x(panes[1].b)-scale&&Math.abs(v*h/100-edge)<scale*.6);
  if(marks.length!==1)return level;
  const [u,v]=marks[0],center=u*w/100;
  const dim=lines.filter(([s,t,n])=>/^\d[.,]\d{2}$/.test(n)&&
    Math.abs(s-u)*w/100<scale*.1&&(v-t)*h/100>scale*.15&&(v-t)*h/100<scale*.45);
  if(dim.length!==1)return level;
  const span=Number(dim[0][2].replace(',','.'))*scale;
  if(!(span>=scale*.72&&span<scale*1.6&&center>span&&center<w-span&&edge>scale&&edge<h-scale))return level;
  const start=center-span/2,end=center+span/2;
  const hits=walls.filter(l=>x(l.a)<start-scale*.25&&x(l.b)>end+scale*.25&&
    Math.abs(y(l.a)-y(l.b))<.1&&Math.abs(y(l.a)-edge)<.22*scale);
  if(hits.length!==1)return level;
  const wall=hits[0],row=y(wall.a);
  const dark=(u:number,v:number)=>(pixels[Math.floor(v)*w+Math.floor(u)]&255)<150;
  const jamb=(n:number)=>Array.from({length:9},(_,i)=>dark(n,row+(i-4)*scale*.025)).filter(Boolean).length>=8;
  if(![start,end].every(n=>[-1,0,1].some(d=>jamb(n+d))))return level;
  for(let i=4;i<=16;i++){
    let filled=0;
    for(let j=-2;j<=2;j++)if(dark(start+span*i/20,row+j*.05*scale))filled++;
    if(filled>=4)return level;
  }
  const crossing=(l:{a:Point;b:Point})=>l!==wall&&Math.max(x(l.a),x(l.b))>start&&
    Math.min(x(l.a),x(l.b))<end&&Math.min(y(l.a),y(l.b))<row+scale*.2&&Math.max(y(l.a),y(l.b))>row-scale*.2;
  if([walls,level.doors,level.passages,level.sliders,level.openings,level.rails].some(g=>g?.some(crossing)))return level;
  return {...level,structuralWalls:walls.flatMap(l=>l!==wall?[l]:[
    {...l,b:{x:start*100/w,y:l.a.y}},{...l,a:{x:end*100/w,y:l.b.y}}])};
}
