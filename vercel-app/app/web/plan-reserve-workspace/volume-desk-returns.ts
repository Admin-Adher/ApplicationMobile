import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';

// A round top may inset into a long fitted desk. Work in the table
// frame and measure both end caps, the backing and the break in the
// front edge. Do not extrapolate a desk from a table alone.
export function deskReturns(sheet:SheetPixels,tables:Point[][]){
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  const results:Point[][]=[];
  const valid=(p:Point)=>p&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||w*h!==pixels?.length||
    scale<.75||scale>1.2||tables.length>48)return results;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  for(const q of tables){
    if(q?.length!==4||!q.every(valid))continue;
    const [a,b,,d]=q.map(px);
    const length=Math.hypot(a.x-b.x,a.y-b.y),depth=Math.hypot(d.x-a.x,d.y-a.y);
    if(length<22||length>29||Math.abs(depth-length)>1.5)continue;
    const u=(d.x-a.x)/depth,v=(d.y-a.y)/depth,s=(b.x-a.x)/length,t=(b.y-a.y)/length;
    if(Math.abs(u*s+v*t)>.015)continue;
    const x=(i:number,j:number)=>((a.x+b.x)*.5+i*u+j*s)*scale;
    const y=(i:number,j:number)=>((a.y+b.y)*.5+i*v+j*t)*scale;
    const at=(i:number,j:number)=>({x:x(i,j)*100/w,y:y(i,j)*100/h});
    const ink=(i:number,j:number)=>{
      const m=Math.floor(x(i,j)),n=Math.floor(y(i,j));
      if(m<0||m>=w||n<0||n>=h)return 0;
      const z=pixels[m+n*w];return 255-((z&255)+(z>>8&255)+(z>>16&255))/3;
    };
    const fits:Point[][]=[];
    for(const dir of [-1,1]){
      const stroke=(i:number,j:number)=>{const a=ink(i,dir*j);return a>5&&a<166;};
      let front=0,score=0;
      for(let k=3.5;k<=6.75;k+=.25){
        let run=0,clear=0,tail=0,contrast=0,open=0;
        for(let l=17;l<=74;l+=2){
          if(stroke(k,-l)){run++;contrast+=ink(k,-l*dir);}
          if(ink(k+2,-l*dir)<12)clear++;
        }
        for(let l=15;l<=21;l++)if(stroke(k,l))tail++;
        for(let l=-9;l<=9;l++)if(ink(k,l*dir)<10)open++;
        if(run>=26&&clear>=20&&tail>=5&&open>=8&&contrast>score){score=contrast;front=k;}
      }
      if(!front)continue;
      const cap=(lo:number,hi:number)=>{
        let best=0,at=0;
        for(let j=lo;j<=hi;j+=.25){
          let count=0,sum=0;
          for(let m=1;m<=7;m++)if(stroke(front-m,j)){count++;sum+=ink(front-m,j*dir);}
          if(count>=5&&sum>best){best=sum;at=j;}
        }
        return at;
      };
      const start=cap(-80.25,-76.75),end=cap(21,26);
      if(!start||!end||end-start<98||end-start>107)continue;
      let back=0;
      for(let k=8;k<=12;k+=.25){
        let dark=0;
        for(let j=-71;j<20;j+=3)if(ink(front-k,dir*j)>115)dark++;
        if(dark>=26){back=front-k;break;}
      }
      if(!back)continue;
      const shape=[at(back,dir*start),at(back,dir*end),at(front,dir*end),at(front,dir*start)];
      if(shape.every(valid))fits.push(shape);
    }
    if(fits.length===1)results.push(fits[0]);
  }
  return results;
}

// Keep the near half of the round top clear. Recover the joint in local
// desktop coordinates, independent of display yaw or foreshortening.
export function deskCut([a,b,,d]:Point[],tables:Point[][],sine:number){
  if(!(sine>0&&sine<=1&&a&&b&&d))return;
  const along=(p:Point,q:Point)=>{
    const dx=p.x-a.x,dy=(p.y-a.y)/sine;
    return ((q.x-a.x)*dx+(q.y-a.y)*dy/sine)/(dx*dx+dy*dy);
  };
  const matches=[];
  for(const [p,q,,r] of tables){
    if(!p||!q||!r)continue;
    const s=along(b,p),t=along(b,q),l=Math.min(s,t),h=Math.max(s,t);
    const u=along(d,p),v=along(d,q);
    if(l>.03&&h<.97&&h-l>.18&&h-l<.31&&Math.abs(u-v)<.18&&Math.min(u,v)>.19&&
       Math.max(u,v)<.87&&along(d,r)<-1&&Math.abs(along(b,r)-s)<.022)
      matches.push({l,h,depth:Math.max(u,v)});
  }
  if(matches.length===1)return matches[0];
}

// Locate the knee space along the front edge, in floor coordinates.
// Only an unambiguous seat on a long desk can move the default opening.
export function interiorDeskSeat([a,b,,d]:Point[],seats:Point[][],sine:number){
  if(!(sine>0&&sine<=1&&a&&b&&d))return;
  const u=b.x-a.x,v=(b.y-a.y)/sine,x=a.x-d.x,y=(a.y-d.y)/sine;
  const run=u*u+v*v,depth=x*x+y*y,det=u*y-v*x;
  if(!(depth>0&&run>66*depth&&run<71*depth&&Math.abs(det)>.98*Math.sqrt(run*depth)))return;
  let found:number|undefined;
  for(const q of seats){
    if(q.length!==4)continue;
    const dx=(q[0].x+q[2].x)/2-a.x,dy=((q[0].y+q[2].y)/2-a.y)/sine;
    const t=(dx*y-dy*x)/det,front=(u*dy-v*dx)/det;
    if(!(front>0&&front<1&&t>.16&&t<.84))continue;
    if(found!==undefined)return;
    found=t;
  }
  return found;
}
