import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {surfaceTile} from './volume-furniture-materials';

type RGB=[number,number,number];
type Vertex={x:number;y:number;z:number;u:number;v:number;light:number};
type Tools={
  width:number;height:number;rise:number;nominalRise:number;tilt:number;blue:boolean;detail:boolean;
  levels?:{headboard:number;headboardBase:number};
  rgba:Uint8ClampedArray;depth:Float32Array;
};
const natural:RGB[]=[
  [115,82,60],[178,146,118],[211,184,158],[247,243,235],[235,225,209],
  [255,254,249],[96,143,141],[213,178,121],[132,168,162],[164,120,83]
];
const blueprint:RGB[]=[
  [78,110,162],[142,166,200],[176,201,228],[227,238,254],[198,216,240],
  [243,248,255],[86,132,191],[204,225,254],[135,170,213],[109,144,191]
];
const wave=(x:number)=>Math.sin(Math.PI*x);
const gauss=(x:number)=>Math.exp(-x*x);
const clamp=(t:number,a=0,b=1)=>Math.min(b,Math.max(a,t));
const point=(x:number,y:number,z:number,light=1,u=x,v=y):Vertex=>({x,y,z,light,u,v});
type Quilt={vertices:Vertex[];cols:number;rows:number;skin:number;board:boolean};
const patterns=new Map<number,Quilt[]>();

// Only the unit-space stitches and folds are shared. Neither room geometry
// nor a projected pixel enters this bounded cache (two widths, three LODs).
function tailor(single:boolean,lod:number){
  const key=lod*2+Number(single),cached=patterns.get(key);
  if(cached)return cached;
  const patches:Quilt[]=[];
  const samples=[10,24,56][lod];
  function patch(cols:number,rows:number,skin:number,fn:(u:number,v:number)=>Vertex,board=false,smooth=true){
    const vertices:Vertex[]=[];
    for(let j=0;j<=rows;j++)for(let i=0;i<=cols;i++)vertices.push(fn(i/cols,j/rows));
    if(smooth){
      // Soft overhead key and diffuse fill. Interpolate the normals' light
      // between stitches, so the loft stays smooth even in a close view.
      for(let j=0;j<=rows;j++)for(let i=0;i<=cols;i++){
        const k=j*(cols+1)+i;
        const a=vertices[i?k-1:k],b=vertices[i<cols?k+1:k];
        const c=vertices[j?k-cols-1:k],d=vertices[j<rows?k+cols+1:k];
        const x=b.x-a.x,y=b.y-a.y,z=b.z-a.z,dx=d.x-c.x,dy=d.y-c.y,dz=d.z-c.z;
        const nx=y*dz-z*dy,ny=z*dx-x*dz,nz=x*dy-y*dx;
        const n=Math.max(.000000001,Math.hypot(nx,ny,nz));
        vertices[k].light*=.65+(.36*nz-.19*nx-.13*ny)/n;
      }
    }
    patches.push({vertices,cols,rows,skin,board});
  }
  // Upholstered plinths with soft corners, rolled welts and closed tops.
  function padded(x:number,y:number,w:number,h:number,bottom:number,top:number,r:number,skin:number,board=false){
    const n=lod?4:1,bevel=Math.min(r*.52,(top-bottom)*.16);
    const rim=(u:number,inset:number,z:number,l:number)=>{
      const s=Math.round(u*4*(n+1)),i=Math.floor(s/(n+1))%4;
      const t=Math.PI*.5*(i+2+s%(n+1)/n),rad=r-inset;
      const px=x+(i===0||i===3?r:w-r)+Math.cos(t)*rad;
      const py=y+(i<2?r:h-r)+Math.sin(t)*rad;
      return point(px,py,z,l,u*2*(w+h),z);
    };
    const bands=lod?[[bottom,.69],[bottom+bevel,.84],[bottom+2*bevel,.88],[top-2*bevel,.94],[top-bevel,.74],[top-.7*bevel,.98],[top,1]]:
      [[bottom,.78],[top-bevel,.88],[top,1]];
    patch(4*(n+1),bands.length-1,skin,(u,v)=>{
      const [z,l]=bands[Math.round(v*(bands.length-1))];
      const p=rim(u,v===1||v===0?bevel:0,z,l);
      p.light*=.98-.12*(p.x-x)/w;
      return p;
    },board,false);
    patch(4*(n+1),1,skin,(u,v)=>{
      const p=rim(u,bevel,top,1);
      return point(v?p.x:x+w/2,v?p.y:y+h/2,top);
    },board,false);
  }
  padded(.081,.095,.838,.882,0,.037,.021,0);
  padded(.029,.053,.942,.931,.032,.136,.036,1);
  padded(.034,.052,.932,.919,.137,.221,.042,3);
  padded(.002,.001,.996,.041,0,1,.012,9,true);
  // Padded headboard channels are attached to the measured backing.
  const channels=single?3:5;
  for(let k=0;k<channels;k++){
    const start=.017+k*.966/channels,span=.966/channels-.004;
    patch(lod?10:4,lod?7:3,2,(u,v)=>{
      const bulge=wave(u)**.46*wave(v)**.38;
      return point(start+span*u,.041+.016*bulge,.02+.958*v,.74+.21*bulge-.10*u,u*span,v*.35);
    },true,false);
  }
  // The fitted sheet darkens only under the pillows and the turned hem.
  patch(samples,Math.ceil(samples*.36),3,(u,v)=>{
    const x=.048+.904*u,y=.056+.313*v;
    const px=single?(x-.5)/.37:(Math.abs(x-.5)-.227)/.226;
    const shadow=clamp(1.34-px**6-((y-.177)/.124)**6);
    return point(x,y,.224+.001*wave(26*u+v),.99-.28*shadow-.14*gauss((y-.307)/.032));
  });
  const pillow=(cx:number,cy:number,w:number,h:number,base:number,loft:number,color:number,lean:number)=>{
    const n=lod===2?40:lod===1?18:8;
    const shape=(u:number,v:number,under=false)=>{
      const a=-Math.cos(Math.PI*u),b=-Math.cos(Math.PI*v);
      const s=Math.max(0,wave(u)*wave(v)),lip=Math.min(u,v,1-u,1-v);
      const x=w*.5*a*(1-.042*b**6),y=h*.5*b*(1-.105*a**6);
      const crease=wave(a*7+b*1.6+cx)*gauss((Math.abs(b)-.81)/.16)+wave(b*6-a*2)*gauss((Math.abs(a)-.86)/.13);
      const bulge=under?-.24*s:Math.pow(s,.58)*(1-.13*gauss(3*a)*gauss(2*b)+.068*crease);
      const variation=.95+.029*crease+.028*wave(2*a-b)+.028*wave(3*b+.7*a);
      const seam=lip<.035?.75:lip<.072?1.04:lip<.102?.89:1;
      const z=base+loft*(.23+.77*bulge-.028*b+.015*wave(a*4+b*2));
      return point(cx+x-y*lean,cy+y+x*lean,z,under?.66:seam*variation,u*(color===8?.348:w),v*h);
    };
    patch(n,n,color,shape);
    patch(n/2,n/2,color,(u,v)=>shape(u,v,true),false,false);
  };
  if(single)pillow(.5,.168,.744,.204,.221,.074,5,-.025);
  else{
    pillow(.273,.166,.448,.199,.221,.074,5,-.026);
    pillow(.727,.169,.448,.205,.221,.074,5,.021);
  }

  // The same relief field is used by the cover, return and woven throw.
  // Uneven folds run over the side of the mattress down to the hem.
  const blanket=(u:number,v:number,kind:number)=>{
    const a=2*u-1,edge=Math.abs(a),side=clamp((edge-.852)/.148);
    const x=.5+.458*clamp(a/.852,-1,1)+Math.sign(a)*(.031+kind*.002)*wave(.5*side);
    const y0=.304+.004*wave(3*x)+.003*wave(7*x+.5);
    let y=y0+(.948-y0)*Math.min(1,v/.87);
    const foot=kind?0:clamp((v-.87)/.13);
    if(!kind)y+=.046*wave(.5*foot);
    if(kind===1)y=y0-.018+.103*v+.0015*wave(a*6+v);
    if(kind===2)y=.744+.155*v+.004*wave(2*x+1.3)+.002*wave(7*x+v);
    const f0=wave(7*x+2.7*y+.5*wave(4*y))+.47*wave(15*x-3*y)+.22*wave(28*x+4*y);
    const f1=wave(17*x+1.5*wave(1.7*y))*gauss((y-.37)/.12)+wave(15*y+2*x)*edge**5;
    const folds=.0036*f0+.0024*f1+.005*gauss((x+.48*y-.95)/.07)-.004*gauss((x+.48*y-.906)/.032);
    const roll=1-Math.cos(side*Math.PI*.5),drop=1-Math.cos(foot*Math.PI*.5);
    let z=.248+.009*wave(x)+folds-.118*Math.max(roll,drop)-.016*Math.min(roll,drop);
    let light=.987-.15*gauss((y-y0-.087)/.02)-.14*gauss((y-.752)/.016)-.10*gauss((y-.903)/.018);
    if(kind===1){
      z+=.018+.01*wave(v)**.45+.001*wave(13*u+v);
      light=v<.08||v>.89?.89:1;
    }else if(kind===2){
      z+=.009+.003*wave(v*3+.4*x);
      light=.97+.06*wave(16*x+y)-.09*edge**7;
    }
    const hem=kind?Math.min(v,1-v):1-v;
    if(hem<.02)light*=.90;
    return point(x,y,z,light,u,kind===2?v*.165:y+.115*drop);
  };
  patch(samples,Math.max(14,samples),4,(u,v)=>blanket(u,v,0));
  patch(samples,lod?14:6,5,(u,v)=>blanket(u,v,1));
  patch(samples,lod?16:6,6,(u,v)=>blanket(u,v,2));
  // A small woven bolster sits in front of the sleeping pillows.
  pillow(.5,.272,single?.475:.348,.112,.241,.067,8,-.012);
  patterns.set(key,patches);
  return patches;
}

export function bedRenderer({width,height,rgba,depth,tilt,levels,detail,rise,nominalRise,blue}:Tools){
  const sine=Math.sin(tilt),cosine=Math.cos(tilt),palette=blue?blueprint:natural;
  let cloth:Int8Array|undefined,grain:Int8Array|undefined,intensity=0;
  // Scan-convert directly into the scene depth buffer. Interpolate fabric
  // coordinates in object space so the nap never slides when orbiting.
  function triangle(a:Vertex,b:Vertex,c:Vertex,skin:number){
    if(a.y>b.y){const t=a;a=b;b=t;}
    if(b.y>c.y){const t=c;c=b;b=t;}
    if(a.y>b.y){const t=a;a=b;b=t;}
    const lo=Math.max(0,Math.ceil(a.y-.5)),hi=Math.min(height,Math.ceil(c.y-.5));
    if(lo>=hi||c.y<=a.y)return;
    const texture=intensity>0?(skin===9||skin===0?grain:cloth):undefined;
    const factor=skin===6||skin===8||skin===1||skin===2?1.35:skin===5?.49:.76;
    for(let y=lo;y<hi;y++){
      const p=y+.5<b.y?a:b,q=p===a?b:c;
      const t=(y+.5-a.y)/(c.y-a.y),s=(y+.5-p.y)/(q.y-p.y);
      const x0=a.x+(c.x-a.x)*t,x1=p.x+(q.x-p.x)*s;
      const start=Math.max(0,Math.ceil(Math.min(x0,x1)-.5)),end=Math.min(width,Math.ceil(Math.max(x0,x1)-.5));
      if(start>=end)continue;
      const inv=1/(x1-x0),offset=start+.5-x0;
      let z=a.z+(c.z-a.z)*t,l=a.light+(c.light-a.light)*t;
      let u=a.u+(c.u-a.u)*t,v=a.v+(c.v-a.v)*t;
      const dz=(p.z+(q.z-p.z)*s-z)*inv,dl=(p.light+(q.light-p.light)*s-l)*inv;
      const du=(p.u+(q.u-p.u)*s-u)*inv,dv=(p.v+(q.v-p.v)*s-v)*inv;
      z+=offset*dz;l+=offset*dl;u+=offset*du;v+=offset*dv;
      for(let x=start;x<end;x++,z+=dz,l+=dl,u+=du,v+=dv){
        const index=y*width+x;
        if(depth[index]>z+.0001)continue;
        depth[index]=z;
        const k=index*4;
        let light=l,color=palette[skin];
        if(texture){
          const i=Math.floor(u*636),j=Math.floor(v*636);
          light+=texture[((j&255)<<8)+(i&255)]*intensity*factor;
          if(skin===6||skin===8){
            const h=skin===6?Math.min(v,.165-v):Math.min(u,.348-u);
            if(h>.012&&h<.018||h>.025&&h<.028)color=palette[7];
            else if(skin===6&&h>.032){
              const thread=((i+j)&31)<3||((i-j)&31)<3;
              if(thread)light+=.105;
            }
          }
        }
        rgba[k]=color[0]*light;rgba[k+1]=color[1]*light;rgba[k+2]=color[2]*light;rgba[k+3]=255;
      }
    }
  }
  const screen:Vertex[]=[];
  return function bed(r:Point[],fitted=false){
    if(r.length!==4||!r.every(p=>Number.isFinite(p.x+p.y))||!(sine>0&&rise>0&&nominalRise>0)||
       r.every(p=>p.x<0)||r.every(p=>p.x>width)||r.every(p=>p.y<0)||r.every(p=>p.y>height+rise))return;
    const [a,b,,d]=r,ux=b.x-a.x,uy=b.y-a.y,vx=d.x-a.x,vy=d.y-a.y;
    const span=Math.hypot(ux,uy/sine),length=Math.hypot(vx,vy/sine);
    if(!(length>1&&span>1&&Math.abs(ux*vy-uy*vx)>.001))return;
    const reference=levels?nominalRise:Math.min(rise,nominalRise);
    const h=clamp(length*cosine/reference,.46,1.15)*reference;
    const body=levels?Math.min(levels.headboard*rise/.31,h):h;
    const head=levels?levels.headboard*rise:.416*h;
    const bottom=levels?levels.headboardBase*rise:0;
    const size=Math.max(length,span);
    const lod=!detail||size<94?0:size<260?1:2;
    intensity=detail?clamp((size-68)/380)/250:0;
    if(intensity>0&&detail){cloth=surfaceTile('fabric');grain=surfaceTile('wood');}
    for(const {cols,rows,vertices,skin,board} of tailor(span/length<.72,lod)){
      if(fitted&&board)continue;
      const dz=board?head-bottom:body,z0=board?bottom:0;
      for(let k=0;k<vertices.length;k++){
        const s=vertices[k],p=screen[k]??=point(0,0,0);
        p.z=z0+s.z*dz;
        const y=fitted?Math.max(0,(s.y-.052)/.948):s.y;
        p.x=a.x+ux*s.x+vx*y;
        p.y=a.y+uy*s.x+vy*y-p.z;
        p.u=s.u;p.v=s.v;p.light=s.light;
      }
      for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
        const k=j*(cols+1)+i,l=k+cols+1;
        triangle(screen[k],screen[k+1],screen[l],skin);
        triangle(screen[l],screen[k+1],screen[l+1],skin);
      }
    }
  };
}
