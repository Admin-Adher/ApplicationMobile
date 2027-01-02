import {sharedBacking} from './volume-ink-evidence';
import { paleVanities } from './volume-sanitary-vanities';
import { clearRegions } from './volume-clear-regions';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { closedPans } from './volume-sanitary-wc';
import { insideRoom } from './volume-geometry';

type Sanitary={insetCounters?:Point[][];baths:Point[][];basins:Point[][];toilets:Point[][];bidets:Point[][]};
type Region=Point & {u:number;v:number;length:number;width:number};

// A fixture's clear bowl may be rotated relative to the sheet. Use its
// second moments to measure the local axes, then recheck the original ink.
function bowls(tone:Uint8Array,w:number,h:number,limit:number,rings:Point[][],large=false){
  const found:Region[]=[];
  const seen=new Uint8Array(tone.length),q=new Int32Array(tone.length);
  // A cut at the slab bounding box is never a printed boundary.
  let left=w,right=0,top=h,bottom=0;
  for(const ring of rings)for(const p of ring){
    left=Math.min(left,Math.floor(p.x*w/100));right=Math.max(right,Math.ceil(p.x*w/100));
    top=Math.min(top,Math.floor(p.y*h/100));bottom=Math.max(bottom,Math.ceil(p.y*h/100));
  }
  seen.fill(2);
  for(let row=top;row<bottom;row++){
    for(let k=row*w+left;k<row*w+right;k++)seen[k]=Number(tone[k]<=limit);
    const start=row*w+left,end=row*w+right-1;
    if(!seen[start])seen[start]=2;
    if(!seen[end])seen[end]=2;
  }
  for(const row of [top,bottom-1])for(let k=row*w+left;k<row*w+right;k++)if(!seen[k])seen[k]=2;
  for(const {x,y,xx,xy,yy,area:n} of clearRegions(seen,w,q,8,large?3400:1500)){
    const spread=Math.hypot(xx-yy,2*xy),angle=.5*Math.atan2(2*xy,xx-yy);
    const length=Math.sqrt(6*(xx+yy+spread)),width=Math.sqrt(6*(xx+yy-spread));
    if(!(width>=1.55&&length<=(large?90:55)&&n>.8*width*length))continue;
    found.push({x,y,length,width,u:Math.cos(angle),v:Math.sin(angle)});
    if(found.length>9000)return [];
  }
  return found;
}

// A separate WC can have a hand basin beyond the bath's search area.
// Search only across the clear aisle in front of an observed pan.
// The tap and the two rims are measured on the sheet, never mirrored.
function handBasin(pan:Region,at:(t:number,d:number)=>number){
  const {u,v,length:l}=pan;
  let best:(Point & {score:number})|undefined;
  for(let d=Math.ceil(l*2.7);d<=l*5.5;d+=.5)for(let s=-4;s<=4;s+=.5){
    const read=(t:number,z:number)=>at(d+t,s+z);
    if(read(0,0)>125||read(1,0)>140||read(2,0)>140||read(-4,0)>145||read(4,0)>145)continue;
    let front=0,back=0,clear=0;
    for(let j=-4;j<=4;j++){
      if(Math.min(read(-4,j),read(-3.5,j))<125)front++;
      if(Math.min(read(4,j),read(3.5,j))<125)back++;
      if(Math.max(read(-8,j),read(-9,j))>170)clear++;
    }
    if(front<8||back<8||clear<6)continue;
    // The supporting wall or counter must extend past both ends.
    let backing=false;
    for(let t=4;t<=8;t++){
      let hits=0;
      for(const sign of [-1,1])for(let j=7;j<=10;j++)if(read(t,sign*j)<125)hits++;
      if(hits>=7)backing=true;
    }
    if(!backing)continue;
    let ends=0,pockets=0,nested=0;
    for(const sign of [-1,1]){
      let edge=0,well=0;
      for(let j=-3;j<=3;j++)if(Math.min(read(j,sign*5.5),read(j,sign*6))<135)edge++;
      for(let j=-2;j<=2;j++)for(const k of [2,3])if(read(j,k*sign)>170)well++;
      if(edge<6){ends=0;break;}
      ends+=edge;
      if(well>=7)pockets+=well;
      // An inset basin can have a smaller clear well within the
      // rectangular counter. Verify its rim and clear interior too.
      let rim=0,lip=0,inner=0;
      for(let j=-3;j<=3;j++)if(Math.min(read(sign*2,j),read(sign*2.5,j))<145)rim++;
      for(let j=-2;j<=2;j++)if(Math.min(read(j,sign*3),read(j,sign*3.5))<140)lip++;
      for(let j=-1;j<=1;j++)for(const k of [1.5,2])if(read(j,k*sign)>160)inner++;
      if(rim>=4&&lip>=4&&inner>=3)nested++;
    }
    const open=pockets>=16&&read(-2,0)>155;
    if(!ends||(!open&&nested!==2))continue;
    let blocked=false;
    for(let t=Math.ceil(l*1.2);t<d-7;t++){
      let light=0;
      for(let j=-3;j<=3;j++)if(at(t,s*t/d+j)>155)light++;
      if(light<2){blocked=true;break;}
    }
    if(blocked)continue;
    const score=front+back+clear+ends+pockets;
    if(!best||best.score<score)best={x:pan.x+d*u-s*v,y:pan.y+d*v+s*u,score};
  }
  return best;
}

// The clear well is only a few pixels wide. Its moments give the front
// direction, but one antialiased pixel can skew the pan by several degrees.
// Measure a longer edge behind the tank, independently on both shoulders.
function backingNormal(x:number,y:number,u:number,v:number,sample:(x:number,y:number)=>number){
  // Use integer rows (or columns) so each edge crossing is counted once.
  // The fitted edge is free to be oblique in this frame.
  const horizontal=Math.abs(u)>Math.abs(v);
  const a=horizontal?Math.sign(u):0,b=horizontal?0:Math.sign(v);
  const rough=(a*v-b*u)/(a*u+b*v),angle=Math.atan(rough);
  const at=(i:number,j:number)=>sample(x+a*i-b*j,y+b*i+a*j);
  let best:{slope:number;score:number}|undefined;
  for(const side of [1,-1]){
    const [left,right]=[-1,1].map(sign=>{
      const points:{i:number;j:number}[]=[];
      for(let n=5;n<=12;n++){
        const j=sign*n,start=Math.round(-rough*j);
        for(let i=start-9;i<=start+5;i++){
          const light=at(i+side,j),dark=at(i,j);
          if(dark<145&&light>=145&&light-dark>40)
            points.push({i:i+side*((145-dark)/(light-dark)-.5),j});
        }
      }
      return points;
    });
    const edges=[...left,...right];
    for(const l of left)for(const r of right){
      const m=(r.i-l.i)/(r.j-l.j),offset=l.i-m*l.j;
      if(offset < -7||offset>3||Math.abs(Math.atan(m)+angle)>.21)continue;
      // Reject short tank edges, crossings and gaps. Refit the consistent
      // transitions so the result does not depend on two aliased endpoints.
      let n=0,neg=0,iSum=0,jSum=0,ij=0,jj=0;
      for(const {i,j} of edges){
        if(Math.abs(offset+m*j-i)>=.4)continue;
        if(j<0)neg++;
        n++;iSum+=i;jSum+=j;ij+=i*j;jj+=j*j;
      }
      if(n<9||neg<3||n-neg<3)continue;
      const slope=(n*ij-iSum*jSum)/(n*jj-jSum*jSum),mid=(iSum-slope*jSum)/n;
      const error=Math.abs(Math.atan(slope)+angle);
      if(mid < -6.5||mid>2.5||error>Math.PI/18)continue;
      let ink=0;
      for(let j=-12;j<=12;j++)if(at(Math.round(mid+slope*j),j)<145)ink++;
      if(ink<22)continue;
      const score=n+.25*ink-.12*Math.abs(mid)-error;
      if(!best||score>best.score)best={slope,score};
    }
  }
  if(!best)return;
  const slope=Math.abs(best.slope)<.009?0:best.slope,len=Math.hypot(1,slope);
  return {u:(a+b*slope)/len,v:(b-a*slope)/len};
}

// A screened inner rim can disappear at the dark-ink threshold. Require
// two capsule outlines, an isolated drain and a clear band between them.
function screenedBath(p:Region,sample:(x:number,y:number)=>number){
  const {x,y,u,v,length:l,width:b}=p;
  if(l<17||l>31||l<2.35*b||l>3.25*b)return false;
  const at=(t:number,d:number)=>sample(x+t*u-d*v,y+t*v+d*u);
  let dark=0;
  for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)if(at(i,j)<180)dark++;
  if(dark<2)return false;
  let clearBand=0;
  for(const s of [-1,1]){
    let side=0,gap=0,well=0;
    for(let i=-6;i<=6;i++){
      const t=i*.048*l;
      if(Math.min(at(t,s*l*.196),at(t,s*l*.223),at(t,s*l*.25))<218&&
        Math.min(at(t,s*l*.38),at(t,s*l*.414),at(t,s*l*.45))<160)side++;
      if(Math.max(at(t,s*l*.289),at(t,s*l*.318))>222)gap++;
      if(at(t,s*l*.122)>222)well++;
    }
    if(side<10||gap<9||well<11)return false;
    for(const a of [-1,1]){
      if(at(s*.17*l,a*.045*l)<222||at(s*.31*l,a*.045*l)<222)return false;
      let inner=0,outer=0,between=0;
      for(let j=0;j<=8;j++){
        const c=Math.cos(j*.17),d=Math.sin(j*.17);
        if([-.8,0,.8].some(k=>at(s*(.315*l+(.225*l+k)*c),a*(.225*l+k)*d)<218))inner++;
        if([-1,0,1].some(k=>at(s*(.51*l+(.415*l+k)*c),a*(.415*l+k)*d)<165))outer++;
        if(at(s*(.409*l+.316*l*c),a*.316*l*d)>222)between++;
      }
      clearBand+=between;
      if(inner<6||outer<7||between<5)return false;
    }
  }
  return clearBand>=27;
}

// Larger-scale symbols have either a freestanding double lip and an
// eccentric drain, or a smaller central well inside a much wider deck.
// Work in the well's measured frame, never at an assumed print scale.
function largeBaths(regions:Region[],sample:(x:number,y:number)=>number,place:(p:Region)=>void){
  const check=(p:Region)=>{
    const {x,y,u,v,length:l,width:b}=p;
    if(l<33||l>90||l<2.15*b||l>2.75*b)return;
    const at=(t:number,d:number)=>sample(x+t*u-d*v,y+t*v+d*u);
    // A crossing dimension line cannot count as a drain. Check that the
    // dark mark is isolated in both directions inside the clear well.
    function drain(t:number){
      let ink=0;
      for(let j=-2;j<=2;j++)for(let k=-2;k<=2;k++)if(at(t+j,k)<215)ink++;
      if(ink<3)return false;
      for(let j=-2;j<=2;j++)if(Math.min(at(t+j,-5),at(t+j,5))<221)return false;
      for(const side of [-1,1]){
        let gap=0;
        for(let distance=4;distance<=6;distance++){
          let clear=0;
          for(let j=-2;j<=2;j++)if(at(t+side*distance,j)>221)clear++;
          gap=Math.max(gap,clear);
        }
        if(gap<4)return false;
      }
      return true;
    }
    const deck=drain(0);
    if(!deck&&!drain(.34*l)&&!drain(-.34*l))return;
    const a=deck ? .91 : .59,r=deck ? .415 : .26;
    // The rounded ends must turn away from the rectangle's corners.
    for(const sign of [-1,1]){
      for(const side of [-1,1]){
        if(![.75,.8,.85].some(theta=>[-.8,0,.8].some(k=>
          at(sign*(.32*l+(.225*l+k)*Math.cos(theta)),side*(.225*l+k)*Math.sin(theta))<218)))return;
      }
      let arc=0,clear=0,inner=0;
      for(let j=-6;j<=6;j++){
        const c=Math.cos(j*.22),s=Math.sin(j*.22);
        if([-1.6,-.8,0,.8,1.6].some(k=>at(sign*((a-r)*l+(r*l+k)*c),(r*l+k)*s)<218))arc++;
        if([-1.6,-.8,0,.8,1.6].some(k=>at(sign*(.32*l+(.225*l+k)*c),(.225*l+k)*s)<218))inner++;
        if(at(sign*(.31*l+(.22*l-4)*c),(.22*l-4)*s)>221)clear++;
      }
      if(arc<10||inner<9||clear<10)return;
      let rim=0,well=0,double=0;
      for(let j=-7;j<=7;j++){
        const t=j*l*.035;
        if([-1,0,1].some(k=>at(t,sign*(r*l+k))<218))rim++;
        const first=.224*l,second=r*l;
        if(deck){
          if([-1,0,1].some(k=>at(t,sign*(first+k))<220)&&[-1,0,1].some(k=>at(t,sign*(second+k))<220))double++;
        }else for(const shift of [-.7,0,.7]){
          if(at(t,sign*(first+shift))<220&&at(t,sign*(second+shift))<220){double++;break;}
        }
        if(at(t,sign*.13*l)>225)well++;
      }
      if(rim<12||double<8||well<11)return;
    }
    place({...p,length:2*a*l,width:2*r*l});
  };
  const halves:Region[]=[];
  for(const p of regions){
    if(p.width<12)continue;
    check(p);
    if(p.length<=49&&p.length<1.65*p.width)halves.push(p);
  }
  // Recover the measured well when a transverse annotation splits it.
  if(halves.length>300)return;
  for(let i=0;i<halves.length;i++)for(let j=i+1;j<halves.length;j++){
    const a=halves[i],b=halves[j];
    if(Math.abs(a.width-b.width)>2.8||Math.abs(a.length-b.length)>.55*a.width)continue;
    const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
    if(d<1||Math.abs(d-(a.length+b.length)/2)>3)continue;
    const u=dx/d,v=dy/d,length=d+(a.length+b.length)/2,width=(a.width+b.width)/2;
    const offset=(length-a.length)/2;
    check({x:a.x+offset*u,y:a.y+offset*v,length,width,u,v});
  }
}

// Look for two distinct nested rectangular wells and their taps. A
// hatching stroke or a single drain never proves the other basin.
function vanityWells(tub:Region,sample:(x:number,y:number)=>number){
  const found:Region[]=[];
  const scale=tub.length/40;
  if(scale<1.6||scale>2.6)return found;
  const radius=Math.ceil(tub.length*2);
  for(let j=-radius;j<=radius;j++)for(let i=-radius;i<=radius;i++){
    const x=Math.floor(tub.x)+i+.5,y=Math.floor(tub.y)+j+.5;
    if(sample(x,y)>216||i*i+j*j<tub.length*tub.length*.2)continue;
    const u=tub.u*scale,v=tub.v*scale;
    if(sample(x+2*u,y+2*v)<223||sample(x-2*u,y-2*v)<223)continue;
    const at=(t:number,d:number)=>sample(x+t*u-d*v,y+t*v+d*u);
    let valid=true;
    for(const side of [-1,1]){
      let inner=0,outer=0,ends=0,light=0;
      for(let k=-5;k<=5;k++){
        if(Math.min(at(k*.65,side*1.5),at(k*.65,side*2))<218)inner++;
        if(Math.min(at(k,side*3.5),at(k,side*4),at(k,side*4.5))<218)outer++;
        if(Math.min(at(side*5.5,k*.6),at(side*6,k*.6),at(side*6.5,k*.6))<218)ends++;
        if(at(side*2,k*.2)>221)light++;
      }
      if(inner<9||outer<10||ends<9||light<9){valid=false;break;}
    }
    if(!valid)continue;
    for(const sign of [-1,1]){
      const tap=(k:number)=>Math.min(at(0,k),at(-.5,k),at(.5,k));
      if(tap(-sign*2.5)>216||tap(-sign*3)>216||at(0,sign*2.5)<224)continue;
      found.push({x,y,u:-sign*tub.v,v:sign*tub.u,length:8*scale,width:12*scale});
      break;
    }
    if(found.length>96)return [];
  }
  return found;
}

export function traceSanitary(sheet:SheetPixels, footprints:Point[][]):Sanitary{
  const result:Sanitary={baths:[],basins:[],toilets:[],bidets:[]};
  const {pixels,width:w,height:h}=sheet;
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<32||
    Math.max(w,h)>2400||w*h>4_000_000||w*h!==pixels.length||
    !footprints.length||footprints.length>128||footprints.reduce((n,r)=>n+r.length,0)>4096||
    footprints.some(r=>r.length<3||!r.every(valid)))return result;
  const tone=new Uint8Array(w*h);
  for(let i=0;i<tone.length;i++){
    const c=pixels[i];
    tone[i]=((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  }
  const sample=(x:number,y:number)=>x>=0&&x<w&&y>=0&&y<h?tone[Math.floor(y)*w+Math.floor(x)]:255;
  const point=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const supported=(p:Point)=>footprints.reduce((yes,r)=>yes!==insideRoom(p,r),false);
  const regions=bowls(tone,w,h,190,footprints);
  const centers:Point[]=[];
  // Coordinates use u,v for the long direction of an observed symbol.
  function footprint(p:Point,u:number,v:number,length:number,width:number){
    const corner=(a:number,b:number)=>point(p.x+a*u-b*v,p.y+a*v+b*u);
    const a=length/2,b=width/2;
    const quad=[corner(-a,-b),corner(-a,b),corner(a,b),corner(a,-b)];
    if(!quad.every(valid)||![corner(0,0),...quad.map(q=>({x:q.x*.9+p.x*10/w,y:q.y*.9+p.y*10/h}))].every(supported))return;
    return quad;
  }
  function place(kind:Exclude<keyof Sanitary,'insetCounters'>,p:Point,u:number,v:number,length:number,width:number){
    if(centers.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<width*(kind==='basins' ? .96 : .65))||result[kind].length>=96)return;
    let quad=footprint(p,u,v,length,width);
    if(quad&&kind==='toilets'){
      const normal=backingNormal(p.x-u*length/2,p.y-v*length/2,u,v,sample);
      if(normal)quad=footprint(p,normal.u,normal.v,length,width)??quad;
    }
    if(quad){centers.push(p);result[kind].push(quad);}
  }
  const axes:Region[]=[];
  const frame=(p:Point,u:number,v:number)=>(t:number,d:number)=>sample(p.x+t*u-d*v,p.y+t*v+d*u);
  // A central drain, a rounded inner well and two independent outer
  // shoulders distinguish a bath from a bed, cupboard or hatch.
  function bath(p:Region,hatched=false) {
    const {length:l,width:b,u,v}=p;
    if(l<15||l>29||b<4.2||b>10||l<2.1*b||l>3.9*b)return;
    const at=frame(p,u,v);
    if(![-1,0,1].some(t=>[-1,0,1].some(d=>at(t,d)<145)))return;
    let clear=0;
    for(const side of [-1,1]){
      let inner=0,outer=0,end=0;
      for(let j=-5;j<=5;j++){
        const t=j*l*.075;
        if([.16,.19,.22,.25].some(k=>at(t,side*k*l)<155))inner++;
        if([.33,.36,.39,.42,.45].some(k=>at(t,side*k*l)<155))outer++;
        if(Math.abs(j)>=2&&at(t,side*l*.07)>190)clear++;
        if([.81,.85,.89,.93,.97,1].some(k=>at(side*k*l,t*.55)<155))end++;
      }
      if(inner<8||outer<9||end<7)return;
    }
    if(clear<(hatched?9:13))return;
    const n=centers.length;
    place('baths',p,u,v,l*1.83,l*.81);
    if(centers.length>n)axes.push(p);
  }
  for(const p of regions)bath(p);
  // Hatch strokes can divide the well into oblique strips. Require four
  // collinear centres, parallel hatching, a distinct central drain and
  // the same two independent rims as on an unhatched bath.
  const bands=regions.filter(p=>p.width<3.6&&p.length>=7&&p.length<16&&p.length>3*p.width);
  if(bands.length<=480)for(let i=0;i<bands.length;i++)for(let j=i+1;j<bands.length;j++){
    const a=bands[i],b=bands[j],dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
    if(d<3.5||d>8||Math.abs(a.length-b.length)>1.5||Math.abs(a.u*b.u+a.v*b.v)<.98)continue;
    const u=dx/d,v=dy/d,skew=Math.abs(a.u*u+a.v*v);
    if(skew<.52||skew>.85)continue;
    const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
    // A diagonal stripe alone does not occupy a solid drain at the centre.
    let dark=0;
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)if(sample(x+i,y+j)<100)dark++;
    if(dark<5)continue;
    const flank=(sign:number)=>bands.find(c=>{
      const t=((c.x-x)*u+(c.y-y)*v)*sign;
      return t>d&&t<d*1.9&&Math.abs((c.y-y)*u-(c.x-x)*v)<1.5&&
        Math.abs(c.u*a.u+c.v*a.v)>.97&&c.length<a.length;
    });
    const first=flank(-1),last=flank(1);
    if(!first||!last)continue;
    const length=Math.hypot(last.x-first.x,last.y-first.y)+.4*(a.length+b.length);
    const width=Math.abs(a.u*v-a.v*u)*a.length;
    // A diagonal hatch can cross loose rim samples at alternating
    // offsets. Require a sustained straight line on each long side.
    const at=frame({x,y},u,v);
    if(![-1,1].every(side=>[.33,.36,.39,.42].some(k=>{
      let hits=0;
      for(let t=-7;t<=7;t++)if(at(t*length*.055,side*k*length)<145)hits++;
      return hits>=12;
    })))continue;
    bath({x,y,length,width,u,v},true);
  }
  // A transverse drawing axis can split the clear well. Recheck a
  // combined pair only when aligned and separated by a narrow stroke.
  const halves=regions.filter(p=>p.length>6&&p.length<15&&p.width>5&&p.width<=9);
  if(halves.length<450)for(const p of halves)for(const q of halves){
    if(p.length<=q.length||Math.abs(p.width-q.width)>1.7)continue;
    const dx=p.x-q.x,dy=p.y-q.y,d=Math.hypot(dx,dy);
    if(Math.abs(d-(p.length+q.length)/2)>2||Math.abs(dx*p.v-dy*p.u)>1.5)continue;
    const l=d+(p.length+q.length)/2,u=dx/d,v=dy/d;
    bath({...p,length:l,u,v,x:p.x-(l-p.length)*u/2,y:p.y-(l-p.length)*v/2});
  }
  // A nearly round pan is ambiguous. Require a second, smaller bowl
  // on the same backing, with its own rim, tap and clear front.
  function paired(at:(t:number,d:number)=>number,b:number){
    for(const sign of [-1,1])for(const offset of [2.2,2.4,2.6]){
      const mid=b*offset*sign;
      let rim=0,well=0,cap=0;
      for(let j=-3;j<=3;j++){
        for(const side of [-1,1])if([.48,.6,.72].some(k=>at(j,mid+side*k*b)<145))rim++;
        if(at(1,mid+j*.3)>165||at(2,mid+j*.3)>165)well++;
        if([.65,.78,.9].some(k=>at(k*b,mid+j*.5)<145))cap++;
      }
      if(rim>=12&&well>=5&&cap>=5&&at(-2,mid)<145&&at(8,mid)>185)return mid;
    }
    return 0;
  }
  const pans:Region[]=[];
  // A compact pan must have a rounded, free front and a short tank
  // at its opposite end. Test the fixture on the original sheet.
  for(const p of regions){
    const {length:l,width:b}=p;
    if(l<6.55||l>10||b<5.2||b>7.5||l<1.09*b||l>1.75*b)continue;
    if(!axes.some(t=>Math.hypot(t.x-p.x,t.y-p.y)<9*t.length))continue;
    for(const sign of [-1,1]){
      const u=p.u*sign,v=p.v*sign,at=frame(p,u,v);
      let rim=0,clear=0,tank=0,arc=0;
      for(let j=-5;j<=5;j++){
        const z=j*b*.08;
        if([.49,.6,.7].some(k=>at(-l*k,z)<125)&&[.82,.94,1.06,1.18].some(k=>at(-l*k,z)<125))tank++;
        if([.43,.55,.65,.73].some(k=>at(l*k-z*z*.11,z)<145))arc++;
        if(at(l*.94,z)>180)clear++;
        for(const side of [-1,1]){
          if([.52,.68,.8].some(k=>at(j*l*.075,side*k*b)<140))rim++;
          if(at(j*l*.075,side*b*1.18)>175)clear++;
        }
      }
      if(tank<8||arc<8||rim<19||clear<16)continue;
      let back=0,front=0;
      for(let i=0;i<8;i++)for(let j=-4;j<=4;j++){
        const d=l*(.73+.09*i);
        if(at(-d,j*b*.13)<145)back++;
        if(at(d,j*b*.13)<145)front++;
      }
      if(back<41||back-front<14)continue;
      const compact=l<7||l<1.17*b;
      const companion=compact?paired(at,b):0;
      if(compact){
        if(tank<10||arc<10||rim<21||clear<18||!companion)continue;
        if((back<51||back-front<20)&&!(tank===11&&arc===11&&rim===22&&clear>=21&&
          sharedBacking(at,l,companion)))continue;
      }
      const before=result.toilets.length;
      place('toilets',{x:p.x-u*l*.19,y:p.y-v*l*.19},u,v,l*1.57,b*1.35);
      if(result.toilets.length>before){
        pans.push({...p,u,v});
        // Only the separately observed smaller bowl can become a bidet.
        // Require clear paper between the two rims. Reject joined hatches.
        if(companion){
          let gap=0;
          // A dimension line may run down the middle of the gap.
          for(const k of [.4,.5,.6]){
            let light=0;
            for(let t=-3;t<=3;t++)if(at(t,k*companion)>175)light++;
            if(light>=5)gap++;
          }
          if(gap>=2)place('bidets',{x:p.x-v*companion,y:p.y+u*companion},u,v,b*1.86,b*1.3);
        }
      }
      break;
    }
  }
  // Look for double vanities near a verified bath. Each basin needs
  // a drain between two clear pockets and a continuous rectangular rim.
  const sinks:{x:number;y:number;u:number;v:number;score:number;single:number;shortTap?:boolean}[]=[];
  for(const tub of axes){
    const reach=Math.ceil(tub.length*4);
    const directions=[[tub.u,tub.v],[-tub.v,tub.u]];
    for(let j=-reach;j<=reach;j++)for(let i=-reach;i<=reach;i++){
      const x=Math.floor(tub.x)+i+.5,y=Math.floor(tub.y)+j+.5;
      if(sample(x,y)>120||Math.abs(i)+Math.abs(j)<22)continue;
      for(const [u,v] of directions){
        // Most dark pixels are not drains. Check the two clear pockets
        // before allocating a local frame for a possible rim.
        if((sample(x-3*u,y-3*v)<160&&sample(x-2*u,y-2*v)<160)||
           (sample(x+3*u,y+3*v)<160&&sample(x+2*u,y+2*v)<160))continue;
        const at=frame({x,y},u,v);
        let score=0,good=true,obscured=false;
        for(const side of [-1,1]){
          let pocket=0,rim=0,lip=0;
          for(let t=-4;t<=4;t++){
            if(at(side*3,t*.35)>145||at(side*2,t*.35)>160)pocket++;
            if(at(t,side*3)<130||at(t,side*4)<130)rim++;
            if(at(side*5,t*.65)<135||at(side*6,t*.65)<135)lip++;
            if(rim+4-t<7||lip+4-t<6)break;
          }
          if(pocket<3||rim<7||lip<6){good=false;break;}
          if(pocket<4)obscured=true;
          score+=pocket+rim+lip;
        }
        if(!good||score<42)continue;
        let ring=0,center=0,outer=0;
        for(const side of [-1,1]){
          for(let t=-4;t<=4;t++){
            if(at(t,side*2)<145)ring++;
            if(at(t,side*4)<145)outer++;
          }
          for(let t=-2;t<=2;t++)if(at(t*.6,side*.6)<155)center++;
        }
        // A thin annotation can cross one pocket. Accept it only
        // with stronger evidence for both nested rectangular edges.
        if(obscured&&(ring<12||outer<17))continue;
        // Accept an isolated vanity only directly opposite a verified
        // pan, with two distinct rims and no occluded pocket.
        const single=!obscured&&ring>=12&&outer>=15&&center>=6?pans.find(p=>{
          const dx=x-p.x,dy=y-p.y,d=dx*p.u+dy*p.v;
          return d>4*p.length&&d<7*p.length&&Math.abs(dx*p.v-dy*p.u)<p.width&&Math.abs(u*p.u+v*p.v)<.2;
        }):undefined;
        if(single||(score>=45&&ring>=10&&center>=6&&outer>=14))sinks.push({x,y,u,v,single:single?Math.sign(v*single.u-u*single.v):0,score:score+outer-(obscured?20:0)});
        if(sinks.length>800)return result;
      }
    }
  }
  // Some taps project only partway into a single clear well. Require two
  // independently rimmed wells with taps on the same side and an unbroken
  // backing, near both a verified bath and a pan. Never infer a lone sink.
  const wells:typeof sinks=[];
  for(const p of regions){
    const {length:l,width:b}=p;
    if(l<8.5||l>11.5||b<4||b>5.8||l<1.7*b||l>2.45*b||
      !axes.some(t=>Math.hypot(t.x-p.x,t.y-p.y)<4*t.length&&
        Math.min(Math.abs(t.u*p.u+t.v*p.v),Math.abs(t.u*p.v-t.v*p.u))<.1)||
      !pans.some(t=>Math.hypot(t.x-p.x,t.y-p.y)<8*t.length))continue;
    for(const sign of [-1,1]){
      const u=p.u*sign,v=p.v*sign,at=frame(p,u,v);
      // Positive transverse direction faces away from the tap and backing.
      if(Math.min(at(0,-1),at(0,-1.5))>145||at(0,1)<185)continue;
      let rim=0,ends=0,clear=0;
      for(const side of [-1,1]){
        for(let j=-4;j<=4;j++)if(Math.min(at(j,side*3),at(j,side*4))<140)rim++;
        for(let j=-2;j<=2;j++)if(Math.min(at(side*5,j),at(side*6,j))<140)ends++;
        for(let j=2;j<=4;j++)for(const d of [-1,0,1])if(at(side*j,d)>185)clear++;
      }
      if(rim<16||ends<9||clear<16)continue;
      wells.push({x:p.x,y:p.y,u,v,single:0,score:0,shortTap:true});
      break;
    }
    if(wells.length>192)break;
  }
  if(wells.length<=192)sinks.push(...wells);
  // Both bowls must fit the slab independently. Even two supported centres
  // cannot form a shared counter across a courtyard or detached outlines.
  const supportedSinks=sinks.filter(p=>footprint(p,-p.v,p.u,8,12));
  function continuous(a:Point,b:Point){
    const dx=b.x-a.x,dy=b.y-a.y;
    return !footprints.some(ring=>ring.some((p,i)=>{
      const q=ring[(i+1)%ring.length];
      const x=q.x-p.x,y=q.y-p.y,det=dx*y-dy*x;
      if(Math.abs(det)<1e-10)return false;
      const t=((p.x-a.x)*y-(p.y-a.y)*x)/det;
      const s=((p.x-a.x)*dy-(p.y-a.y)*dx)/det;
      return t>=0&&t<=1&&s>=0&&s<=1;
    }));
  }
  for(const p of supportedSinks.sort((a,b)=>b.score-a.score)){
    const {x,y,u,v}=p;
    const at=frame(p,u,v);
    const buddy=supportedSinks.find(q=>{
      const dx=q.x-x,dy=q.y-y,d=dx*u+dy*v,dot=u*q.u+v*q.v;
      if(p.shortTap!==q.shortTap||Math.abs(d)<18||Math.abs(d)>25||Math.abs(dot)<=.99||
        Math.abs(dx*v-dy*u)>=1.9)return false;
      if(p.shortTap){
        if(dot<0)return false;
        let ink=0;
        for(let j=0;j<=20;j++)if(Math.min(at(d*j/20,-6),at(d*j/20,-7),at(d*j/20,-8))<125)ink++;
        if(ink<19)return false;
      }
      return continuous(point(x,y),point(q.x,q.y));
    });
    if(!buddy&&!p.single)continue;
    let direction=0;
    for(let j=-5;j<=5;j++)for(let k=5;k<=10;k++)direction+=at(j,k)-at(j,-k);
    const sign=!buddy?p.single:(p.shortTap||direction>=0?1:-1);
    place('basins',p,-v*sign,u*sign,8,12);
  }
  for(const pan of pans){
    const {u,v}=pan;
    const basin=handBasin(pan,frame(pan,u,v));
    if(!basin||!continuous(point(pan.x,pan.y),point(basin.x,basin.y)))continue;
    const quad=footprint(basin,-u,-v,8,12);
    if(quad&&quad.every((a,i)=>continuous(a,quad[(i+1)%4])))place('basins',basin,-u,-v,8,12);
  }
  if(!result.baths.length){
    const faint=bowls(tone,w,h,222,footprints,true);
    for(const p of faint)if(screenedBath(p,sample))place('baths',p,p.u,p.v,p.length*1.85,p.length*.83);
    const tubs:Region[]=[];
    largeBaths(faint,sample,p=>{
      const n=result.baths.length;
      place('baths',p,p.u,p.v,p.length,p.width);
      if(result.baths.length>n)tubs.push(p);
    });
    const pans=closedPans(faint,tubs,sample,backingNormal,p=>!!footprint(p,p.u,p.v,p.length,p.width));
    for(const pan of pans)place('toilets',pan,pan.u,pan.v,pan.length,pan.width);
    if(tubs.length<=12)for(const tub of tubs){
      const wells=vanityWells(tub,sample).filter(p=>footprint(p,p.u,p.v,p.length,p.width));
      for(const p of wells)if(wells.some(q=>{
        const dx=q.x-p.x,dy=q.y-p.y,d=Math.abs(dx*p.v-dy*p.u);
        return d>1.45*p.width&&d<2.25*p.width&&p.u*q.u+p.v*q.v>.99&&
          Math.abs(dx*p.u+dy*p.v)<.15*p.width&&continuous(point(p.x,p.y),point(q.x,q.y));
      }))place('basins',p,p.u,p.v,p.length,p.width);
    }
  }
  if(!result.basins.length){
    for(const {top,wells} of paleVanities(tone,w,h,footprints)){
      if(![top,...wells].every(q=>q.every((p,i)=>valid(p)&&supported(p)&&continuous(p,q[(i+1)%4]))))continue;
      if(footprints.some(r=>r.some(p=>insideRoom(p,top))))continue;
      if([...result.baths,...result.bidets,...result.toilets,...result.insetCounters??[]].some(q=>
        q.some(p=>insideRoom(p,top))||top.some(p=>insideRoom(p,q))))continue;
      result.basins.push(...wells);
      (result.insetCounters??=[]).push(top);
    }
  }
  return result;
}
