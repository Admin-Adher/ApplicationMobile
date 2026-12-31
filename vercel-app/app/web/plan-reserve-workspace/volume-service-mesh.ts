import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { ProjectedFloor } from './volume-geometry';

type Fitting=NonNullable<ProjectedFloor['fittings']>[number];
type RGB=[number,number,number];
type Tools={
  width:number; height:number; rise:number; sine:number; unit:number; blue:boolean; detail:boolean;
  quadAt:(ring:Point[],x:number,y:number)=>Point;
  subQuad:(ring:Point[],x:number,y:number,x1:number,y1:number)=>Point[];
  panel:(ring:Point[],base:number,top:number,body:RGB,lid:RGB)=>void;
  strip:(a:Point,b:Point,gauge:number,base:number,top:number,body:RGB,lid:RGB,extend?:number)=>void;
  serviceModule:(ring:Point[],shelf:boolean)=>void;
};

const distance=(a:Point,b:Point,sine:number)=>Math.hypot(b.x-a.x,(b.y-a.y)/sine);

// Wall strokes have an illustrative thickness. Keep the hardware visible
// on the room side of a parallel stroke. Never move a fitting outside its
// printed outline or change the shared datum of a counter and its screen.
export function fittingAtWall(f:Fitting,walls:readonly {a:Point;b:Point}[],sine:number,gauge:number):Fitting{
  if(!['rack','sink','stand','desk','cart','vanityDouble','vanitySingle','vanityRight','shower'].includes(f.kind)||f.ring.length!==4)return f;
  const [a,b,,d]=f.ring,w=distance(a,b,sine),h=distance(a,d,sine),r=gauge*.5;
  if(!(w>.01&&h>.01))return f;
  const ux=(b.x-a.x)/w,uy=(b.y-a.y)/(sine*w),vx=(d.x-a.x)/h,vy=(d.y-a.y)/(sine*h);
  let l=0,t=0,right=w,bottom=h;
  for(const wall of walls){
    const dx=wall.a.x-a.x,dy=(wall.a.y-a.y)/sine,ex=wall.b.x-a.x,ey=(wall.b.y-a.y)/sine;
    const x=dx*ux+dy*uy,y=dx*vx+dy*vy,u=ex*ux+ey*uy,v=ex*vx+ey*vy;
    if(Math.abs(y-v)<.001&&Math.min(w,Math.max(x,u))-Math.max(0,Math.min(x,u))>w*.5){
      if(y<=0)t=Math.max(t,y+r);
      if(y>=h)bottom=Math.min(bottom,y-r);
    }
    if(Math.abs(x-u)<.001&&Math.min(h,Math.max(y,v))-Math.max(0,Math.min(y,v))>h*.5){
      if(x<=0)l=Math.max(l,x+r);
      if(x>=w)right=Math.min(right,x-r);
    }
  }
  if((!l&&!t&&right===w&&bottom===h)||right-l<w*.76||bottom-t<h*.76)return f;
  const p=(x:number,y:number)=>({x:a.x+x*ux+y*vx,y:a.y+sine*(x*uy+y*vy)});
  return {...f,ring:[p(l,t),p(right,t),p(right,bottom),p(l,bottom)]};
}

// Undo only the camera's foreshortening. The first, second and last
// corners of the measured L define a local frame in either orientation.
function conveyorFrame(q:Point[],sine:number){
  if(q.length!==6)return;
  const [a,b,c,,e,f]=q;
  const w=distance(a,b,sine),h=distance(a,f,sine);
  const x=distance(e,f,sine),y=distance(b,c,sine),g=Math.min(x,y);
  if(!(g>.01&&w>x+y*.5&&h>y+x*.5))return;
  const at=(u:number,v:number)=>({
    x:a.x+(b.x-a.x)*u/w+(f.x-a.x)*v/h,
    y:a.y+(b.y-a.y)*u/w+(f.y-a.y)*v/h,
  });
  const ends={right:w-y*.5,bottom:h-x*.5};
  const supports=[[x*.5,y*.5]];
  for(const horizontal of [true,false]){
    const first=horizontal?x*.5:y*.5,last=horizontal?ends.right:ends.bottom;
    const steps=Math.max(1,Math.min(10,Math.round((last-first)/(g*1.35))));
    for(let i=1;i<=steps;i++){
      const d=first+(last-first)*i/steps;
      supports.push(horizontal?[d,y*.5]:[x*.5,d]);
    }
  }
  const pad=(u:number,v:number,r:number)=>[at(u-r,v-r),at(u+r,v-r),at(u+r,v+r),at(u-r,v+r)];
  return {at,pad,supports,x,y,g,...ends};
}

// The loop has no slab filling its inside corner. A monitor already rests
// on a worktop and a floor grate casts no raised shadow.
export function fittingContacts(f:Fitting,sine:number,sub:Tools['subQuad']):Point[][]{
  const {kind,ring:q}=f;
  if(kind==='conveyor'){
    const c=conveyorFrame(q,sine);
    return c?c.supports.map(([x,y])=>c.pad(x,y,c.g*.11)):[];
  }
  if(q.length!==4||kind==='monitor'||kind==='drain'||kind==='shower')return [];
  if(kind==='stand')return [.03,.89].map(v=>sub(q,.05,v,.95,v+.08));
  const feet=(r:Point[],x:number,y:number,rad:number)=>[x,1-x].flatMap(u=>
    [y,1-y].map(v=>sub(r,u-rad,v-rad,u+rad,v+rad)));
  if(kind==='desk')return [...feet(sub(q,0,0,1,.56),.064,.08,.037),
    ...feet(sub(q,.31,.59,.69,1),.19,.18,.064)];
  if(kind==='chair')return feet(q,.19,.18,.064);
  if(kind==='worktop'||kind==='sink')return feet(q,.064,.08,.038);
  if(kind==='rack')return feet(q,.04,.04,.039);
  if(kind==='press')return [sub(q,.19,.17,.81,.82)];
  return [sub(q,.08,.08,.92,.92)];
}

// Only printed footprints are measured. Heights and material finishes are
// illustrative, with one common datum for each work surface and its screen.
export function fittingRenderer({width,height,rise,sine,unit,blue,detail,
    panel,strip,quadAt,subQuad,serviceModule}:Tools){
  const m=Math.min(unit,.97/2.06), work=.88;
  const dark:RGB=blue?[56,82,123]:[56,73,84],steel:RGB=blue?[137,167,211]:[143,161,171];
  const silver:RGB=blue?[210,224,247]:[213,223,227],rim:RGB=blue?[225,237,254]:[237,242,241];
  const track:RGB=blue?[50,106,161]:[38,105,107],glint:RGB=blue?[123,188,237]:[117,194,183];
  const slate:RGB=blue?[99,141,197]:[91,145,164],sky:RGB=blue?[168,203,243]:[166,210,220];
  const ink:RGB=blue?[67,97,145]:[44,89,138],fabric:RGB=blue?[132,158,208]:[106,108,139];
  const wood:RGB=blue?[156,176,208]:[177,137,99],oak:RGB=blue?[209,224,246]:[226,200,163];
  const copper:RGB=blue?[109,134,173]:[185,126,78],linen:RGB=blue?[208,226,250]:[251,222,174];
  const solid=(r:Point[],z:number,t:number,body:RGB,lid=body)=>panel(r,z*m,t*m,body,lid);
  const bar=(a:Point,b:Point,g:number,z:number,t:number,body:RGB,lid=body)=>
    strip(a,b,g,z*m,t*m,body,lid,g*.09);
  function conveyor(q:Point[]){
    const c=conveyorFrame(q,sine);
    if(!c)return;
    const {at,pad,supports,x,y,g,right,bottom}=c;
    const fine=detail&&g>20;
    const d=g*.085,turn=g*.51,points:Point[]=[];
    for(const [i,[u,v]] of supports.entries()){
      solid(pad(u,v,.10*g),0,.045,steel,silver);
      solid(pad(u,v,.045*g),.045,1.9,track,steel);
      if(i===0){
        const outer=turn-(turn-d)*Math.SQRT1_2,inner=d*(1.7*Math.SQRT1_2-.7);
        bar(at(outer,outer),at(u,v),g*.075,1.81,1.87,track,steel);
        bar(at(u,v),at(x-inner,y-inner),g*.075,1.81,1.87,track,steel);
      }else if(v===y*.5)bar(at(u,d),at(u,y-d),g*.065,1.81,1.87,track,steel);
      else bar(at(d,v),at(x-d,v),g*.065,1.81,1.87,track,steel);
    }
    // Closed rail centreline. Join both runs with proper semicircles and
    // tangent quarter-bends instead of extruding a convex cover over the L.
    const arc=(u:number,v:number,r:number,start:number,sweep:number)=>{
      const count=Math.abs(sweep)*(fine?10:4);
      for(let i=0;i<=count;i++){
        const angle=(start+sweep*i/count)*Math.PI/2;
        points.push(at(u+r*Math.cos(angle),v+r*Math.sin(angle)));
      }
    };
    arc(right,y*.5,y*.5-d,-1,2);
    arc(x+.7*d,y+.7*d,1.7*d,-1,-1);
    arc(x*.5,bottom,x*.5-d,0,2);
    arc(turn,turn,turn-d,2,1);
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[(i+1)%points.length];
      bar(a,b,g*.104,1.865,2.025,track,glint);
      if(fine){
        bar(a,b,g*.042,2.025,2.043,track,track);
        // Evenly spaced carrier clips along the straight lengths only.
        const count=Math.min(32,Math.floor(distance(a,b,sine)/(g*.19)));
        const along=(f:number)=>({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f});
        for(let j=0;j<count;j++)
          bar(along((j+.42)/count),along((j+.58)/count),g*.065,1.79,1.87,dark,steel);
      }
    }
    for(const [u,v] of [[right,y*.5],[x*.5,bottom]]){
      solid(pad(u,v,g*.115),1.85,1.96,track,glint);
      solid(pad(u,v,g*.057),1.96,1.99,steel,silver);
    }
  }

  return function fitting(kind:Fitting['kind'],q:Point[]){
    if(q.length!==(kind==='conveyor'?6:4)||q.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y))||
       q.every(p=>p.x<0)||q.every(p=>p.x>width)||q.every(p=>p.y<0)||q.every(p=>p.y>height+rise))return;
    if(kind==='conveyor')return conveyor(q);
    const w=distance(q[0],q[1],sine),h=distance(q[0],q[3],sine),g=Math.min(w,h);
    if(!(g>.01))return;
    if(kind==='machine')return serviceModule(q,false);
    // Keep the front along the measured bottom edge. Only an elongated
    // press or drain can swap axes, and only in the untilted drawing.
    if((kind==='press'&&w>h*1.01)||(kind==='drain'&&h>w*1.01))q=[q[1],q[2],q[3],q[0]];
    const fine=detail&&g>12;
    const at=(u:number,v:number)=>quadAt(q,u,v);
    const box=(x:number,y:number,u:number,v:number,z:number,t:number,body:RGB,lid=body)=>
      solid(subQuad(q,x,y,u,v),z,t,body,lid);
    const legs=(top:number,depth=1)=>{
      const dx=.033*g/w,dy=.033*g/h;
      for(const x of [.064,.936])for(const y of [.08*depth,.92*depth])
        box(x-dx,y-dy,x+dx,y+dy,0,top,steel,silver);
    };
    if(kind==='shower'){
      // The visible grouping spans the two supply plates and the round
      // overhead symbol. It provides no evidence of a tray or glass screen.
      const radius=.20*g,n=fine?32:12;
      const disk=(r:number,z:number,t:number,body:RGB,lid:RGB)=>{
        solid(Array.from({length:n},(_,i)=>{
          const a=Math.PI*2*i/n;
          return at(.5+r*Math.cos(a)/w,.5+r*Math.sin(a)/h);
        }),z,t,body,lid);
      };
      for(const x of [.28,.72]){
        box(x-.06,.005,x+.06,.045,1.02,1.13,steel,silver);
        box(x-.038,.04,x+.038,.084,1.04,1.11,dark,steel);
      }
      bar(at(.26,.08),at(.74,.08),g*.065,1.04,1.12,steel,silver);
      bar(at(.49,.08),at(.51,.08),g*.046,1.11,2.06,steel,silver);
      bar(at(.50,.08),at(.50,.50),g*.046,2.02,2.06,steel,silver);
      disk(radius,1.965,2.005,dark,steel);
      disk(.92*radius,2.005,2.013,steel,silver);
      disk(.22*radius,2.013,2.04,dark,steel);
      return;
    }
    if(kind==='rack'){
      const dx=.038*g/w,dy=.038*g/h;
      for(const x of [dx*1.25,1-dx*1.25])for(const y of [dy*1.25,1-dy*1.25])
        box(x-dx,y-dy,x+dx,y+dy,0,1.76,dark,silver);
      for(const z of [.12,.64,1.16,1.68])box(0,0,1,1,z,z+.045,steel,silver);
      return;
    }
    const screen=(r:Point[],base:number)=>{
      const block=(x:number,y:number,u:number,v:number,z:number,t:number,color:RGB,lid=color)=>
        solid(subQuad(r,x,y,u,v),base+z,base+t,color,lid);
      block(.29,.12,.71,.75,0,.024,dark,steel);
      block(.46,.29,.54,.48,.024,.21,dark,steel);
      block(.03,.31,.97,.45,.115,.475,dark,steel);
      block(.071,.45,.929,.463,.143,.452,ink);
    };
    const chair=(r:Point[])=>{
      const part=(x:number,y:number,u:number,v:number,z:number,t:number,color:RGB,lid=color)=>
        solid(subQuad(r,x,y,u,v),z,t,color,lid);
      for(const x of [.16,.77])for(const y of [.14,.78])part(x,y,x+.07,y+.07,0,.43,dark);
      part(.06,.05,.94,.87,.41,.485,dark,fabric);
      for(const x of [.15,.78])part(x,.81,x+.07,.9,.45,.83,dark);
      const back=(u:number)=>quadAt(r,.03+.94*u,.93-.14*(2*u-1)**2);
      const size=distance(r[0],r[3],sine)*.107;
      const n=fine?6:3;
      for(let i=0;i<n;i++)bar(back(i/n),back((i+1)/n),size,.60,.92,fabric,steel);
    };
    if(kind==='chair'||kind==='diningChair')return chair(q);
    if(kind==='diningRound'||kind==='roundStand'){
      const top=kind==='roundStand'?.51:.75;
      const disk=(r:number,z:number,t:number,body:RGB,lid:RGB)=>{
        const n=fine?24:12;
        solid(Array.from({length:n},(_,i)=>at(.5+r*Math.cos(i*Math.PI*2/n),.5+r*Math.sin(i*Math.PI*2/n))),z,t,body,lid);
      };
      disk(.24,0,.04,dark,steel);
      disk(.064,.04,top-.05,steel,silver);
      disk(.5,top-.05,top,wood,oak);
      return;
    }
    if(kind==='diningSquare'||kind==='diningRect'){
      legs(.7);
      box(0,0,1,1,.7,.75,wood,oak);
      return;
    }
    if(kind==='bedStand'){
      box(.05,.05,.95,.95,0,.09,dark);
      box(.015,.015,.985,.985,.09,.49,wood);
      box(0,0,1,1,.49,.53,wood,oak);
      box(.38,.96,.62,1,.34,.365,copper);
      return;
    }
    if(kind==='paddedSeat'){
      legs(.28);
      box(.03,0,.97,.99,.28,.375,wood,oak);
      box(.06,.015,.94,.75,.375,.49,linen);
      box(.06,.76,.94,.97,.375,.86,fabric,linen);
      for(const x of [.01,.88])box(x,.41,x+.11,.98,.37,.62,fabric);
      return;
    }
    if(kind==='deckSeat'||kind==='deckChair'){
      legs(.34);
      box(0,0,1,1,.32,.38,wood,oak);
      if(kind==='deckSeat'){
        for(let i=0;i<2;i++)box(.015+i*.495,.01,.49+i*.495,.78,.38,.48,linen);
        box(.01,.79,.99,.98,.38,.77,fabric,linen);
      }else{
        const n=fine?14:7;
        for(let j=0;j<n;j++){
          const y=j/n,z=.38+Math.max(0,y-.62)*.84;
          box(.02,y,.98,y+.90/n,z,z+.055,wood,oak);
        }
      }
      return;
    }
    if(kind==='frontUnit'){
      // The swing and control side are visible, the cycle and door glazing are unknown.
      box(.045,.03,.955,.94,0,.105,dark);
      box(.01,.01,.99,.95,.105,1.22,steel,silver);
      box(.09,.95,.91,.985,.19,.95,dark);
      box(.125,.985,.875,.992,.225,.915,steel);
      box(.785,.99,.84,1,.48,.68,dark);
      box(.04,.95,.96,.976,1.01,1.17,dark);
      box(.1,.976,.43,.98,1.04,1.14,ink);
      box(.74,.976,.85,.98,1.045,1.125,glint);
      return;
    }
    if(kind==='shirtPress'||kind==='collarPress'||kind==='formFinisher'||kind==='trouserFinisher'){
      box(.09,.055,.91,.80,0,.10,dark,steel);
      box(.32,.08,.68,.35,.10,1.13,steel,silver);
      box(.42,.82,.58,.98,0,.06,dark,steel);
      if(kind==='collarPress'){
        box(.04,.08,.96,.70,.1,.79,steel,silver);
        for(const [a,b] of [[.025,.24],[.28,.72],[.76,.975]]){
          box(a,.16,b,.835,.79,.91,copper,linen);
          box(a,.145,b,.625,1.02,1.10,steel,rim);
        }
      }else if(kind==='trouserFinisher'){
        box(.36,.085,.64,.31,1.13,1.76,steel);
        box(.30,.21,.70,.67,1.56,1.7,dark,linen);
        for(const x of [.21,.79]){
          box(x-.04,.32,x+.04,.93,.1,.18,dark,steel);
          box(x-.025,.74,x+.025,.86,.18,.49,steel);
          box(x-.15,.72,x+.15,.88,.49,.57,copper,linen);
        }
      }else{
        box(.45,.32,.55,.72,.10,.95,dark);
        box(.32,.42,.68,.75,.91,1.49,copper,linen);
        solid([at(.16,.53),at(.37,.4),at(.63,.4),at(.84,.53),at(.76,.70),at(.24,.70)],1.49,1.61,copper,linen);
        box(.42,.5,.58,.64,1.61,1.74,steel,rim);
        if(kind==='shirtPress'){
          for(const x of [.08,.92]){
            box(x-.07,.14,x+.07,.79,.1,1.48,steel,silver);
            box(x-.06,.73,x+.06,.9,.81,1.46,slate,sky);
          }
          box(.2,.07,.8,.29,1.13,1.66,steel,silver);
          box(.23,.74,.77,.84,.82,1.48,steel,rim);
        }else{
          for(const x of [.10,.90]){
            box(x-.03,.28,x+.03,.8,.1,.17,dark);
            box(x-.025,.65,x+.025,.75,.17,.97,steel);
            box(x-.06,.6,x+.06,.78,.97,1.05,copper,linen);
          }
        }
      }
      return;
    }
    if(kind==='monitor')return screen(q,work);
    if(kind==='desk'){
      legs(.72,.56);
      box(.054,.055,.946,.096,.32,.71,steel);
      box(0,0,1,.56,.704,.76,wood,oak);
      screen(subQuad(q,.26,.045,.74,.302),.76);
      if(fine)box(.32,.357,.68,.466,.76,.778,dark,steel);
      chair(subQuad(q,.31,.59,.69,1));
      return;
    }
    if(kind==='drain'){
      box(0,0,1,1,0,.012,steel,silver);
      box(.014,.075,.986,.925,.012,.014,dark);
      const n=Math.min(fine?48:18,Math.max(5,Math.round(5*Math.max(w,h)/g)));
      for(let i=0;i<n;i++){
        const x=.014+i*.972/n;
        box(x,.075,x+.50/n,.925,.014,.021,steel,silver);
      }
      return;
    }
    if(kind==='stand'||kind==='cart'){
      const stand=kind==='stand';
      const dx=g*.054/w,dy=g*.048/h;
      for(const x of [.105,.895])for(const y of [.075,.925]){
        if(fine&&g>30){
          // Casters roll along the local front-to-back axis after orbit.
          for(let i=0;i<5;i++){
            const r=dy*Math.sqrt(1-((i-2)/2.5)**2);
            box(x-dx*.54,y-r,x+dx*.54,y+r,i*.018,(i+1)*.018,dark);
          }
          box(x-dx*.65,y-dy*.4,x+dx*.65,y+dy*.4,.031,.061,steel,rim);
        }else box(x-dx*.54,y-dy,x+dx*.54,y+dy,0,.09,dark,steel);
        box(x-dx*.53,y-dy*.54,x+dx*.53,y+dy*.54,.09,.132,steel,rim);
      }
      if(stand){
        for(const y of [.075,.925]){
          bar(at(.024,y),at(.976,y),g*.077,.084,.162,ink,slate);
          box(.464,y-dy,.536,y+dy,.155,1.65,ink,sky);
        }
        bar(at(.08,.925),at(.92,.075),g*.083,.084,.163,ink,slate);
        bar(at(.5,.041),at(.5,.959),g*.075,1.63,1.69,ink,sky);
        return;
      }
    }
    if(kind==='worktop'||kind==='sink')legs(work-.045);
    if(kind==='worktop'){
      box(.04,.055,.96,.945,work-.10,work-.045,steel);
      box(0,0,1,1,work-.045,work,steel,silver);
      return;
    }
    if(kind==='cart'||kind==='sink'){
      const cart=kind==='cart',z=cart?.118:.53,top=cart?.80:work;
      const side=cart?slate:steel,lip=cart?sky:rim;
      const x=cart?.068:.083,y=cart?.068:.157;
      // Build the four walls around a genuine hollow. A single solid
      // block would obscure the bottom when the view is tilted.
      box(.02,.02,.98,.98,z,z+.047,side,cart?track:steel);
      for(const [l,b,r,t] of [[0,0,1,y],[0,y,x,1-x],[1-x,y,1,1-x],[0,1-x,1,1]]){
        box(Math.max(.02,l),Math.max(.02,b),Math.min(.98,r),Math.min(.98,t),z+.04,top-.049,side);
        box(l,b,r,t,top-.049,top,side,lip);
      }
      if(!cart){
        box(.47,.52,.53,.58,z+.047,z+.05,dark);
        box(.47,.036,.53,.115,top,top+.265,dark,silver);
        box(.47,.072,.53,.425,top+.225,top+.268,steel,rim);
        box(.47,.365,.53,.425,top+.175,top+.225,steel);
      }
      return;
    }
    if(kind==='press'){
      box(.18,.09,.82,.87,0,.10,dark,steel);
      box(.23,.12,.77,.83,.10,.805,steel,silver);
      box(.025,.025,.975,.975,.805,.855,steel,silver);
      box(.18,.07,.82,.58,.855,.94,copper,linen);
      solid([at(.18,.58),at(.82,.58),at(.66,.93),at(.34,.93)],.855,.94,copper,linen);
      box(.81,.125,.94,.44,.855,1.15,steel,silver);
      box(.14,.125,.90,.44,1.07,1.17,copper,oak);
    }
  };
}
