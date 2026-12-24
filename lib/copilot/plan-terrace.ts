import type { SheetPixels } from './plan-extract-raster';
import type { Fixture } from './plan-fixtures';
import type { Point, PlanFeature } from './plan-intelligence';

// Balanced logistic regression on 341 labeled footprints. Units are door
// widths, shape ratios and directions to nearby openings and fixtures.
// The logit is a ranking score, not a calibrated probability of correctness.
const weights = [
  .108028,.131253,.012061,.205643,.037545,
  .111921,.108903,-.141348,-.106949,
  .089287,.073417,-.152327,-.123756,
  1.058043,.499848,1.057215,1.173698,.870721,1.865582,.796459,.323016,1.491903,
];

export function isTerrace(polygon:Point[],fixtures:Fixture[],aspect:number){
  if(!(aspect>0)||polygon.length<3||polygon.length>96||fixtures.length<6||fixtures.length>2000)return false;
  const sizes=fixtures.filter(f=>f.kind==='door').map(f=>f.size).sort((a,b)=>a-b);
  if(sizes.length<4||fixtures.filter(f=>f.kind==='wc').length<2)return false;
  const scale=(sizes[(sizes.length-1)>>1]+sizes[sizes.length>>1])/2;
  if(!(scale>0))return false;
  // Work in the frame of the longest wall to support rotated drawings.
  let u=1,v=0,m=0,area=0;
  for(let i=0;i<polygon.length;i++){
    const p=polygon[i],q=polygon[(i+1)%polygon.length];
    const x=q.x-p.x,y=(q.y-p.y)*aspect,d=Math.hypot(x,y);
    area+=(p.x*q.y-q.x*p.y)*aspect;
    if(d>m){m=d;u=x/m;v=y/m;}
  }
  const along=polygon.map(p=>p.x*u+p.y*aspect*v);
  const cross=polygon.map(p=>p.y*aspect*u-p.x*v);
  const x0=Math.min(...along),y0=Math.min(...cross);
  const w=Math.max(...along)-x0,h=Math.max(...cross)-y0;
  const a=Math.max(w,h)/scale,b=Math.min(w,h)/scale,fill=Math.abs(area)/(2*w*h);
  // Decline irregular, very large or very small footprints.
  if(!(a>=3&&a<=9&&b>=2.25&&b<=5&&a<=3*b&&fill>=.85))return false;
  const rim=[Infinity,Infinity],centre=[Infinity,Infinity];
  const directions:{x:number;y:number;d:number}[]=[];
  for(const f of fixtures){
    const x=f.x*u+f.y*aspect*v-x0-w/2,y=f.y*aspect*u-f.x*v-y0-h/2;
    const dx=Math.abs(x)-w/2,dy=Math.abs(y)-h/2;
    if(dx<=0&&dy<=0)return false; // Never override furniture or plumbing.
    if(f.kind!=='door'&&f.kind!=='wc')continue;
    const i=f.kind==='door'?0:1,d=Math.hypot(x,y);
    rim[i]=Math.min(rim[i],Math.hypot(Math.max(0,dx),Math.max(0,dy))/scale);
    centre[i]=Math.min(centre[i],d/scale);
    directions.push({x:x/d,y:y/d,d});
  }
  if(rim[0]<=1||rim[1]<3||rim[1]>15)return false;
  directions.sort((p,q)=>p.d-q.d);
  const features=[a,b,a*b,a/b,fill];
  for(let i=0;i<2;i++)features.push(rim[i],centre[i],centre[i]/a,rim[i]/a);
  for(const count of [5,10,20]){
    const n=Math.min(count,directions.length);
    let x=0,y=0,left=0,top=0;
    for(let i=0;i<n;i++){
      const p=directions[i];
      x+=p.x/n;y+=p.y/n;
      if(p.x>0)left++;
      if(p.y>0)top++;
    }
    // Interior activity should lie across the long frontage, not surround
    // the space like an ordinary room in the centre of a floor.
    if(count===5&&Math.abs(w<h?x:y)<.75)return false;
    const concentration=Math.hypot(x,y);
    if(count===10&&concentration<.6)return false;
    features.push(concentration,Math.max(Math.abs(x),Math.abs(y)),Math.max(Math.abs(left/n-.5),Math.abs(top/n-.5)));
  }
  return features.reduce((score,x,i)=>score+x*weights[i],-9.193658)>=0;
}

// A thin dimension line can split a balcony even though both sides continue.
// Follow the inner faces of the two rails to their actual end strokes.
// Require corroborating outer faces and decline ambiguous extensions.
export function refineTerraces(sheet:SheetPixels,features:PlanFeature[]){
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<200||
     extent>8192||w*h!==pixels.length||pixels.length>4_000_000||features.length>600)return;
  const rooms=features.filter(f=>f.kind==='room');
  const terraces=rooms.filter(f=>!f.confirmed&&!f.reference&&!f.inferred&&!f.candidate&&
    f.polygon&&f.polygon.length>=4&&f.polygon.length<=64&&
    /^(?:TERRACE|TERRASSE|TERRAZA|BALCON|BALCONY)\b/i.test(f.label));
  if(!terraces.length||terraces.length>12)return;
  const gap=Math.max(2,Math.round(extent*.003));
  const minSpan=Math.max(48,extent*.07);
  function frame(f:PlanFeature,rotated:boolean){
    // x is across the balcony, y is along the rails, in pixels.
    const width=rotated?h:w,height=rotated?w:h;
    const px=(p:Point)=>(rotated?p.y:p.x)*width/100;
    const py=(p:Point)=>(rotated?p.x:p.y)*height/100;
    const x0=px(f),y0=Math.floor(py(f));
    if(!(x0>0&&x0<width&&y0>0&&y0<height))return;
    const tone=(x:number,y:number)=>{
      const p=pixels[rotated?x*w+y:y*w+x];
      return p>>>24?((p&255)+(p>>>8&255)+(p>>>16&255))/3:255;
    };
    const contour=f.polygon!;
    const xs=contour.map(px),ys=contour.map(py);
    const lo=Math.min(...xs),hi=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
    if(!(x0>lo&&x0<hi&&y0>top&&y0<bottom&&hi-lo>minSpan*.35))return;
    function rail(sign:number) {
      for(let x=Math.floor(x0);x>1&&x<width-2&&Math.abs(x-x0)<extent*.2;x+=sign){
        function end(d:number){
          let last=y0,hits=0;
          for(let y=y0;y>=0&&y<height&&Math.abs(y-last)<=gap*3;y+=d){
            if(tone(x,y)>=169)continue;
            if(Math.abs(y-last)>gap){
              let n=1;
              while(n<=gap&&y+n*d>=0&&y+n*d<height&&tone(x,y+n*d)<169)n++;
              if(n<=gap)continue;
            }
            last=y;hits++;
          }
          return {last,hits};
        }
        const start=end(-1),stop=end(1);
        const length=stop.last-start.last;
        if(length<minSpan||start.hits+stop.hits<length*.94||start.hits<gap||stop.hits<gap)continue;
        return {x,start:start.last,stop:stop.last};
      }
    }
    const a=rail(-1),b=rail(1);
    if(!a||!b)return;
    const left=a.x,right=b.x,span=right-left;
    const start=Math.max(a.start,b.start),stop=Math.min(a.stop,b.stop);
    const length=stop-start;
    const area=Math.abs(contour.reduce((sum,p,i)=>sum+px(p)*py(contour[(i+1)%contour.length])-py(p)*px(contour[(i+1)%contour.length]),0))/2;
    if(span<minSpan*.55||length<span*1.35||length>span*4||length>extent*.42||
       x0-left<span*.13||right-x0<span*.13||lo<left-span*.15||hi>right+span*.15||
       hi-lo<span*.55||top<start-gap||bottom>stop+gap||
       area>=span*length*.90||area<span*length*.10)return;
    // At least one continuous side must terminate at both closures.
    if(![a,b].some(r=>start-r.start<=gap&&r.stop-stop<=gap))return;
    function paired(x:number,sign:number){
      for(let d=Math.max(3,Math.floor(span*.02));d<=span*.18;d++){
        const face=x+sign*d;
        if(face<0||face>=width)break;
        let support=0;
        for(let y=start;y<=stop;y++)if(tone(face,y)<173)support++;
        if(support>=length*.91)return true;
      }
      return false;
    }
    if(!paired(left,-1)||!paired(right,1))return;
    function weight(y:number){
      let ink=0,visible=0;
      for(let x=left+1;x<right;x++){
        const c=tone(x,y);
        ink+=1-c/255;
        if(c<200)visible++;
      }
      return {ink:ink/span,ratio:visible/span};
    }
    function cap(y:number,sign:number){
      for(let d=0;d<=gap;d++){
        const pos=y+d*sign;
        const row=weight(pos);
        if(row.ratio>.94&&row.ink>.4)return pos;
      }
    }
    const first=cap(start,1),last=cap(stop,-1);
    if(first===undefined||last===undefined)return;
    // Do not jump a substantial partition, a double rule or an open end.
    let previous=-Infinity,previousInk=0,thin=false;
    for(let y=first+gap;y<last-gap;y++){
      const row=weight(y);
      if(row.ratio<.94)continue;
      if(row.ink>.40){
        if(y-previous<=Math.max(gap,span*.08)&&(y-previous>1||row.ink+previousInk>1.43))return;
        previous=y;previousInk=row.ink;
        thin=true;
      }
    }
    if(!thin)return;
    const pad=Math.max(1,Math.round(extent*.0005));
    const box=[left+pad,first+pad,right-pad,last-pad];
    for(const other of rooms){
      if(f===other)continue;
      if(px(other)>=box[0]&&px(other)<=box[2]&&py(other)>=box[1]&&py(other)<=box[3])return;
      if(!other.polygon?.length)continue;
      const ox=other.polygon.map(px),oy=other.polygon.map(py);
      if(Math.min(...ox)<=box[2]&&Math.max(...ox)>=box[0]&&
        Math.min(...oy)<=box[3]&&Math.max(...oy)>=box[1])return;
    }
    const point=(x:number,y:number)=>{
      const u=Math.round(x*100000/width)/1000,v=Math.round(y*100000/height)/1000;
      return rotated?{x:v,y:u}:{x:u,y:v};
    };
    return [point(box[0],box[1]),point(box[2],box[1]),point(box[2],box[3]),point(box[0],box[3])];
  }
  for(const terrace of terraces){
    const a=frame(terrace,false),b=frame(terrace,true);
    if(a&&!b)terrace.polygon=a;
    if(b&&!a)terrace.polygon=b;
  }
}
