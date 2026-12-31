import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {bedsideOutline,type ProjectedFloor} from './volume-geometry';
import {material} from './volume-furniture-materials';
import {defaultCeiling} from './volume-heights';

export function bedsideRise({rise,nominalRise,elevation,furnitureRise}:Pick<ProjectedFloor,'rise'|'nominalRise'|'elevation'|'furnitureRise'>){
  return Math.min(rise,(elevation?.nightstand??.54)*(furnitureRise??nominalRise??rise)/defaultCeiling);
}

type Color=[number,number,number];
type Unit={ring:Point[];drawer:number;span:number};
type Tools={
  sine:number;rise:number;top:number;blue:boolean;detail:boolean;
  width:number;height:number;stone:Color;
  quadAt:(ring:Point[],x:number,y:number)=>Point;
  panel:(q:Point[],from:number,to:number,body:Color,lid:Color)=>void;
};
const clamp=(v:number,l:number,r:number)=>Math.max(l,Math.min(v,r));

// Front edge first. A short pedestal printed within a long top locates
// the drawer bank. One outline drives the whole cabinet and its shadow.
export function bedsideUnits(bases:Point[][],tops:Point[][]=[]):Unit[]{
  const out:Unit[]=[];
  const selected=bases.map(q=>bedsideOutline(q,tops));
  for(const [i,base] of bases.entries()){
    if(base.length!==4)continue;
    const ring=selected[i];
    if(ring===base||selected.indexOf(ring)!==selected.lastIndexOf(ring)){
      out.push({ring:base.slice().reverse(),drawer:.5,span:1});
      continue;
    }
    const [a,b,,d]=ring;
    const u=b.x-a.x,v=b.y-a.y,x=d.x-a.x,y=d.y-a.y,det=u*y-v*x;
    if(!Number.isFinite(det)||Math.abs(det)<1e-8)continue;
    const ts=base.map(p=>((p.x-a.x)*y-(p.y-a.y)*x)/det);
    const l=Math.min(...ts),r=Math.max(...ts);
    out.push({ring,drawer:(l+r)/2,span:r-l});
  }
  return out;
}

// Dimensions in plan follow the symbol. Front subdivisions, the recessed
// plinth, hardware and finishes are illustrative, never inventory items.
export function bedsideRenderer({sine,rise,top,blue,detail,width,height,stone,quadAt,panel}:Tools){
  const tone=(c:Color,t:number):Color=>[c[0]*t,c[1]*t,c[2]*t];
  const walnut=material(blue?[129,155,201]:[156,107,73],'wood');
  const oak=material(blue?[170,193,227]:[201,153,110],'wood');
  const maple=material(blue?[191,210,239]:[225,182,134],'wood');
  const recess:Color=blue?[72,95,141]:[81,55,43];
  const brass=material(blue?[152,183,220]:[189,140,75],'metal');
  const glint:Color=blue?[230,239,254]:[255,226,161];
  const stoneEdge:Color=blue?[188,203,230]:[201,178,151];
  return function bedside({ring,drawer,span}:Unit){
    if(ring.length!==4||!ring.every(p=>Number.isFinite(p.x+p.y))||!(sine>0&&top>0&&rise>0)||
      ring.every(p=>p.x<0)||ring.every(p=>p.x>width)||ring.every(p=>p.y<0)||ring.every(p=>p.y>height+top*rise))return;
    const [a,b,,d]=ring;
    const length=Math.hypot(a.x-b.x,(a.y-b.y)/sine),depth=Math.hypot(a.x-d.x,(a.y-d.y)/sine);
    const ratio=length/depth;
    if(!(depth>.1&&length>.1&&Number.isFinite(ratio+drawer+span))||
      Math.abs((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x))<.01)return;
    // Work from the bed outwards in units of cabinet depth. Reflection
    // changes neither a module's width nor the front/back convention.
    const flip=drawer>.5,R=ratio;
    const point=(u:number,v:number)=>quadAt(ring,flip?1-u/R:u/R,v);
    const part=(q:Point[],z:number,h:number,c:Color,lid:Color)=>panel(q,top*z,top*h,c,lid);
    const box=(l:number,r:number,v:number,w:number,z:number,h:number,c:Color,lid:Color=c)=>{
      if(r<=l||w<=v||h<=z)return;
      part([point(l,v),point(r,v),point(r,w),point(l,w)],z,h,c,lid);
    };
    const fine=detail&&depth>18&&length>23,close=fine&&depth>57;
    const cap=(inset:number,front:number,z:number,h:number,body:Color,lid:Color)=>{
      const rad=Math.min(.085,R*.15),q=[point(inset,.998)];
      for(let j=0;j<=1;j++){
        const n=fine?5:1,cx=j?R-inset-rad:inset+rad;
        for(let i=0;i<=n;i++){
          const ang=Math.PI*(1+(j+i/n)*.5);
          q.push(point(cx+rad*Math.cos(ang),front+rad+rad*Math.sin(ang)));
        }
      }
      q.push(point(R-inset,.998));
      part(q,z,h,body,lid);
    };
    const edge=Math.min(.045,.07*R),gap=Math.min(.013,.025*R);
    const bank=span<1&&R>=2.12?clamp(R*(Math.min(drawer,1-drawer)+span*.5)+.07,1.05,Math.min(1.63,R-.87)):R;
    // Shadow gap under an overhanging carcass, two end cheeks and a
    // closed back. The open bay below has real depth from every angle.
    box(edge*1.9,R-edge*1.9,.215,.96,0,.117,recess,walnut);
    box(edge*.44,R-edge*.44,.083,.987,.116,.169,walnut,oak);
    box(edge*.44,R-edge*.44,.94,.987,.16,.926,walnut,recess);
    for(const l of [.45*edge,R-1.42*edge])box(l,l+edge*.97,.078,.97,.16,.93,oak,maple);
    box(edge*.44,R-edge*.44,.071,.988,.901,.932,walnut,recess);
    const start=edge*1.42,end=R-start;
    function pull(l:number,r:number,z:number){
      const size=Math.min(.33,(r-l)*.46),x=(l+r)/2;
      if(fine){
        for(const t of [-1,1]){
          const m=x+t*size*.38;
          box(m-size*.055,m+size*.055,.022,.069,z-.016,z+.016,brass,glint);
        }
      }
      box(x-size*.5,x+size*.5,.005,.033,z-.014,z+.011,blue?recess:[111,73,37],glint);
      if(close)box(x-size*.49,x+size*.49,.004,.015,z-.007,z+.007,brass,glint);
    }
    // A real reveal surrounds each drawer. The fronts are set forward
    // of the rails; their edges catch light at oblique viewing angles.
    const drawerEnd=bank===R?end:bank-.021;
    box(start,drawerEnd,.117,.95,.16,.908,recess,recess);
    for(const [i,[z,h]] of [[.18,.531],[.552,.889]].entries()){
      const l=start+gap,r=drawerEnd-gap;
      box(l,r,.068,.134,z,h,walnut,maple);
      box(l+gap*.5,r-gap*.5,.056,.076,z+.012,h-.012,i?maple:oak,maple);
      pull(l,r,(z+h)*.5+.03);
    }
    if(bank<R){
      const partition=(x:number)=>box(x-.022,x+.022,.079,.962,.16,.922,oak,maple);
      partition(bank);
      const extra=end-bank;
      const niche=extra>1.92?bank+Math.min(1.22,extra*.39):bank;
      if(niche>bank){
        // Recessed book niche with a back, a shelf, and a visible soffit.
        partition(niche);
        box(bank+.022,niche-.022,.875,.948,.169,.901,recess,recess);
        box(bank+.022,niche-.022,.124,.89,.169,.19,walnut,tone(oak,.78));
        box(bank+.022,niche-.022,.125,.887,.505,.547,oak,tone(oak,.76));
      }
      const left=niche+.022,doors=clamp(Math.round((end-left)/1.07),1,4);
      const wide=(end-left)/doors;
      box(left,end,.119,.95,.164,.91,recess);
      for(let i=0;i<doors;i++){
        const l=left+i*wide+gap,r=l+wide-2*gap;
        box(l,r,.075,.132,.179,.889,walnut,maple);
        if(fine){
          const n=clamp(Math.round((r-l)/.064),5,24);
          for(let j=0;j<n;j++){
            const pitch=(r-l)/n,x=l+j*pitch;
            const face=tone(oak,.96+.045*Math.cos(4*j+i));
            box(x+.09*pitch,x+.91*pitch,.061,.084,.184,.884,face,maple);
            if(close)box(x+.23*pitch,x+.74*pitch,.056,.063,.19,.88,tone(face,1.045),maple);
          }
        }else box(l,r,.067,.08,.19,.873,oak,maple);
        const x=i%2?r-.082:l+.082;
        box(x-.011,x+.011,.018,.078,.449,.665,brass,glint);
        box(x-.018,x+.018,.009,.039,.423,.692,brass,glint);
      }
    }
    // A narrow brass fillet sits under the eased limestone edge.
    cap(edge*.42,.056,.928,.944,brass,glint);
    cap(0,0,.944,.991,stoneEdge,stone);
    cap(fine?edge*.21:0,fine?.01:0,.991,fine&&bank>.63?.996:1,blue?[224,236,255]:[247,232,208],stone);
    // A flush, lined inset above the drawers reads from above too.
    // Its rim stays within the top and the prescribed height.
    if(fine&&bank>.63){
      const center=bank*.5,half=Math.min(.48,bank*.35);
      const inlay=(margin:number,z:number,h:number,body:Color,lid:Color)=>{
        const q:Point[]=[];
        for(let i=0;i<4;i++){
          const x=center+(i===0||i===3?-1:1)*(half-.065);
          const y=i<2?.285:.685;
          for(let k=0;k<=4;k++){
            const t=(i+2+k/4)*Math.PI/2;
            q.push(point(x+(.065-margin)*Math.cos(t),y+(.065-margin)*Math.sin(t)));
          }
        }
        part(q,z,h,body,lid);
      };
      inlay(0,.996,.997,walnut,walnut);
      inlay(.012,.997,.998,brass,glint);
      inlay(.026,.998,.999,walnut,walnut);
      inlay(.045,.999,1,oak,material(blue?[160,184,222]:[186,142,103],'leather'));
    }
  };
}
