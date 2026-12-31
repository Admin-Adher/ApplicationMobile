import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import { insideRoom } from './volume-geometry';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { contours } from './volume-seat-dining';

export type Kitchen={top:Point[];single?:true;hob?:Point[];hobStyle?:'outlined';sink:Point[];seats:Point[][]};
type Shapes=ReturnType<typeof contours>;
type Bounds=Parameters<typeof contours>[0];

// Solid grates are a useful seed, never enough to infer a kitchen. Erode
// the dark regions to detach hairlines. Measure their principal axes on
// the original raster, without rotating or resampling the page.
function grates(sheet:SheetPixels,bounds:Bounds) {
  const {width:w,pixels}=sheet;
  const dark=(x:number,y:number)=>{
    const c=pixels[y*w+x];
    return (c&255)+(c>>>8&255)+(c>>>16&255)<179*3;
  };
  function clear(x:number,y:number){
    if(x<2||y<2||x>=w-2||y>=sheet.height-2||!dark(x,y)||!dark(x-2,y)||!dark(x+2,y))return true;
    for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++)if(!dark(x+i,y+j))return true;
    return false;
  }
  const seeds=[];
  for(const s of contours(bounds,clear)){
    if(s.area<54||s.area>650||s.fill<.43||Math.max(s.w,s.h)>38)continue;
    let xx=0,yy=0,xy=0,dx=0,dy=0,n=0;
    for(let x=s.x-s.w/2;x<s.x+s.w/2;x++)for(let y=s.y-s.h/2;y<s.y+s.h/2;y++){
      if(clear(x,y))continue;
      const i=x+.5-s.x,j=y+.5-s.y;
      xx+=i*i;xy+=i*j;yy+=j*j;dx+=i;dy+=j;n++;
    }
    if(!n)continue;
    dx/=n;dy/=n;xx=xx/n-dx*dx;yy=yy/n-dy*dy;xy=xy/n-dx*dy;
    const d=Math.hypot(xx-yy,2*xy),length=Math.sqrt(6*(xx+yy+d))+4;
    if(length<14||length>35||d<.23*(xx+yy)||d>.79*(xx+yy))continue;
    seeds.push({x:s.x+dx,y:s.y+dy,angle:Math.atan2(2*xy,xx-yy)/2,length});
    if(seeds.length>96)return [];
  }
  return seeds;
}

// Check four independent seat contours, including those drawn in grey.
// This additional seed works even if no central appliance is printed.
function islandsFromSeats(shapes:Shapes){
  const seats=shapes.filter(p=>p.fill>.6&&p.side>4&&p.side<14&&Math.max(p.w,p.h)<2*Math.min(p.w,p.h));
  const seeds=[];
  if(seats.length>600)return [];
  for(let i=0;i<seats.length;i++)for(let j=i+1;j<seats.length;j++){
    const a=seats[i],b=seats[j],dx=b.x-a.x,dy=b.y-a.y;
    if(dx>24)break;
    const gap=Math.hypot(dx,dy);
    if(gap<9||gap>23||Math.abs(a.side/gap-.52)>.12||Math.abs(b.side/gap-.52)>.12)continue;
    for(const direction of [-1,1]){
      const matches=(p:Point)=>seats.find(s=>Math.hypot(s.x-p.x+2.85*dy*direction,s.y-p.y-2.85*dx*direction)<gap*.2);
      const c=matches(a);
      if(!c||!matches(b))continue;
      const angle=Math.atan2(c.y-a.y,c.x-a.x)-Math.PI/2;
      for(const sign of [-1,1]){
        const x=(b.x+c.x)/2+dx*sign*2.35,y=(b.y+c.y)/2+dy*sign*2.35;
        seeds.push({x:x+.47*dy*direction,y:y-.47*dx*direction,angle,length:gap/.65});
        if(seeds.length>64)return [];
      }
    }
  }
  return seeds;
}

// Only inspect the centre of a measured, four-seat island with a divided
// sink. The outlined symbol has two closed frames and four short diagonals.
// A section line can cross both frames, so ignore the very centre.
function outlinedHob(
  mid:number,z:number,len:number,back:number,
  edge:(vertical:boolean,lo:number,hi:number,begin:number,end:number)=>{pos:number;score:number},
  ink:(s:number,t:number,threshold:number)=>boolean,
  rect:(l:number,t:number,r:number,b:number)=>Point[],
){
  if(len<17)return;
  const left=edge(true,mid-.78*len,mid-.42*len,z-.3*len,z+.3*len);
  const right=edge(true,mid+.42*len,mid+.78*len,z-.3*len,z+.3*len);
  const span=right.pos-left.pos,cx=(left.pos+right.pos)/2;
  if(Math.min(left.score,right.score)<26||Math.abs(span/len-1.18)>.1)return;
  const top=edge(false,back,back+.12*len,left.pos,right.pos);
  const bottom=edge(false,z+.28*len,z+.45*len,left.pos,right.pos);
  const depth=bottom.pos-top.pos,cy=(top.pos+bottom.pos)/2;
  if(Math.min(top.score,bottom.score)<26||Math.abs(depth/span-.63)>.07)return;
  const hit=(i:number,j:number)=>ink(cx+i*span,cy+j*depth,192);
  for(const a of [-1,1])for(const b of [-1,1]){
    let vertical=0,horizontal=0,diagonal=0,clear=0;
    for(let k=0;k<10;k++){
      const p=(k+.5)/10,t=.2+.6*p;
      if([.14,.17,.2].some(i=>hit(i*a,.2*p*b)))vertical++;
      if([.17,.21,.25].some(j=>hit((.05+.1*p)*a,j*b)))horizontal++;
      if([-.04,0,.04].some(d=>hit((.17+.33*t)*a,(.21+.29*t+d)*b)))diagonal++;
      if(!hit((.26+.14*p)*a,.14*p*b))clear++;
    }
    if(vertical<7||horizontal<7||diagonal<7||clear<8)return;
  }
  // When the back stroke is shared, use its inner face to keep all four
  // vertices strictly inside the worktop through projection.
  return rect(left.pos,Math.max(back+.5,top.pos),right.pos,bottom.pos);
}

export function traceKitchens(sheet:SheetPixels,bounds:Bounds,shapes:Shapes,onSlab:(p:Point)=>boolean){
  const {width:w,height:h,pixels}=sheet,out:Kitchen[]=[];
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.max(w,h)>2400||w*h>4e6||
    Math.min(w,h)<48||pixels.length!==w*h||!shapes.length||shapes.length>3000)return out;
  const point=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const seats=shapes.filter(p=>p.fill>.55&&p.side>4&&p.side<15&&Math.max(p.w,p.h)<2*Math.min(p.w,p.h));
  const centers:Point[]=[];
  // Some finish drawings have no burners, just two adjacent panel
  // cutouts and a separate sink pierced by a dark faucet. No hob inferred.
  const panels=shapes.filter(p=>p.fill>.95&&p.side>10&&p.side<30&&Math.abs(p.w/p.h-1)<.18);
  if(panels.length<200)for(const a of panels)for(const b of panels){
    const L=b.x-a.x;
    if(Math.abs(L/a.h-1)>.09||Math.abs(b.y-a.y)>1||Math.abs(b.h-a.h)>1)continue;
    for(const dir of [-1,1]){
      const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
      const sink=shapes.find(p=>p.fill>.73&&Math.abs(p.w/L-1.88)<.15&&Math.abs(p.h/L-.97)<.15&&
        Math.abs(p.x-x-dir*3.65*L)<.2*L&&Math.abs(p.y-y)<.09*L);
      if(!sink||centers.some(c=>Math.hypot(c.x-x,c.y-y)<L))continue;
      const hit=(s:number,t:number,threshold:number)=>{
        const i=Math.floor(x+s*L),j=Math.floor(y+t*L);
        if(i<0||j<0||i>=w||j>=h)return false;
        const c=pixels[j*w+i];
        return (c&255)+(c>>>8&255)+(c>>>16&255)<3*threshold;
      };
      let tap=0,edges=0,lines=0,clear=0;
      const dx=(sink.x-x)/L;
      for(let k=0;k<32;k++){
        if([.19,.24,.29].some(d=>hit(dx-dir*d,k*.021,100)))tap++;
        const along=9.36*(k-15.5)/32,across=2.52*(k+.5)/32-.67;
        for(const v of [-1,1]){
          if([4.75,4.81,4.86].some(d=>hit(d*v,across,224)))edges++;
          if([.04,0,-.04,.08,-.08].some(d=>hit(along,.60+v*1.35+d,224)))edges++;
        }
        if(hit(-dir*(1.25+k*.1),.18,231))lines++;
        if(!hit(dx+dir*.42,(k-15.5)*.021,203))clear++;
      }
      if(tap<24||edges<112||lines<5||lines>24||clear<26)continue;
      const rect=(l:number,t:number,r:number,b:number)=>[point(l,t),point(r,t),point(r,b),point(l,b)];
      const top=rect(x-4.81*L,y-.75*L,x+4.81*L,y+1.95*L);
      if(!top.every(onSlab)||!onSlab(point(x,y)))continue;
      out.push({top,seats:[],single:true,sink:rect(sink.x-.97*L,y-.51*L,sink.x+.97*L,y+.52*L)});
      centers.push({x,y});
      if(out.length>=24)return out;
    }
  }
  const solid=grates(sheet,bounds);
  const candidates=[...solid,...islandsFromSeats(shapes).filter(s=>
    !solid.some(g=>Math.hypot(s.x-g.x,s.y-g.y)<g.length))];
  for(const [index,seed] of candidates.entries()){
    const {x,y,length:L}=seed,cook=index<solid.length;
    // Both rows of stools seed the same island. Only replace an ambiguous
    // reading when the opposite orientation proves the full symbol.
    const previous=centers.findIndex(c=>Math.hypot(c.x-x,c.y-y)<L);
    if(previous>=0&&(cook||out[previous].hob||out[previous].seats.length!==4))continue;
    if(!onSlab(point(x,y)))continue;
    let best=0,found:Kitchen|undefined;
    // Search near the measured bearing. Require the long back and front
    // edges, two ends, a hatched clear worktop and a separate divided sink.
    for(const flip of [0,Math.PI])for(const offset of [0,-2,2,-4,4,-6,6,-8,8,10,-10]){
      const angle=seed.angle+flip+offset*Math.PI/180,u=Math.cos(angle),v=Math.sin(angle);
      const pt=(s:number,t:number)=>point(x+s*u-t*v,y+s*v+t*u);
      const ink=(s:number,t:number,threshold=227)=>{
        const i=Math.floor(x+s*u-t*v),j=Math.floor(y+s*v+t*u);
        if(i<0||j<0||i>=w||j>=h)return false;
        const c=pixels[j*w+i];
        return (c&255)+(c>>>8&255)+(c>>>16&255)<3*threshold;
      };
      function edge(vertical:boolean,lo:number,hi:number,begin:number,end:number){
        let score=0,pos=0;
        for(let r=lo;r<=hi;r+=.5){
          let hits=0;
          for(let k=0;k<32;k++){
            const along=begin+(end-begin)*(k+.5)/32;
            if(vertical?ink(r,along):ink(along,r))hits++;
          }
          if(hits>score){score=hits;pos=r;}
        }
        return {score,pos};
      }
      const rect=(a:number,b:number,c:number,d:number)=>[pt(a,b),pt(c,b),pt(c,d),pt(a,d)];
      // Compact island: hob near one end, a single bowl with tap and
      // a distinct outline at the other. Check the faucet beyond the rim.
      if(cook&&L>16){
        const edge1=edge(false,-.5*L,-.25*L,-.49*L,2.24*L);
        if(edge1.score>=27){
          const edge2=edge(false,.44*L,.73*L,-.49*L,2.24*L);
          if(edge2.score>=27){
            const a=edge(true,-.78*L,-.47*L,edge1.pos,edge2.pos);
            const b=edge(true,2.15*L,2.58*L,edge1.pos,edge2.pos);
            const unit=(b.pos-a.pos)/3.08;
            const score=a.score+b.score+edge1.score+edge2.score;
            if(score>best&&Math.min(a.score,b.score)>25&&Math.abs((edge2.pos-edge1.pos)/unit-1)<.1){
              const sx=a.pos+1.87*unit,sy=edge1.pos+.32*unit;
              const hit=(s:number,t:number)=>ink(sx+s*unit,sy+t*unit,167);
              let rim=0,clear=0,tap=0,other=0;
              for(let k=0;k<12;k++){
                const v=(k-5.5)/12;
                for(const d of [-1,1]){
                  if([.28,.32,.36].some(t=>hit(t*d,v*.38)))rim++;
                  if([.19,.23,.27].some(t=>hit(v*.55,d*t)))rim++;
                  if(!hit(d*.17,v*.29))clear++;
                }
                if([-.045,0,.045].some(t=>hit(t,.02+k*.035)))tap++;
                if([.4,.45,.5].some(t=>hit(t,v*.6)))other++;
              }
              const top=rect(a.pos,edge1.pos,b.pos,edge2.pos);
              if(rim>=40&&clear>=15&&tap>=9&&other>=9&&top.every(onSlab)&&onSlab(pt(sx,sy))){
                found={top,seats:[],single:true,sink:rect(sx-.33*unit,sy-.24*unit,sx+.33*unit,sy+.24*unit),
                  hob:rect(-.49*unit,-.27*unit,.49*unit,.29*unit)};
                best=score;
              }
            }
          }
        }
      }
      const bottom=edge(false,.83*L,1.15*L,-2.14*L,2.14*L);
      if(bottom.score<24)continue;
      const top=edge(false,-.5*L,-.22*L,-2.14*L,2.14*L);
      if(top.score<23)continue;
      const left=edge(true,-2.65*L,-2.12*L,top.pos,bottom.pos);
      const right=edge(true,2.12*L,2.65*L,top.pos,bottom.pos);
      if(Math.min(left.score,right.score)<23)continue;
      const depth=bottom.pos-top.pos,span=right.pos-left.pos,len=span/4.75;
      if(Math.abs(depth/span-.28)>.028)continue;
      const worktop=rect(left.pos,top.pos,right.pos,bottom.pos);
      const mid=(left.pos+right.pos)/2,z=top.pos+.29*depth;
      const score=top.score+bottom.score+left.score+right.score;
      if(score<=best)continue;
      for(const side of [-1,1]){
        let stripes=0,filled=0;
        for(const depthAt of [.28,.58,.76]){
          let marked=false;
          for(let k=0;k<48;k++){
            const hit=ink(mid-side*len*(.72+1.47*k/48),top.pos+depthAt*depth);
            if(hit&&!marked)stripes++;
            if(hit)filled++;
            marked=hit;
          }
        }
        if(stripes<11||filled<17||filled>100)continue;
        // Look for both outer rims, a central partition and a drain in
        // each bowl. Furniture hatching alone cannot supply this pattern.
        const center=mid+side*(len>23?1.82:1.77)*len;
        const pale=cook&&!ink(0,0,124);
        const check=(s:number,t:number)=>ink(center+s*len,z+t*len,pale?224:166);
        let rim=0,divider=0,drains=0,clear=0;
        for(let k=0;k<12;k++){
          const a=(k-5.5)/12;
          if([-.07,-.04,0,.04,.07].some(d=>check(d,a*.48)))divider++;
          for(const dir of [-1,1]){
            if([.2,.25,.3].some(d=>check(a*.93,d*dir)))rim++;
            if([.42,.47,.52].some(d=>check(d*dir,a*.48)))rim++;
            if([.18,.24,.3].some(d=>check(d*dir,a*.18)))drains++;
            if(!check(dir*(.13+.05*(k%6)),k<6?-.13:.14))clear++;
          }
        }
        if(rim<38||divider<8||drains<12||clear<5)continue;
        const stools:Point[][]=[];
        for(const dir of [-1,1])for(const d of [1.22,1.87]){
          const s=mid-side*d*len,t=(dir<0?top.pos:bottom.pos)+dir*.26*len;
          const chair=seats.find(p=>Math.abs(p.side/len-.33)<.11&&Math.hypot(p.x-x-s*u+t*v,p.y-y-s*v-t*u)<.25*len);
          if(!chair)continue;
          const along=(chair.x-x)*u+(chair.y-y)*v,across=(chair.y-y)*u-(chair.x-x)*v;
          const seat=(i:number,j:number)=>pt(along+j*len*.23,across+i*len*.19*dir);
          const quad=[seat(1,-1),seat(-1,-1),seat(-1,1),seat(1,1)];
          if(quad.every(onSlab))stools.push(quad);
        }
        if(!cook&&stools.length!==4)continue;
        if(!worktop.every(onSlab)||![-1,0,1].every(d=>onSlab(pt(mid+d*len,z))))continue;
        const sink=rect(center-.49*len,z-.27*len,center+.49*len,z+.27*len);
        found={top:worktop,sink,hob:cook?rect(-.5*len,z-.29*len,.5*len,z+.29*len):undefined,seats:stools};
        if(!cook){
          const hob=outlinedHob(mid,z,len,top.pos,edge,ink,rect);
          if(hob?.every(p=>onSlab(p)&&insideRoom(p,worktop))){found.hob=hob;found.hobStyle='outlined';}
        }
        best=score;
      }
    }
    if(found&&previous<0){out.push(found);centers.push({x,y});}
    else if(found?.hobStyle==='outlined'){out[previous]=found;centers[previous]={x,y};}
    if(out.length>=24)break;
  }
  return out;
}

// A flood fill can omit an entire open-plan living area. Restore only
// an isolated inner ring with independent room labels AND a fully drawn
// island. Preserve courtyards, stairs, nested rings and manual corrections.
export function recoverKitchenFloor(sheet:SheetPixels,rings:Point[][],labels:(Point&{label:string})[]){
  if(rings.length<2||rings.length>64||labels.length>600||rings.flat().length>3000)return rings;
  const {pixels,width:w,height:h}=sheet;
  if(Math.max(w,h)>2400||w*h>4e6||pixels.length!==w*h)return rings;
  const names=(re:RegExp)=>labels.filter(p=>re.test(p.label));
  const kitchens=names(/\b(kitchen|cocina|cuisine)\b/i),living=names(/\b(living|sala|salon|séjour)\b/i);
  if(!kitchens.length||!living.length)return rings;
  const avoid=names(/\b(terrace|terrasse|terraza|patio|pool|piscina|piscine|void|vide|vac[ií]o|escalier|escalera|stairs?)\b/i);
  const kept=rings.filter(r=>{
    if(r.length<4||!kitchens.some(p=>insideRoom(p,r))||!living.some(p=>insideRoom(p,r))||
      avoid.some(p=>insideRoom(p,r)))return true;
    const others=rings.filter(q=>q!==r);
    const parents=others.filter(q=>insideRoom(r[0],q));
    if(parents.length!==1||!r.every(p=>insideRoom(p,parents[0]))||others.some(q=>q.some(p=>insideRoom(p,r))))return true;
    const xs=r.map(p=>p.x*w/100),ys=r.map(p=>p.y*h/100);
    const left=Math.max(0,Math.floor(Math.min(...xs))),top=Math.max(0,Math.floor(Math.min(...ys)));
    const right=Math.min(w,Math.ceil(Math.max(...xs))),bottom=Math.min(h,Math.ceil(Math.max(...ys)));
    if((right-left)*(bottom-top)>.15*w*h)return true;
    const bounds={left,top,right,bottom};
    const shapes=contours(bounds,(x,y)=>{
      const c=pixels[y*w+x];
      return (c&255)+(c>>>8&255)+(c>>>16&255)<=3*226;
    });
    return !traceKitchens(sheet,bounds,shapes,p=>insideRoom(p,r)).some(k=>k.hob&&!k.hobStyle&&k.sink);
  });
  return kept.length===rings.length?rings:kept;
}
