import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';
import {roomFinish} from './volume-room-finish';
import {dashedBedroomSets} from './volume-bed-sets';

const {min,max,round,abs,floor}=Math;
type Box={l:number;r:number;t:number;b:number};
const bounds=(q:Point[]):Box=>({l:min(...q.map(p=>p.x)),r:max(...q.map(p=>p.x)),
  t:min(...q.map(p=>p.y)),b:max(...q.map(p=>p.y))});
const overlaps=(q:Box,p:Box)=>p.r>q.l&&p.l<q.r&&p.t<q.b&&p.b>q.t;

// A finish tag sometimes leaves a small white island inside its diamond.
// Require the four diagonal strokes, central glyphs and adjacent round tag.
function finishTag(hole:Point[],ink:(x:number,y:number)=>boolean){
  if(hole.length<6||hole.length>32)return false;
  const {l,r,t,b}=bounds(hole),x=floor((l+r)/2-.5),y=floor((t+b)/2-.5);
  if(r-l<9||r-l>17||b-t<16||b-t>26)return false;
  const radius=round((b-t)*.68);
  if(!hole.every(p=>abs(p.x-x)+abs(p.y-y)<=radius+3))return false;
  const near=(i:number,j:number)=>ink(i,j)||ink(i-1,j)||ink(i+1,j)||ink(i,j-1)||ink(i,j+1);
  for(const a of [-1,1])for(const d of [-1,1]){
    let n=0;
    for(let i=1;i<radius;i++)if(near(x+i*a,y+(radius-i)*d))n++;
    if(n<.78*radius)return false;
  }
  let text=0;
  for(let i=x-6;i<=x+6;i++)for(let j=y-3;j<=y+3;j++)if(ink(i,j))text++;
  if(text<5||text>48)return false;
  for(const side of [-1,1]){
    let n=0;
    for(let i=0;i<32;i++){
      const angle=Math.PI*i/16;
      if(near(round(x+side*radius*1.7+radius*.7*Math.cos(angle)),round(y+radius*.7*Math.sin(angle))))n++;
    }
    if(n>=25)return true;
  }
  return false;
}

// Only commit the provisional wall and render surface if the entire set
// is independently recovered, including the counter within the notch.
// The input rings, room boundaries and measurement layer are never edited.
export function bedroomSupport(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  const {footprints:slabs,structuralWalls:walls}=level;
  if(level.purpose==='ceiling'||!slabs?.length||slabs.length>80||!walls?.length||walls.length>900||
     level.rooms.length>400||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||
     min(w,h)<800||max(w,h)>2050||w*h!==pixels.length||slabs[0].length>1600)return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const norm=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const edge=slabs[0].map(px),rings=slabs.slice(1).map(q=>q.map(px));
  const ink=(x:number,y:number)=>{
    if(x<0||y<0||x>=w||y>=h)return false;
    const c=pixels[y*w+x];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<450;
  };
  const rooms=level.rooms.filter(r=>r.kind==='room'&&r.polygon?.length&&!r.axis&&!r.candidate&&!r.reference&&
    !r.inferred&&!r.learned&&r.polygon.length<=128);
  const links=[level.openings,level.slidingAccess,level.sliders,level.doors,level.passages,level.posts,
    level.rails,level.stairs?.map(q=>({a:q[0],b:q[2]})),level.thresholds,level.jambs,
    level.halls,level.sideAccess,level.suiteAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  let budget=4;
  for(let i=1;i<edge.length-4;i++){
    const p=edge[i],x=round(p.x),y=round(p.y);
    if(abs(edge[i-1].x-x)>.01||y-edge[i-1].y<42||x<250||x>w-10||y<35||y>h-250)continue;
    let j=i+1;
    while(j<edge.length-1&&edge[j].x<x-.5&&j-i<=16)j++;
    if(j-i<3||j-i>16||j>=edge.length-1||abs(edge[j].x-x)>.01||abs(edge[j+1].x-x)>.01)continue;
    const z=round(edge[j].y),height=z-y;
    if(height<76||height>140||edge[j+1].y-z<38)continue;
    const notch=bounds(edge.slice(i,j+1));
    let corner=j-1;
    while(corner>i+1&&edge[corner].x>notch.l+1&&edge[corner].x<x&&Math.abs(edge[corner].y-z)<=1.2)corner--;
    if(x-notch.l<19||x-notch.l>35||notch.t<y-3||notch.b>z+.5||
       edge[corner].x>notch.l+1||edge[corner-1].x>notch.l+1||
       edge[corner].y-edge[corner-1].y<.85*height)continue;
    const owners=rooms.filter(r=>roomFinish(r.label)==='bedroom'&&insideRoom(r,r.polygon!)&&
      x-px(r).x>50&&x-px(r).x<145&&px(r).y>y&&px(r).y<z);
    if(owners.length!==1)continue;
    const room=owners[0],rect=bounds(room.polygon!.map(px));
    if(rect.r<notch.l-4||rect.r>x||rect.t<y-26||rect.t>y+8||rect.b<z)continue;
    const joins=walls.filter(q=>!q.widthPct&&q.a.x===q.b.x&&abs(px(q.b).y-y)<1&&
      x-px(q.b).x>3&&x-px(q.b).x<7&&px(q.a).y<y-50);
    if(joins.length!==1)continue;
    const join=joins[0],axis=round(px(join.b).x+.5);
    // Two unbroken black wall strokes to the next printed return.
    let stop=z;
    while(stop<y+225&&ink(axis,stop)&&ink(x-1,stop))stop++;
    if(stop-z<44||stop>=y+225||stop-edge[j+1].y>12)continue;
    let end=stop-1;
    const stroke=(k:number)=>Array.from({length:14},(_,n)=>ink(axis-n,k)).every(Boolean);
    while(end>stop-6&&!(stroke(end)&&stroke(end-1)))end--;
    if(end<=stop-6||end<=z+42)continue;
    let intact=true;
    for(let k=y;k<=z;k++)if(!ink(axis,k)||!ink(x-1,k)){intact=false;break;}
    if(!intact)continue;
    const band={l:notch.l-1,r:x+1,t:y-1,b:end};
    const crosses=({a,b}:{a:Point;b:Point})=>!a||!b||overlaps(band,bounds([px(a),px(b)]));
    if(links.some(crosses)||walls.some(q=>q!==join&&crosses(q))||
       rooms.some(q=>q!==room&&overlaps(band,bounds(q.polygon!.map(px))))||
       edge.some((a,k)=> (k<i-1||k>j)&&overlaps(notch,bounds([a,edge[(k+1)%edge.length]])))||
       rings.some(q=>q.length&&overlaps(notch,bounds(q))))continue;
    const holes=rings.filter(q=>q.length&&overlaps(rect,bounds(q)));
    if(holes.length>1||holes.some(q=>!finishTag(q,ink)))continue;
    if(--budget<0)return level;
    const outer=slabs[0].filter((_,k)=>k<=i||k>=j);
    // Connect the inside face to its existing host, even if a one-pixel
    // change in stroke weight displaced the supporting axis.
    const host={a:norm(axis+.5,y-.5),b:norm(axis+.5,end+.5)};
    const test={...level,footprints:[outer,...slabs.slice(1).filter((_,k)=>!holes.includes(rings[k]))],
      structuralWalls:[...walls,host]};
    const set=dashedBedroomSets(sheet,test);
    const local=set.beds.filter(q=>{const box=bounds(q.map(px));return box.r>=axis-7&&box.r<axis+.5&&
      box.t>=y&&box.b<=end&&box.l<notch.l&&box.t<z;});
    if(local.length!==1||!set.shelves.some(q=>{
      const s=bounds(q.map(px));
      return s.l>notch.l-2&&s.r>axis-7&&s.r<axis+.5&&s.t<y+10&&s.b>y+.5*height;
    }))continue;
    if(holes.some(q=>!overlaps(bounds(local[0].map(px)),bounds(q))))continue;
    // A thick jamb can interrupt the opposite side behind the console.
    // Require two collinear runs and a continuous printed inner face.
    const opposite=set.consoles?.filter(q=>{
      const c=bounds(q.map(px));
      return c.r<notch.l&&abs(c.l-rect.l)<5&&abs(c.t-y)<6&&abs(c.b-end)<6;
    });
    if(opposite?.length===1){
      const c=bounds(opposite[0].map(px)),u=floor(c.l)-2;
      const ends=walls.filter(q=>q.a.x===q.b.x&&abs(px(q.b).y-y)<2&&abs(px(q.b).x-u)<3);
      const starts=walls.filter(q=>q.a.x===q.b.x&&abs(px(q.a).x-u)<3&&px(q.a).y>y+8&&
        px(q.a).y<y+.5*height&&px(q.b).y>end);
      if(ends.length===1&&starts.length===1){
        const a=ends[0].b,b=starts[0].a,gap=bounds([px(a),px(b)]);
        let clear=!links.some(l=>overlaps(gap,bounds([px(l.a),px(l.b)])))&&
          !walls.some(l=>l!==ends[0]&&l!==starts[0]&&overlaps(gap,bounds([px(l.a),px(l.b)])));
        for(let v=round(gap.t);v<gap.b;v++)if(!ink(u,v))clear=false;
        if(clear)test.structuralWalls.push({a:norm(u+.5,gap.t),b:norm(u+.5,gap.b)});
      }
    }
    return test;
  }
  return level;
}
