import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {PlanFeature,Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Spot={room:PlanFeature;x:number;y:number};
type Band={lo:number;hi:number};
const {abs,max,min,round}=Math;
const protectedLabel=(r:PlanFeature)=>r.confirmed!==undefined||r.reference!==undefined||r.teach||
  r.axis||r.candidate||r.inferred||r.learned||!!r.originalPoint||!!r.originalPolygon;

function role(f:PlanFeature){
  if(protectedLabel(f)||f.kind!=='room'||!f.id||typeof f.label!=='string')return;
  const s=f.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
    .replace(/\b[A-Z]{0,2}\d{1,5}[A-Z]?\b/g,'').replace(/[^A-Z]+/g,' ').trim();
  if(/^(INODORO|W ?C|TOILETS?|TOILETTES?)$/.test(s))return 'wc';
  if(/^(DUCHA|DOUCHE|SHOWER)$/.test(s))return 'shower';
  if(/^(S S|BANO|SERVICIO SANITARIO|SALLE DE BAINS?|BATHROOM)$/.test(s))return 'bath';
}

// Select complete bands of heavy ink, never an isolated dimension line.
function bands(lo:number,hi:number,test:(n:number)=>boolean){
  const out:Band[]=[];
  for(let n=Math.ceil(lo);n<=hi;n++){
    if(!test(n))continue;
    const start=n;
    while(n+1<=hi&&test(n+1))n++;
    if(n>start)out.push({lo:start,hi:n});
  }
  return out;
}

function stack(sheet:SheetPixels,wc:Spot,bath:Spot,shower:Spot){
  const {pixels,width:w,height:h}=sheet;
  // Local v runs from the toilet to the shower. All searches use their
  // measured label pitch, regardless of which side has the plumbing.
  const dx=shower.x-wc.x,dy=shower.y-wc.y;
  const vx=abs(dx)>abs(dy)?Math.sign(dx):0,vy=vx?0:Math.sign(dy);
  const x=Math.floor(wc.x),y=Math.floor(wc.y),unit=(dx*vx+dy*vy)/2;
  const u=(p:Spot)=>(p.x-wc.x)*vy-(p.y-wc.y)*vx;
  const center=(bath.x-wc.x)*vx+(bath.y-wc.y)*vy;
  if(unit<45||unit>110||abs(u(bath))>.09*unit||abs(u(shower))>.09*unit||
     abs(center-unit)>.13*unit)return;
  const dark=(a:number,b:number)=>{
    const col=x+a*vy+b*vx,row=y-a*vx+b*vy;
    if(col<0||col>=w||row<0||row>=h)return false;
    const p=pixels[col+row*w];
    return (p&255)+(p>>>8&255)+(p>>>16&255)<345;
  };
  const strength=(v:number,l:number,r:number)=>{
    let n=0;
    for(let i=l;i<r;i++)if(dark(i,v))n++;
    return n/(r-l);
  };
  const span=round(unit*.24);
  const rows=(lo:number,hi:number)=>bands(lo*unit,hi*unit,v=>strength(v,-span,span)>.82);
  const heads=rows(-.12,.08),feet=rows(2.14,2.4);
  const upper=rows(.42,.74),lower=rows(1.38,1.77);
  if(!heads.length||!feet.length||!upper.length||!lower.length)return;
  const first=heads[heads.length-1],last=feet[0];
  const top=first.hi+1,bottom=last.lo;
  const side=(a:number,t:number,b:number)=>{
    let n=0;
    for(let j=t;j<b;j++)if(dark(a,j))n++;
    return n/(b-t);
  };
  const vertical=(i:number)=>side(i,top+3,upper[0].lo-5)>.90;
  const left=bands(-.8*unit,-.2*unit,vertical),right=bands(.2*unit,.8*unit,vertical);
  if(!left.length||!right.length)return;
  const l=left[left.length-1].hi+1,r=right[0].lo;
  if(r-l<.79*unit||r-l>1.12*unit)return;
  // Verify the four cross walls over the full span, not just at the
  // label. Include the two jambs flanking a lighter doorway stroke.
  if(![first,last,...upper,...lower].every(q=>
    strength(q.lo,l,r)>.78&&strength(q.hi,l,r)>.78))return;
  const partition=(lines:Band[])=>{
    let lo=lines[0].lo,hi=lines[lines.length-1].hi;
    for(let i=1;i<=.055*unit;i++){
      if(strength(lines[0].lo-i,l,r)>.32)lo=lines[0].lo-i;
      if(strength(lines[lines.length-1].hi+i,l,r)>.32)hi=lines[lines.length-1].hi+i;
    }
    return {lo,hi};
  };
  const a=partition(upper),b=partition(lower);
  if(a.hi-a.lo>.13*unit||b.hi-b.lo>.13*unit||a.lo-top<.41*unit||a.lo-top>.72*unit||
     b.lo-a.hi<.72*unit||b.lo-a.hi>1.15*unit||bottom-b.hi<.44*unit||bottom-b.hi>.76*unit)return;
  for(const border of [l-1,r]){
    const adjacent=(t:number,end:number)=>bands(border-.09*unit,border+.09*unit,i=>side(i,t,end)>.8).length>0;
    if(!adjacent(b.hi+3,bottom-4)||!adjacent(a.hi+2,a.hi+round(.19*unit))||
       !adjacent(b.lo-round(.18*unit),b.lo-2))return;
  }
  const point=(i:number,j:number):Point=>({
    x:(x+.5+vy*(i-.5)+vx*(j-.5))*100/w,
    y:(y+.5-vx*(i-.5)+vy*(j-.5))*100/h,
  });
  const result:PlanFeature[]=[];
  let short=false;
  for(const [spot,start,end] of [[wc,top,a.lo-1],[bath,a.hi+1,b.lo],[shower,b.hi+2,bottom-1]] as const){
    const src=spot.room;
    const polygon=[point(l,start),point(r,start),point(r,end),point(l,end)];
    const original=src.polygon;
    if(original?.length){
      // A caption on the door side can clip the middle compartment.
      // Do not replace a contour extending into a different space.
      const us=original.map(p=>(p.x*w/100-x)*vy-(p.y*h/100-y)*vx);
      const vs=original.map(p=>(p.x*w/100-x)*vx+(p.y*h/100-y)*vy);
      if(min(...us)<l-.1*unit||max(...us)>r+.1*unit||
         min(...vs)<start-.08*unit||max(...vs)>end+.08*unit)return;
      if(max(...us)-min(...us)<.77*(r-l)||max(...vs)-min(...vs)<.77*(end-start))short=true;
    }else short=true;
    const moved=insideRoom(src,polygon)?{}:point((l+r)/2,(start+end)/2);
    result.push({id:src.id,kind:'room',label:src.label,x:src.x,y:src.y,...moved,polygon});
  }
  return short?result:undefined;
}

// Pass the features remaining after review, including labels without a
// polygon. These copies are for display only. Do not write to room memory.
export function wetLabels(sheet:SheetPixels,level:VolumeLevel,features:PlanFeature[]):PlanFeature[]{
  const {width:w,height:h,pixels}=sheet;
  if(level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||min(w,h)<600||max(w,h)>2400||
    w*h!==pixels.length||!(abs(w*level.height/(h*level.width)-1)<.006)||
    features.length>4096||level.rooms.length>400)return [];
  const labels=features.filter(f=>f.kind==='room');
  if(labels.length>400)return [];
  const names=labels.map(room=>({room,x:room.x*w/100,y:room.y*h/100,role:role(room)}))
    .filter(p=>p.role&&p.x>0&&p.x<w&&p.y>0&&p.y<h);
  const wc=names.filter(p=>p.role==='wc'),baths=names.filter(p=>p.role==='bath'),
    showers=names.filter(p=>p.role==='shower');
  const sets:PlanFeature[][]=[];
  let budget=24;
  for(const t of wc)for(const d of showers){
    const length=Math.hypot(d.x-t.x,d.y-t.y);
    if(length<90||length>221||min(abs(d.x-t.x),abs(d.y-t.y))>.05*length)continue;
    const centers=baths.filter(c=>Math.hypot(2*c.x-d.x-t.x,2*c.y-d.y-t.y)<.15*length);
    if(centers.length!==1)continue;
    if(--budget<0)return [];
    const triplet=[t.room,centers[0].room,d.room];
    if(triplet.some(f=>labels.filter(r=>r.id===f.id).length!==1||
      (f.polygon&&(f.polygon.length>96||f.polygon.length<3))||
      level.rooms.some(r=>r.id===f.id&&(protectedLabel(r)||r.label!==f.label||
        r.x!==f.x||r.y!==f.y||r.polygon?.length!==f.polygon?.length||
        r.polygon?.some((q,i)=>q.x!==f.polygon![i].x||q.y!==f.polygon![i].y)))))continue;
    const zones=stack(sheet,t,centers[0],d);
    if(!zones)continue;
    const clear=zones.every(z=>{
      const q=z.polygon!;
      if(!q.every(p=>level.footprints!.reduce((odd,r)=>odd!==insideRoom(p,r),false)))return false;
      const l=min(...q.map(p=>p.x)),r=max(...q.map(p=>p.x)),t=min(...q.map(p=>p.y)),b=max(...q.map(p=>p.y));
      return ![...level.rooms,...labels].some(f=>{
        if(triplet.some(s=>s.id===f.id)||f.candidate&&!f.confirmed)return false;
        if(!f.polygon?.length)return insideRoom(f,q);
        const xs=f.polygon.map(p=>p.x),ys=f.polygon.map(p=>p.y);
        return max(...xs)>l&&min(...xs)<r&&max(...ys)>t&&min(...ys)<b;
      });
    });
    if(clear)sets.push(zones);
  }
  return sets.filter(group=>!sets.some(other=>other!==group&&group.some(f=>other.some(g=>g.id===f.id)))).flat();
}
