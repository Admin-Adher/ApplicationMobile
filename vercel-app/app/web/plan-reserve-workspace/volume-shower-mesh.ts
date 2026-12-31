import {material} from './volume-furniture-materials';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

type RGB=[number,number,number];
type Vertex=Point&{z:number};
type V=[number,number,number];
type Tools={
  sine:number;unit:number;rise:number;blue:boolean;detail:boolean;
  quadAt:(ring:Point[],x:number,y:number)=>Point;
  subQuad:(ring:Point[],x:number,y:number,x1:number,y1:number)=>Point[];
  face:(p:Vertex[],color:RGB,shade:number,top:boolean)=>void;
  panel:(q:Point[],from:number,to:number,body:RGB,lid:RGB)=>void;
};
const cross=(a:V,b:V):V=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=([x,y,z]:V):V=>{const s=Math.hypot(x,y,z)||1;return [x/s,y/s,z/s];};

// AB follows the two wall plates. The printed round symbol locates the
// rain head. Finishes and vertical dimensions are illustrative only.
export function showerRenderer({sine,unit,rise,blue,detail,quadAt,subQuad,face,panel}:Tools){
  const span=(p:Point,q:Point)=>Math.hypot(p.x-q.x,(p.y-q.y)/sine);
  const chrome=material(blue?[159,183,224]:[165,184,190],'metal');
  const light=material(blue?[217,233,251]:[228,236,237],'metal');
  const shadow:RGB=blue?[69,104,161]:[71,95,104],joint:RGB=blue?[159,184,215]:[164,180,180];
  const m=Math.min(unit,.975/2.16);
  return function shower(q:Point[],floor?:Point[],backing?:[number,number],sharedFloor=false){
    const w=span(q[0],q[1]),h=span(q[0],q[3]),g=Math.min(w,h);
    if(!(g>.01&&sine>.001&&m>0&&Number.isFinite(w+h)))return;
    const fine=detail&&g>20;
    // Flush tile inside the verified room contour. No curb, invented
    // opening, drain position or extra glass across the entrance.
    // Do not cover the continuous room tile with an independent tray.
    // Keep the measured floor for positioning the vertical lining.
    if(!sharedFloor&&floor?.length===4&&floor.every(p=>Number.isFinite(p.x+p.y))){
      const a=span(floor[0],floor[1]),b=span(floor[0],floor[3]);
      const n=fine?Math.max(1,Math.min(8,Math.round(a/g))):1;
      const k=fine?Math.max(1,Math.min(8,Math.round(b/g))):1;
      panel(floor,0,.009*m,joint,joint);
      for(let i=0;i<n;i++)for(let j=0;j<k;j++){
        const d=(i*11+j*5)%7-3-(j===0||i===0?2:0);
        const tile=material(blue?[207+d,222+d,242+d]:[208+d,219+d,217+d],'ceramic');
        panel(subQuad(floor,(i+.006)/n,(j+.006)/k,(i+.994)/n,(j+.994)/k),.009*m,.012*m,joint,tile);
      }
    }
    // Show the measured tile face from inside and the fixture support
    // when viewing the cutaway from behind.
    const facing=q[3].y>q[0].y;
    const mount=(u:number,v:number,t:number,b:number,z:number,hi:number,c:RGB,lid:RGB)=>
      panel(subQuad(q,u,v*g/h,t,b*g/h),z*m,hi*m,c,lid);
    const satin:RGB=blue?[188,207,234]:[181,201,200];
    const trim:RGB=blue?[132,164,203]:[126,149,150];
    if(floor&&facing&&backing&&backing[0]>=-5&&backing[1]<=6&&backing[1]>backing[0]){
      const [l,r]=backing,n=Math.ceil((r-l)/1.14);
      mount(l,.001,r,.018,.012,2.13,trim,satin);
      for(let j=0;j<5;j++)for(let i=0;i<n;i++){
        const z=.018+j*.422,delta=((i*3+j*5)%8)+j*2;
        const tile=material(blue?satin:[177+delta,195+delta,195+delta],'stone');
        mount(l+(r-l)*(i+.005)/n,.017,l+(r-l)*(i+.995)/n,.036,z,z+.417,tile,satin);
      }
    }else{
      mount(.425,0,.575,.051,.01,1.94,chrome,light);
      mount(.465,.049,.535,.059,.03,1.925,light,chrome);
      mount(.18,.002,.82,.039,.974,1.105,satin,chrome);
    }
    const lift=([x,y,z]:V):Vertex=>{
      const p=quadAt(q,.5+x*g/w,y*g/h),up=z*m*rise;
      return {x:p.x,y:p.y-up,z:up};
    };
    // Sweep closed circular sections about a 3D axis. Each facet has
    // its own depth, including the underside of the neck and the hose.
    const tube=(p:V,q:V,r:number,metal:RGB,cap=metal,sides=fine?12:6,end=r)=>{
      const axis=norm([q[0]-p[0],q[1]-p[1],(q[2]-p[2])*2]);
      const a=norm(cross(axis,Math.abs(axis[2])>.94?[0,1,0]:[0,0,1])),b=cross(axis,a);
      const slice=(c:V,d:number,v:V)=>lift([c[0]+d*v[0],c[1]+d*v[1],c[2]+d*v[2]*.5]);
      const front:Vertex[]=[],back:Vertex[]=[],tones:number[]=[];
      for(let i=0;i<sides;i++){
        const t=i*Math.PI*2/sides,c=Math.cos(t),s=Math.sin(t);
        const v:V=[a[0]*c+b[0]*s,a[1]*c+b[1]*s,a[2]*c+b[2]*s];
        front.push(slice(q,end,v));back.push(slice(p,r,v));
        const l=-.54*v[0]-.32*v[1]+.78*v[2];
        tones.push(.89+.25*l+.30*Math.pow(Math.max(0,l),8));
      }
      face(back,metal,.82,false);
      for(let i=0;i<sides;i++){
        const j=(i+1)%sides;
        face([back[i],back[j],front[j],front[i]],metal,tones[i],true);
      }
      face(front,cap,1,true);
    };
    const upright=(x:number,y:number,z:number,t:number,r:number,c:RGB,lid=c,n=fine?16:8,end=r)=>
      tube([x,y,z],[x,y,t],r,c,lid,n,end);
    // Rosettes, two stubs, thermostatic bar, separate end controls.
    for(const sign of [-1,1]){
      const x=.22*sign;
      tube([x,.005,1.04],[x,.052,1.04],.097,shadow,light);
      tube([x,.045,1.04],[x,.196,1.04],.046,chrome);
      tube([.29*sign,.187,1.04],[.397*sign,.187,1.04],.065,chrome,light);
      if(fine){
        tube([x,.003,1.04],[x,.035,1.04],.102,chrome,light);
        tube([.302*sign,.187,1.04],[.32*sign,.187,1.04],.067,sign<0?[129,174,191]:[181,132,110]);
      }
    }
    tube([-.30,.187,1.04],[.30,.187,1.04],.068,chrome,light);
    const reach=h*.5/g;
    upright(0,.176,1.04,2.025,.029,chrome,light);
    tube([0,.006,1.80],[0,.176,1.80],.032,chrome);
    tube([0,.028,1.48],[0,.176,1.48],.025,chrome);
    const arc=fine?8:3;
    let last:V=[0,.176,2.02];
    for(let i=1;i<=arc;i++){
      const a=i/arc*Math.PI/2;
      const next:V=[0,.176+.15*(1-Math.cos(a)),2.02+.075*Math.sin(a)];
      tube(last,next,.029,chrome);last=next;
    }
    tube(last,[0,reach,2.095],.029,chrome,light);
    upright(0,reach,2.03,2.10,.033,chrome,light);
    const n=fine?36:12;
    upright(0,reach,1.984,1.994,.198,shadow,chrome,n,.223);
    upright(0,reach,1.994,2.014,.223,chrome,light,n);
    upright(0,reach,2.014,2.028,.208,light,chrome,n,.095);
    upright(0,reach,2.028,2.055,.052,shadow,light,n,.039);
    if(!fine)return;
    // Separate hand spray and a slack curved supply, kept within the
    // fitting's measured footprint in both mirrored orientations.
    tube([0,.081,1.48],[.30,.081,1.48],.024,chrome);
    tube([.30,.025,1.48],[.30,.136,1.48],.046,chrome);
    tube([.30,.15,1.39],[.30,.23,1.60],.034,chrome,light);
    tube([.30,.21,1.60],[.30,.28,1.65],.055,chrome,light,16,.095);
    tube([.30,.28,1.65],[.30,.295,1.66],.086,shadow,light,16);
    last=[.13,.185,1.022];
    for(let i=1;i<=24;i++){
      const t=i/24,s=1-t;
      const next:V=[.13*s*s*s-.15*s*s*t+1.23*s*t*t+.30*t*t*t,
        .185*s+.15*t+.15*Math.sin(t*Math.PI),1.022*s*s*s+1.21*s*s*t+1.32*s*t*t+1.39*t*t*t];
      tube(last,next,.014,chrome,light,6);last=next;
    }
  };
}
