import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';
import { insideRoom } from './volume-geometry';
import { cornerLounge } from './volume-corner-lounge';
import { sectionalCouches } from './volume-seat-couch';

type Seating={consoles?:Point[][];sofas:Point[][];armchairs:Point[][];lowTables:Point[][];sideTables:Point[][];rugs:Point[][]};
type Patch={x:number;y:number;cx:number;cy:number;w:number;h:number;area:number};

// Connected clear patches are measured in the local glazing axes. A crop
// edge or an arbitrary room boundary must never close an open symbol.
function patches(pixels:Uint32Array,w:number,left:number,top:number,right:number,bottom:number,u:number,v:number,maxArea=2600) {
  const cols=right-left,rows=bottom-top,n=cols*rows;
  if(cols<20||rows<20||n>400000)return [];
  const mask=new Uint8Array(n),q=new Int32Array(n);
  for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
    const c=pixels[(y+top)*w+x+left];
    mask[y*cols+x]=Number((c&255)+(c>>>8&255)+(c>>>16&255)<=3*226);
  }
  const found:Patch[]=[];
  let size=0;
  function add(k:number){if(!mask[k]){mask[k]=1;q[size++]=k;}}
  for(let k=0;k<n;k++){
    if(mask[k])continue;
    let edge=false;
    size=0;add(k);
    for(let i=0;i<size;i++){
      const p=q[i],x=p%cols;
      if(x===0||x===cols-1||p<cols||p>=n-cols){edge=true;continue;}
      add(p-1);add(p+1);add(p-cols);add(p+cols);
    }
    if(edge||size<18||size>maxArea)continue;
    let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity,sx=0,sy=0;
    for(let i=0;i<size;i++){
      const x=left+q[i]%cols+.5,y=top+Math.floor(q[i]/cols)+.5;
      const s=x*u+y*v,z=y*u-x*v;
      sx+=s;sy+=z;
      l=Math.min(l,s);r=Math.max(r,s);t=Math.min(t,z);b=Math.max(b,z);
    }
    found.push({x:(l+r)/2,y:(t+b)/2,cx:sx/size,cy:sy/size,w:r-l+1,h:b-t+1,area:size});
    if(found.length>900)return [];
  }
  return found;
}

// A sofa has a clear forepart and separate cushions set back from the
// front edge. Require both the enclosed cushions and the continuous frame.
export function traceSeating(sheet:SheetPixels,footprints:Point[][],sliders:WallTrace[],obstacles?:WallTrace[]):Seating {
  const out:Seating={sofas:[],armchairs:[],lowTables:[],sideTables:[],rugs:[]};
  const {pixels,width:w,height:h}=sheet;
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||!footprints.length||footprints.length>128||
    footprints.reduce((n,r)=>n+r.length,0)>4096||footprints.some(r=>r.length<3||!r.every(valid))||
    sliders.length>80||sliders.some(l=>!valid(l.a)||!valid(l.b)))return out;
  const onSlab=(p:Point)=>valid(p)&&footprints.reduce((odd,r)=>odd!==insideRoom(p,r),false);
  let budget=2*w*h,candidates=600;
  const accepted:Point[]=[];
  for(const {a,b} of sliders){
    const x=a.x*w/100,y=a.y*h/100,dx=b.x*w/100-x,dy=b.y*h/100-y;
    const span=Math.hypot(dx,dy);
    if(span<40)continue;
    const u=dx/span,v=dy/span,base=y*u-x*v,origin=x*u+y*v;
    const reach=Math.min(230,span*2.35),side=Math.min(95,span);
    const px=reach*Math.abs(v)+side*Math.abs(u),py=reach*Math.abs(u)+side*Math.abs(v);
    const l=Math.max(0,Math.floor(Math.min(x,x+dx)-px)),t=Math.max(0,Math.floor(Math.min(y,y+dy)-py));
    const r=Math.min(w,Math.ceil(Math.max(x,x+dx)+px)),bottom=Math.min(h,Math.ceil(Math.max(y,y+dy)+py));
    if((budget-=(r-l)*(bottom-t))<0)break;
    const parts=patches(pixels,w,l,t,r,bottom,u,v);
    for(const seat of parts){
      const {x:mx,y:my,h:len,w:depth,area}=seat;
      const skew=seat.cx-mx,face=Math.sign(skew);
      if(len<27||len>78||len<1.88*depth||len>2.65*depth||area<.60*len*depth||area>.84*len*depth||
        Math.abs(skew)<.045*depth||Math.abs(skew)>.19*depth||Math.abs(seat.cy-my)>.09*len||
        Math.abs(my-base)<.54*len||Math.abs(my-base)>4*len||mx<origin-len||mx>origin+span+len)continue;
      if(--candidates<0||accepted.length>=80)return out;
      const front=mx+face*depth/2;
      const local=(s:number,z:number)=>({x:(front+s*face)*u-(my+z)*v,y:(front+s*face)*v+(my+z)*u});
      const center=local(-.32*len,0);
      if(accepted.some(p=>Math.hypot(p.x-center.x,p.y-center.y)<len*.65))continue;
      const point=(s:number,z:number)=>{
        const p=local(s,z);
        return {x:p.x*100/w,y:p.y*100/h};
      };
      const box=(s:number,z:number,d:number,width:number)=>[point(s-d/2,z-width/2),point(s-d/2,z+width/2),
        point(s+d/2,z+width/2),point(s+d/2,z-width/2)];
      const along=(p:Patch)=>(p.cx-front)*face,across=(p:Patch)=>p.cy-my;
      const nearby=parts.filter(p=>Math.abs(along(p))<len&&Math.abs(across(p))<1.1*len);
      const cushions=nearby.filter(p=>{
        const s=along(p),z=across(p);
        return s<-.31*len&&s>-.66*len&&Math.abs(z)<.41*len&&p.w>.12*len&&p.w<.26*len&&
          p.h>.13*len&&p.h<.32*len&&p.area>.056*area&&p.area<.15*area;
      });
      if(cushions.length<3||![-1,1].every(sign=>cushions.some(p=>sign*across(p)>.11*len))||
        !cushions.some(p=>Math.abs(across(p))<.1*len))continue;
      const ink=(s:number,z:number)=>{
        const p=local(s,z);
        if(p.x<0||p.y<0||p.x>=w||p.y>=h)return false;
        const c=pixels[Math.floor(p.y)*w+Math.floor(p.x)];
        return (c&255)+(c>>>8&255)+(c>>>16&255)<=226*3;
      };
      function edge(vertical:boolean,offset:number,start:number,end:number){
        let hits=0;
        for(let i=0;i<24;i++){
          const a=start+(i+.5)*(end-start)/24;
          for(const d of [0,-.8,.8]){
            if(vertical?ink(offset+d,a):ink(a,offset+d)){hits++;break;}
          }
        }
        return hits;
      }
      const back=[.63,.66,.69,.72,.75].find(k=>edge(true,-k*len,-.47*len,.47*len)>=21);
      if(!back||edge(true,0,-.47*len,.47*len)<21||
        ![-1,1].every(sign=>[.5,.52,.54].some(k=>edge(false,sign*k*len,-back*len,0)>=20)))continue;
      const sofa=box(-back*len/2,0,back*len,len*1.04);
      if(!sofa.every(onSlab)||!onSlab(point(-back*len/2,0)))continue;
      out.sofas.push(sofa);
      accepted.push(center);
      // Only a separate, circular end table. The circular stroke must be
      // present all around the clear disc, beyond the sofa's outline.
      for(const p of nearby){
        const s=along(p),z=across(p),radius=Math.sqrt(p.area/Math.PI)+.7;
        if(radius<.09*len||radius>.15*len||Math.abs(p.h-p.w)>.22*p.w||
          p.area<.61*p.w*p.h||p.area>.94*p.w*p.h||
          !((s>radius&&s<.32*len&&Math.abs(z)<.4*len)||
            (s<0&&s>-.62*len&&Math.abs(z)>.5*len+radius&&Math.abs(z)<.82*len)))continue;
        let rim=0;
        for(let i=0;i<32;i++){
          const angle=i*Math.PI/16;
          if([-.8,0,.8].some(k=>ink(s+(radius+k)*Math.cos(angle),z+(radius+k)*Math.sin(angle))))rim++;
        }
        const disc=box(s,z,2*radius,2*radius);
        if(rim>=28&&disc.every(onSlab))out.sideTables.push(disc);
      }
      // In front of a sofa, distinguish the clear oblong of a coffee
      // table from a second seat. Measure the four edges independently.
      for(const p of nearby){
        const s=(p.x-front)*face;
        if(s<.27*len||s>.65*len||Math.abs(across(p))>.2*len||p.w<.24*len||p.w>.46*len||
          p.h<.54*len||p.h>.92*len||p.area<.76*p.w*p.h)continue;
        let lo=p.y-my-p.h/2,hi=lo+p.h;
        // A thin axis may detach a small cap. Merge only adjacent parts
        // with equal depth and verify the full perimeter on the ink.
        for(const q of nearby){
          if(q===p||Math.abs(q.x-p.x)>.12*p.w||Math.abs(q.w-p.w)>.19*p.w||q.h>.23*p.h)continue;
          if(Math.abs(q.y+q.h/2-my-lo)<2)lo=q.y-q.h/2-my;
          if(Math.abs(q.y-q.h/2-my-hi)<2)hi=q.y+q.h/2-my;
        }
        const mid=(hi+lo)/2,width=hi-lo;
        if(width<1.77*p.w||width>2.65*p.w||width>.94*len||Math.abs(mid)>.15*len||
          ![-1,1].every(sign=>edge(true,s+sign*p.w/2,lo,hi)>=20&&edge(false,mid+sign*width/2,s-p.w/2,s+p.w/2)>=18))continue;
        const table=box(s,mid,p.w,width);
        if(!table.every(onSlab))continue;
        out.lowTables.push(table);
        // A curved chair faces the table. Check for a clear seat with a
        // semicircle at its back and two short arms on the original sheet.
        for(const chair of nearby){
          const a=along(chair),b=across(chair),d=Math.hypot(s-a,mid-b);
          if(Math.abs(a-s)>.43*len||a<0||Math.abs(b)<.68*len||Math.abs(b)>1.03*len||
            chair.w<.28*len||chair.w>.46*len||chair.h<.28*len||chair.h>.46*len||
            chair.area<.57*chair.w*chair.h||chair.area>.82*chair.w*chair.h)continue;
          const i=(s-a)/d,j=(mid-b)/d,rad=(chair.w+chair.h)*.25;
          const line=(t:number,z:number)=>ink(a+i*t-j*z,b+j*t+i*z);
          let arc=0,arms=0;
          for(let k=-8;k<=8;k++){
            const angle=k*Math.PI/16;
            if([.82,.94,1.06,1.18].some(r=>line(-rad*r*Math.cos(angle),rad*r*Math.sin(angle))))arc++;
            for(const sign of [-1,1])if([.82,.94,1.06,1.18].some(r=>line((k+8)*rad/18,sign*rad*r)))arms++;
          }
          if(arc<14||arms<26)continue;
          const corner=(t:number,z:number)=>point(a+rad*(i*t-j*z),b+rad*(j*t+i*z));
          const chairBox=[corner(-1,-1),corner(-1,1),corner(1,1),corner(1,-1)];
          if(chairBox.every(onSlab))out.armchairs.push(chairBox);
        }
        // A rug must surround the entire group and have its own edge
        // beyond the table, visible end lines and an opposite long side.
        const border=(sign:number)=>[.76,.79,.82,.85,.88,.91,.94,.97,1].find(k=>
          edge(false,sign*k*len,-.57*len,s+p.w/2)>=17);
        const first=border(-1),last=border(1);
        if(first&&last){
          const far=[.09,.12,.15,.18,.21,.24,.27,.30].map(k=>s+p.w/2+k*len)
            .find(k=>edge(true,k,-first*len,last*len)>=21);
          const near=[back,back+.03,back+.06,back+.09,back-.03].find(k=>
            edge(true,-k*len,-first*len,last*len)>=17);
          if(far&&near){
            const rug=box((far-near*len)/2,(last-first)*len/2,far+near*len,(first+last)*len);
            if(rug.every(onSlab))out.rugs.push(rug);
          }
        }
        break;
      }
    }
  }
  if(!out.sofas.length){
    // Preserve a single footprint per seat unless the viewer has also
    // provided the wall network for the perpendicular return.
    const clear=obstacles&&(obstacles.length+sliders.length<=1200)?(q:Point[])=>{
      const xs=q.map(p=>p.x),ys=q.map(p=>p.y);
      const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
      return ![...sliders,...obstacles].some(({a,b})=>
        Math.max(a.x,b.x)>=left&&Math.min(a.x,b.x)<=right&&Math.max(a.y,b.y)>=top&&Math.min(a.y,b.y)<=bottom);
    }:undefined;
    const groups=sectionalCouches(sheet,footprints,onSlab,(l,t,r,b,limit)=>patches(pixels,w,l,t,r,b,1,0,limit),clear);
    out.sofas=groups.sofas;
    out.lowTables=groups.lowTables;
    if(!out.sofas.length){
      const lounge=cornerLounge(sheet,footprints,onSlab,sliders);
      if(lounge.sofas.length)Object.assign(out,lounge);
    }
  }
  return out;
}

// An additional curved seat sometimes faces the short side of a terrace
// table. Require its own enclosed cushion and a separate, curved back.
// A dining chair, note or outlined disk must not qualify on size alone.
export function terraceArmchairs(sheet:SheetPixels,tables:Point[][],seats:Point[][],decks:Point[][]){
  const found:Point[][]=[];
  const {pixels,width:w,height:h}=sheet;
  const valid=(r:Point[])=>r?.length===4&&r.every(p=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100);
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h>4000000||w*h!==pixels?.length||
    !tables.length||!seats.length||!decks.length||[tables,seats,decks].some(g=>g.length>64||!g.every(valid)))return found;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const mid=([a,,b]:Point[])=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  const pt=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  let budget=2e6;
  for(const q of tables){
    const deck=decks.filter(d=>insideRoom(mid(q),d));
    if(deck.length!==1)continue;
    const [a,b,,d]=q.map(px),o=px(mid(q));
    const span=Math.hypot(a.x-b.x,a.y-b.y),len=Math.hypot(a.x-d.x,a.y-d.y);
    if(span<11||span>28||len<1.6*span||len>2.3*span)continue;
    const u=(b.x-a.x)/span,v=(b.y-a.y)/span;
    const x=(p:Point)=>(p.x-o.x)*u+(p.y-o.y)*v,y=(p:Point)=>(p.y-o.y)*u-(p.x-o.x)*v;
    const adjacent=seats.map(mid).filter(p=>insideRoom(p,deck[0])&&Math.abs(y(px(p)))<.25*len&&
      Math.abs(x(px(p)))>1.1*span&&Math.abs(x(px(p)))<1.95*span);
    if(adjacent.length!==1)continue;
    const facing=-Math.sign(x(px(adjacent[0])));
    const l=Math.max(0,Math.floor(o.x-1.6*len)),r=Math.min(w,Math.ceil(o.x+1.6*len));
    const top=Math.max(0,Math.floor(o.y-1.6*len)),bottom=Math.min(h,Math.ceil(o.y+1.6*len));
    if((budget-=(r-l)*(bottom-top))<0)return [];
    const candidates:Point[][]=[];
    for(const seat of patches(pixels,w,l,top,r,bottom,u,v)){
      const center={x:seat.x*u-seat.y*v,y:seat.x*v+seat.y*u};
      const along=x(center)*facing,across=Math.abs(y(center)),area=seat.area/(seat.w*seat.h);
      if(along<span*1.35||along>span*2.15||across>len*.72||area<.58||area>.84||
        Math.min(seat.w,seat.h)<.72*span||Math.max(seat.w,seat.h)>1.12*span)continue;
      const bearing=Math.atan2(o.y-center.y,o.x-center.x);
      let best=0,chair:Point[]=[];
      for(let j=-5;j<=5;j++){
        const cs=Math.cos(bearing+j*.085),sn=Math.sin(bearing+j*.085),rad=(seat.w+seat.h)*.28;
        const at=(s:number,t:number)=>({x:center.x+rad*(cs*s-sn*t),y:center.y+rad*(sn*s+cs*t)});
        const ink=(s:number,t:number)=>{
          const p=at(s,t),i=Math.floor(p.x),k=Math.floor(p.y);
          if(i<0||i>=w||k<0||k>=h)return false;
          const z=pixels[k*w+i],luma=((z&255)+(z>>8&255)+(z>>16&255))/3;
          return luma<235&&luma>100;
        };
        let arc=0,arms=0,front=0,free=0;
        for(let i=-9;i<=9;i++){
          const a=i*Math.PI/18;
          if([.82,.94,1.06,1.18].some(t=>ink(-t*Math.cos(a),t*Math.sin(a))))arc++;
          for(const sign of [-1,1])if([.82,.94,1.06].some(t=>ink((i+9)/21,t*sign)))arms++;
          if([.74,.84,.94,1.04].some(t=>ink(t,i/11)))front++;
          if(!ink(.45,i/14)&&!ink(i/14,.34))free++;
        }
        const score=arc+arms+front;
        if(arc<16||arms<29||front<14||free<16||score<=best)continue;
        const box=[at(-1,-1),at(-1,1),at(1,1),at(1,-1)].map(p=>pt(p.x,p.y));
        if(box.every(p=>insideRoom(p,deck[0]))){chair=box;best=score;}
      }
      if(chair.length)candidates.push(chair);
    }
    if(candidates.length===1&&!found.some(q=>insideRoom(mid(q),candidates[0])))found.push(candidates[0]);
  }
  return found;
}
