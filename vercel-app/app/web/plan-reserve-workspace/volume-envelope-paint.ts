import type {Surface,XYZ} from './volume-envelope-model';

export type ExteriorView={yaw:number;angle:number;zoom:number;dx:number;dy:number};
export function exteriorView(garden:boolean):ExteriorView{
  return {yaw:garden?33:-2,angle:garden?40:21,zoom:1,dx:0,dy:0};
}

const {min,max,sin,cos,floor,hypot,abs}=Math;
const rad=Math.PI/180;
function hash(x:number,y:number){
  let n=Math.imul(x,1597334677)^Math.imul(y,3812015801);
  n=Math.imul(n^(n>>>16),0x45d9f3b);
  return ((n^(n>>>16))>>>0)/4294967296;
}
function noise(x:number,y:number){
  const u=floor(x),v=floor(y),a=x-u,b=y-v;
  return (hash(u,v)*(1-a)+hash(u+1,v)*a)*(1-b)+(hash(u,v+1)*(1-a)+hash(u+1,v+1)*a)*b;
}

// Orthographic quads. Solve the two coordinates once per scan line,
// retaining depth for every pixel, including oblique balcony soffits.
type Pixel=(index:number,u:number,v:number,z:number)=>void;
function raster(w:number,h:number,[a,b,,d]:XYZ[],pixel:Pixel){
  const x=b[0]-a[0],y=b[1]-a[1],s=d[0]-a[0],t=d[1]-a[1],det=x*t-y*s;
  if(abs(det)<.001)return;
  const left=max(0,floor(a[0]+min(x,0)+min(s,0))),right=min(w,a[0]+max(x,0)+max(s,0));
  const top=max(0,floor(a[1]+min(y,0)+min(t,0))),bottom=min(h,a[1]+max(y,0)+max(t,0));
  const du=t/det,dv=-y/det,dz=b[2]-a[2],ez=d[2]-a[2];
  for(let j=top;j<bottom;j++){
    let u=(left+.5-a[0])*du-(j+.5-a[1])*s/det,v=(left+.5-a[0])*dv+(j+.5-a[1])*x/det;
    for(let i=left;i<right;i++,u+=du,v+=dv)
      if(u>=0&&u<=1&&v>=0&&v<=1)pixel(j*w+i,u,v,a[2]+u*dz+v*ez);
  }
}

export function paintEnvelope(canvas:HTMLCanvasElement,surfaces:Surface[],view:ExteriorView,quick=false){
  const w=canvas.width,h=canvas.height,ctx=canvas.getContext('2d');
  if(!w||!h||w*h>4400000||!ctx||!surfaces.length)return false;
  const c=cos(view.yaw*rad),s=sin(view.yaw*rad),e=sin(view.angle*rad),f=cos(view.angle*rad);
  const rotate=([x,y,z]:XYZ):XYZ=>[x*c-y*s,(x*s+y*c)*e-z*f,(x*s+y*c)*f+z*e];
  const projected=surfaces.map(face=>face.q.map(rotate));
  const pts=projected.flat(),xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]);
  const l=min(...xs),r=max(...xs),t=min(...ys),b=max(...ys);
  const scale=min(.89*w/(r-l),.84*h/(b-t))*view.zoom;
  if(!Number.isFinite(scale)||scale<=0)return false;
  const x0=w*(.5+view.dx)-(l+r)*scale/2,y0=h*(.5+view.dy)-(t+b)*scale/2;
  const screen=([x,y,z]:XYZ):XYZ=>[x0+x*scale,y0+y*scale,z];
  const img=ctx.createImageData(w,h),data=img.data,zBuf=new Float32Array(w*h).fill(-Infinity);
  const res=quick?384:1280,shadow=new Float32Array(res*res),gain=res/(max(48,r-l+12,b-t+18));
  const sun=([x,y,z]:XYZ):XYZ=>[(x+.62*z)*gain+res*.5,(y-.75*z)*gain+res*.5,z];
  for(const face of surfaces)raster(res,res,face.q.map(sun),(i,_u,_v,z)=>{if(z>shadow[i])shadow[i]=z;});
  const shade=(x:number,y:number,z:number,soft=false)=>{
    const u=floor((x+.62*z)*gain+res*.5),v=floor((y-.75*z)*gain+res*.5);
    if(u<4||u>=res-4||v<4||v>=res-4)return 0;
    const i=v*res+u;
    if(quick)return Number(shadow[i]>z+.12);
    const step=soft?2:1,limit=z+(soft?.016:.095);
    let occ=0;
    for(let j=-step;j<=step;j+=step)for(let k=-step;k<=step;k+=step)
      if(shadow[i+j*res+k]>limit)occ++;
    return occ/9;
  };
  // Floating study ground. It is not added to the measured floor.
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const sx=(i-x0)/scale,sy=(j-y0)/(scale*e),x=c*sx+s*sy,y=c*sy-s*sx;
    const k=(j*w+i)*4,a=shade(x,y,0,true),d=min(1,(sx*sx+sy*sy)/1200);
    const base=243-8*d-36*a+1.6*hash(i,j);
    data[k]=base+1;data[k+1]=base;data[k+2]=base-4+5*a;data[k+3]=255;
  }
  for(const [idx,{q,color,finish}] of surfaces.entries()){
    const [a,b,,d]=q,xx=b[0]-a[0],xy=b[1]-a[1],xz=b[2]-a[2],yx=d[0]-a[0],yy=d[1]-a[1],yz=d[2]-a[2];
    const L=hypot(xx,xy,xz),D=hypot(yx,yy,yz),area=L*D;
    if(area<1e-8)continue;
    const nx=(xy*yz-xz*yy)/area,ny=(xz*yx-xx*yz)/area,nz=(xx*yy-xy*yx)/area;
    if(nx*f*s+ny*f*c+nz*e<=0)continue;
    const daylight=max(0,-.62*nx+.75*ny+nz),light=.72+.31*daylight-.16*max(0,-nz);
    const red=color>>16,green=(color>>8)&255,blue=color&255;
    raster(w,h,projected[idx].map(screen),(i,u,v,z)=>{
      if(z<=zBuf[i])return;
      zBuf[i]=z;
      const x=a[0]+xx*u+yx*v,y=a[1]+xy*u+yy*v,height=a[2]+xz*u+yz*v;
      const shadow=shade(x+nx*.08,y+ny*.08,height),grain=hash(i%w,floor(i/w))-.5;
      const A=u*L,B=v*D,edge=min(A,L-A,B,D-B);
      let value=light*(1-.35*shadow),bias=grain*3,R=red,G=green,Bc=blue;
      if(finish==='green'){
        const patch=noise(x*.81,y*.86),leaf=noise(x*6,y*6),moss=noise(x*2,y*2);
        R=64+patch*75+20*leaf;G=82+patch*52+30*moss;Bc=40+patch*18+18*moss;
        bias=grain*46+38*(leaf-.5)+26*(moss-.5)-max(0,1-edge*3)*24;
      }else if(finish==='glass'){
        const sky=height%4,reflection=noise(x*1.1+y*.4,height*.45);
        value=.94-.48*shadow;
        bias=reflection*22-10+7*sky+grain*2;
        if(sky>1.3&&sky<1.6)bias+=6;
        if(edge<.06)bias-=14;
      }else if(finish==='pavers'||finish==='tile'||finish==='wood'){
        const pitch=finish==='wood'?.16:.58;
        const row=floor(B/pitch),u=A+(row%2)*.29;
        bias+=hash(floor(u/1.16),row)*12-6;
        if(B%pitch<.014||u%1.16<.012)bias-=15;
      }else if(finish==='water'){
        const ripple=noise(x*3,y*13);
        bias+=ripple*26-14+grain*13+max(0,ripple-.78)*98-35*max(0,1-edge*2);
        if(nz>0&&A<L*.23)bias+=22;
      }else if(finish==='clay'){
        bias+=grain*9+noise(x*2+y*2,height*4)*10-5;
        if(B%.26<.012||A%.58<.009)bias-=9;
      }else if(finish==='roof'){
        bias+=grain*7+noise(x,y)*8-5-21*max(0,1-edge*2.7);
        if(B%2.1<.014)bias-=6;
      }
      if(nz<.1&&height<.35)value*=.78+height*.6;
      const k=i*4;
      data[k]=R*value+bias;data[k+1]=G*value+bias+shadow*3;data[k+2]=Bc*value+bias+shadow*9;
    });
  }
  ctx.putImageData(img,0,0);
  return true;
}
