import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { ProjectedFloor } from './volume-geometry';
import {material} from './volume-furniture-materials';
import {washer} from './volume-washer';

type Fitting=NonNullable<ProjectedFloor['fittings']>[number];
type RGB=[number,number,number];
type Face=Point&{z:number};
type Tools={
  width:number; height:number; rise:number; sine:number; unit:number; blue:boolean; detail:boolean;
  quadAt:(ring:Point[],x:number,y:number)=>Point;
  subQuad:(ring:Point[],x:number,y:number,x1:number,y1:number)=>Point[];
  panel:(ring:Point[],base:number,top:number,body:RGB,lid:RGB)=>void;
  face:(ring:Face[],color:RGB,shade:number,top:boolean)=>void;
  strip:(a:Point,b:Point,gauge:number,base:number,top:number,body:RGB,lid:RGB,extend?:number)=>void;
  serviceModule:(ring:Point[],shelf:boolean)=>void;
};
type Bench=Omit<Tools,'serviceModule'>;

function finishes(blue:boolean){
  const metal=(rgb:RGB,tint:RGB)=>blue?tint:material(rgb,'metal');
  return {
    dark:metal([46,58,65],[56,82,123]),graphite:metal([71,88,93],[84,112,151]),
    steel:metal([152,164,166],[137,167,211]),silver:metal([214,222,221],[210,224,247]),
    satin:metal([183,195,195],[175,194,225]),rim:metal([242,244,240],[225,237,254]),
    track:metal([46,105,107],[50,106,161]),glint:metal([122,194,181],[123,188,237]),
    slate:metal([88,137,149],[99,141,197]),sky:metal([162,204,208],[168,203,243]),
    ink:metal([42,65,84],[67,97,145]),copper:metal([189,140,75],[109,134,173]),
    fabric:blue?[132,158,208] as RGB:material([93,119,122],'fabric'),
    linen:blue?[208,226,250] as RGB:material([242,217,178],'fabric'),
    wood:blue?[156,176,208] as RGB:material([162,115,78],'wood'),
    oak:blue?[209,224,246] as RGB:material([217,174,128],'wood'),
  };
}

const distance=(a:Point,b:Point,sine:number)=>Math.hypot(b.x-a.x,(b.y-a.y)/sine);

// Each radius is a fraction of the smaller plan dimension. Build in
// the measured quad, including reflections. Flared sides and hollow
// pieces use individual ruled faces so the depth buffer sees the well.
function forms(t:Bench,q:Point[],scale:number){
  const {sine,rise,panel,face,quadAt,subQuad}=t;
  const width=distance(q[0],q[1],sine),depth=distance(q[0],q[3],sine);
  const g=Math.min(width,depth),fine=t.detail&&g>20,close=fine&&g>49;
  const at=(x:number,y:number)=>quadAt(q,x,y);
  const outline=(x:number,y:number,u:number,v:number,r:number)=>{
    if(!fine||r<=0)return subQuad(q,x,y,u,v);
    const size=Math.min(g*r,width*(u-x)*.499,depth*(v-y)*.499);
    const dx=size/width,dy=size/depth,n=close?4:2;
    const points:Point[]=[];
    for(let i=0;i<4;i++){
      const a=i===0||i===3?x+dx:u-dx,b=i<2?y+dy:v-dy;
      for(let j=0;j<=n;j++){
        const angle=(i+2+j/n)*Math.PI/2;
        points.push(at(a+dx*Math.cos(angle),b+dy*Math.sin(angle)));
      }
    }
    return points;
  };
  const rounded=(x:number,y:number,u:number,v:number,z:number,h:number,r:number,color:RGB,lid=color)=>
    panel(outline(x,y,u,v,r),z*scale,h*scale,color,lid);
  const lift=(p:Point,h:number):Face=>({x:p.x,y:p.y-h*scale*rise,z:h*scale*rise});
  const link=(lower:Point[],upper:Point[],z:number,h:number,color:RGB)=>{
    for(let i=0;i<lower.length;i++){
      const j=(i+1)%lower.length,a=lower[i],b=lower[j];
      const dx=b.x-a.x,dy=(b.y-a.y)/sine;
      const tone=h===z?1:.91+.085*(dy-dx*.4)/Math.max(.001,Math.hypot(dx,dy));
      face([lift(a,z),lift(b,z),lift(upper[j],h),lift(upper[i],h)],color,tone,z===h);
    }
  };
  return {at,outline,rounded,link,fine,close,g,width,depth};
}

// Legacy rectangular symbols identify the extent of an appliance,
// never its function. Keep it neutral, with a folded stainless case,
// a recessed toe and a flush, removable lid. No invented hob or basin.
export function serviceRenderer(tools:Bench){
  const {width,height,rise,sine,unit,blue,panel,subQuad}=tools;
  const {dark,graphite,steel,silver,satin,rim,track,glint}=finishes(blue);
  const valid=(q:Point[])=>q.length===4&&q.every(p=>Number.isFinite(p.x+p.y))&&
    sine>0&&unit>0&&rise>0&&!q.every(p=>p.x<0)&&!q.every(p=>p.x>width)&&
    !q.every(p=>p.y<0)&&!q.every(p=>p.y>height+rise)&&
    Math.abs((q[1].x-q[0].x)*(q[3].y-q[0].y)-(q[3].x-q[0].x)*(q[1].y-q[0].y))>.01;
  function serviceModule(q:Point[],shelf:boolean){
    if(!valid(q))return;
    const h=Math.min(.76,(shelf?1.72:.88)*unit);
    const {rounded,fine,close,width:w,depth:d,g}=forms(tools,q,h);
    const box=(x:number,y:number,u:number,v:number,z:number,t:number,color:RGB,lid=color)=>
      panel(subQuad(q,x,y,u,v),z*h,t*h,color,lid);
    if(shelf){
      // Rolled edges on four open trays. Only the posts reach the slab.
      const a=.032*g/w,b=.032*g/d;
      for(const x of [a*1.45,1-a*1.45])for(const y of [b*1.45,1-b*1.45]){
        if(fine)box(x-a*1.35,y-b*1.35,x+a*1.35,y+b*1.35,0,.025,dark,steel);
        box(x-a,y-b,x+a,y+b,0,1,graphite,silver);
        if(close)box(x-a*.74,y-b*1.02,x-a*.24,y+b*1.02,.025,.995,satin);
      }
      for(const z of [.08,.37,.66,.95]){
        box(0,0,1,1,z,z+.029,steel,silver);
        if(!fine)continue;
        box(.006,.009,.994,.991,z+.029,z+.033,satin,rim);
        box(a*1.5,b*1.5,1-a*1.5,1-b*1.5,z+.033,z+.034,steel,silver);
        if(close)for(const y of [.006,1-b*.45-.006])
          box(2*a,y,1-2*a,y+b*.45,z+.007,z+.017,graphite,steel);
      }
      return;
    }
    box(.08,.08,.92,.92,0,.108,dark);
    rounded(.024,.022,.976,.973,.106,.151,.034,graphite,silver);
    rounded(.025,.025,.975,.947,.15,.909,.038,steel,satin);
    box(.045,.941,.955,.963,.158,.886,graphite);
    const panels=fine?Math.max(1,Math.min(4,Math.round(w/d))):1;
    for(let i=0;i<panels;i++){
      const x=.05+.9*i/panels,u=x+.89/panels;
      box(x,.962,u,.979,.174,.871,satin,silver);
      if(fine)box(x+.08/panels,.978,u-.08/panels,.987,.793,.817,graphite,rim);
    }
    rounded(.028,.03,.972,.978,.902,.941,.03,dark,satin);
    rounded(0,0,1,1,.941,.989,.047,steel,rim);
    rounded(.009,.009,.991,.991,.989,close?.997:1,.042,silver,silver);
    if(close){
      rounded(.046,.052,.954,.948,.997,.998,.028,satin,satin);
      rounded(.053,.06,.947,.94,.998,1,.022,silver,silver);
    }
  }
  function recyclingUnit(q:Point[]){
    if(!valid(q))return;
    const h=Math.min(.57,unit*1.04),{rounded,outline,link,fine,close}=forms(tools,q,h);
    rounded(.055,.06,.945,.94,0,.095,.044,dark,steel);
    rounded(.012,.024,.988,.941,.094,.92,.046,track,graphite);
    rounded(.035,.928,.965,.957,.15,.878,.015,dark);
    for(const x of [.045,.506]){
      rounded(x,.952,x+.449,.98,.159,.867,.014,track,satin);
      if(fine)rounded(x+.127,.975,x+.322,.992,.755,.786,.01,graphite,rim);
    }
    // Two recessed mouths cut into one lid. Four separate bridges
    // around each opening leave the dark, lower surface exposed.
    rounded(.01,.012,.99,.988,.915,.939,.037,graphite,dark);
    for(const [a,b,x] of [[0,.48,.12],[.48,1,.52]]){
      const edge=subQuad(q,a,.01,b,.99);
      const mouth=outline(x,.19,x+.32,.72,.066);
      const inside=outline(x+.021,.213,x+.299,.697,.054);
      // Use four straight boundaries for the outer edge, subdividing
      // each corner against the corresponding arc on the opening.
      const frame=mouth.map((_,i)=>edge[Math.floor(4*i/mouth.length)]);
      link(edge,edge,.939,1,satin);
      link(frame,mouth,1,1,silver);
      link(mouth,inside,1,.978,rim);
      link(inside,inside,.978,.939,graphite);
      if(fine)rounded(x+.045,.65,x+.275,.694,.939,.963,.012,track,glint);
      if(close)rounded(x+.07,.796,x+.25,.835,1,1.003,.009,graphite,track);
    }
  }
  return {serviceModule,recyclingUnit};
}

// Wall strokes have an illustrative thickness. Keep the hardware visible
// on the room side of a parallel stroke. Only the cabinet may extend
// behind a printed fitting, and only to a validated wall face.
export function fittingAtWall(f:Fitting,walls:readonly {a:Point;b:Point;gauge?:number}[],sine:number,gauge:number,scale=1):Fitting&{cabinet?:Point[]}{
  if(!['rack','sink','stand','desk','cart','closetBay','vanityDouble','vanitySingle','vanityRight','shower'].includes(f.kind)||f.ring.length!==4)return f;
  const [a,b,,d]=f.ring,w=distance(a,b,sine),h=distance(a,d,sine),r=gauge*.5;
  if(!(w>.01&&h>.01))return f;
  const ux=(b.x-a.x)/w,uy=(b.y-a.y)/(sine*w),vx=(d.x-a.x)/h,vy=(d.y-a.y)/(sine*h);
  let l=0,t=0,right=w,bottom=h,back:number|undefined;
  for(const wall of walls){
    const dx=wall.a.x-a.x,dy=(wall.a.y-a.y)/sine,ex=wall.b.x-a.x,ey=(wall.b.y-a.y)/sine;
    const x=dx*ux+dy*uy,y=dx*vx+dy*vy,u=ex*ux+ey*uy,v=ex*vx+ey*vy;
    if(Math.abs(y-v)<.001&&Math.min(w,Math.max(x,u))-Math.max(0,Math.min(x,u))>w*.5){
      // Resolve the validated support again after projection so the
      // physical wall and the minimum on-screen stroke use the same face.
      if(f.backReach&&f.backReach>0&&f.backReach<=1&&Math.abs(y+f.backReach*h)<.001&&
         Math.min(x,u)<=.001&&Math.max(x,u)>=w-.001){
        back=y+(wall.gauge?Math.max(.75/scale,wall.gauge)/2:r);
        t=Math.max(t,back);
      }else if(y<=0)t=Math.max(t,y+r);
      if(y>=h)bottom=Math.min(bottom,y-r);
    }
    if(Math.abs(x-u)<.001&&Math.min(h,Math.max(y,v))-Math.max(0,Math.min(y,v))>h*.5){
      if(x<=0)l=Math.max(l,x+r);
      if(x>=w)right=Math.min(right,x-r);
    }
  }
  if((back===undefined&&!l&&!t&&right===w&&bottom===h)||right-l<w*.76||bottom-t<h*.76)return f;
  const p=(x:number,y:number)=>({x:a.x+x*ux+y*vx,y:a.y+sine*(x*uy+y*vy)});
  const ring=[p(l,t),p(right,t),p(right,bottom),p(l,bottom)];
  return back===undefined?{...f,ring}:{...f,ring,cabinet:[p(l,back),p(right,back),ring[2],ring[3]]};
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
export function fittingContacts(f:Fitting&{cabinet?:Point[]},sine:number,sub:Tools['subQuad']):Point[][]{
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
  return [sub(f.cabinet??q,.08,.08,.92,.92)];
}

// Only printed footprints are measured. Heights and material finishes are
// illustrative, with one common datum for each work surface and its screen.
export function fittingRenderer(tools:Tools){
  const {width,height,rise,sine,unit,blue,detail,panel,strip,quadAt,subQuad,serviceModule}=tools;
  const m=Math.min(unit,.97/2.06), work=.88;
  const {dark,graphite,steel,silver,satin,rim,track,glint,slate,sky,ink,fabric,wood,oak,copper,linen}=finishes(blue);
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
      if(fine){
        solid(pad(u,v,.064*g),.046,.145,graphite,silver);
        solid(pad(u,v,.061*g),1.746,1.811,steel,rim);
      }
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
      if(fine)solid(pad(u,v,g*.033),1.99,2.008,dark,rim);
    }
  }

  return function fitting(kind:Fitting['kind'],q:Point[]){
    if(!(sine>0&&m>0&&rise>0)||q.length!==(kind==='conveyor'?6:4)||q.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y))||
       q.every(p=>p.x<0)||q.every(p=>p.x>width)||q.every(p=>p.y<0)||q.every(p=>p.y>height+rise))return;
    if(kind==='conveyor')return conveyor(q);
    const w=distance(q[0],q[1],sine),h=distance(q[0],q[3],sine),g=Math.min(w,h);
    if(!(g>.01)||Math.abs((q[1].x-q[0].x)*(q[3].y-q[0].y)-(q[3].x-q[0].x)*(q[1].y-q[0].y))<.01)return;
    if(kind==='washer')return washer(q,tools);
    if(kind==='machine'||kind==='rack')return serviceModule(q,kind==='rack');
    // Keep the front along the measured bottom edge. Only an elongated
    // press or drain can swap axes, and only in the untilted drawing.
    if((kind==='press'&&w>h*1.01)||(kind==='drain'&&h>w*1.01))q=[q[1],q[2],q[3],q[0]];
    const fine=detail&&g>12;
    const {at,rounded,outline,link,close}=forms(tools,q,m);
    const box=(x:number,y:number,u:number,v:number,z:number,t:number,body:RGB,lid=body)=>
      solid(subQuad(q,x,y,u,v),z,t,body,lid);
    const legs=(top:number,depth=1)=>{
      const dx=.033*g/w,dy=.033*g/h;
      for(const x of [.064,.936])for(const y of [.08*depth,.92*depth]){
        box(x-dx,y-dy,x+dx,y+dy,0,top,steel,silver);
        if(close){
          box(x-dx,y-dy,x+dx,y+dy,0,.044,dark,satin);
          box(x-dx*1.12,y-dy*1.12,x+dx*1.12,y+dy*1.12,top-.066,top,graphite,silver);
        }
      }
    };
    const screen=(r:Point[],base:number)=>{
      const block=(x:number,y:number,u:number,v:number,z:number,t:number,color:RGB,lid=color)=>
        solid(subQuad(r,x,y,u,v),base+z,base+t,color,lid);
      const {rounded}=forms(tools,r,m);
      rounded(.29,.12,.71,.75,base,base+.024,.092,graphite,satin);
      block(.46,.23,.54,.42,.024,.26,steel,silver);
      rounded(.03,.31,.97,.45,base+.115,base+.475,.044,dark,steel);
      block(.061,.45,.939,.463,.146,.457,ink);
      if(fine){
        block(.07,.451,.93,.465,.434,.453,slate);
        block(.45,.453,.55,.47,.124,.133,steel);
        block(.885,.453,.906,.47,.125,.133,glint);
      }
    };
    const chair=(r:Point[])=>{
      const part=(x:number,y:number,u:number,v:number,z:number,t:number,color:RGB,lid=color)=>
        solid(subQuad(r,x,y,u,v),z,t,color,lid);
      for(const x of [.16,.77])for(const y of [.14,.78])part(x,y,x+.07,y+.07,0,.43,dark);
      const {rounded,g}=forms(tools,r,m);
      rounded(.06,.05,.94,.87,.395,.435,.114,graphite,steel);
      rounded(.055,.04,.945,.877,.434,.485,.127,fabric);
      if(fine)rounded(.077,.059,.923,.852,.485,.501,.136,fabric);
      for(const x of [.15,.78])part(x,.81,x+.07,.9,.45,.83,dark);
      const back=(u:number)=>quadAt(r,.072+.856*u,.93-.14*(2*u-1)**2);
      const n=fine?8:4;
      for(let i=0;i<n;i++){
        const a=back(i/n),b=back((i+1)/n);
        bar(a,b,g*.108,.61,.914,fabric);
        if(fine)bar(a,b,g*.082,.914,.932,fabric);
      }
    };
    if(kind==='chair')return chair(q);
    if(kind==='frontUnit'){
      // Only a front door is documented. Keep the access panel opaque
      // and the controls unlabelled, without implying a particular cycle.
      rounded(.045,.03,.955,.94,0,.105,.032,dark);
      rounded(.01,.01,.99,.95,.105,1.183,.042,steel,silver);
      rounded(.02,.02,.98,.939,1.183,1.196,.03,graphite);
      rounded(0,0,1,.965,1.196,1.22,.041,satin,rim);
      rounded(.035,.035,.965,.923,1.22,1.225,.03,satin,silver);
      // Concentric radiused folds on the vertical door face.
      const door=(inset:number,v:number,color:RGB)=>{
        const n=close?5:2,ring:Face[]=[];
        const r=.115-inset*.7;
        for(let i=0;i<4;i++)for(let j=0;j<=n;j++){
          const a=(i+2+j/n)*Math.PI/2;
          const x=(i===0||i===3?.09+inset+r:.91-inset-r)+r*Math.cos(a);
          const z=(i<2?.195+inset+r:.951-inset-r)+r*Math.sin(a);
          const p=at(x,v);
          ring.push({x:p.x,y:p.y-z*m*rise,z:z*m*rise});
        }
        tools.face(ring,color,.97,false);
      };
      rounded(.127,.943,.873,.968,.22,.924,.01,graphite);
      door(0,.969,dark);
      door(.023,.975,rim);
      door(.044,.977,steel);
      door(.079,.978,graphite);
      door(.093,.979,satin);
      for(const z of [.412,.703])box(.793,.974,.838,.998,z,z+.034,steel,rim);
      box(.786,.99,.845,1,.417,.733,dark,steel);
      box(.04,.95,.96,.976,1.01,1.17,dark);
      box(.084,.976,.471,.98,1.04,1.14,ink);
      box(.746,.976,.849,.98,1.05,1.12,glint);
      if(fine){
        for(const z of [.245,.802])box(.069,.946,.127,.985,z,z+.091,steel,silver);
        for(const x of [.525,.595,.665])box(x,.976,x+.034,.986,1.07,1.104,silver,rim);
        for(let i=0;i<4;i++)box(.115,.98,.17+.061*i,.982,1.05+.021*i,1.058+.021*i,sky);
        for(let i=0;i<6;i++)box(.065+i*.145,.945,.175+i*.145,.953,.117,.144,graphite);
      }
      return;
    }
    if(kind==='shirtPress'||kind==='collarPress'||kind==='formFinisher'||kind==='trouserFinisher'){
      rounded(.09,.055,.91,.80,0,.10,.045,dark,steel);
      rounded(.32,.08,.68,.35,.10,1.13,.052,steel,silver);
      rounded(.295,.067,.705,.361,.102,.164,.03,graphite,silver);
      rounded(.309,.069,.691,.358,1.078,1.127,.03,graphite,silver);
      box(.449,.767,.551,.911,0,.026,graphite);
      box(.42,.82,.58,.98,0,.06,dark,steel);
      if(fine)for(const x of [.45,.486,.522])box(x,.842,x+.023,.947,.06,.073,graphite,satin);
      if(kind==='collarPress'){
        rounded(.04,.08,.96,.70,.1,.756,.043,steel,silver);
        rounded(.026,.06,.974,.735,.756,.79,.032,graphite,silver);
        box(.061,.108,.939,.206,.943,1.052,steel,silver);
        if(fine){
          box(.236,.696,.764,.724,.511,.677,graphite);
          box(.267,.724,.509,.729,.548,.645,ink);
          for(const x of [.572,.635,.698])box(x,.724,x+.035,.748,.573,.617,silver,rim);
          for(let i=0;i<5;i++){
            const z=.224+i*.034;
            box(.325,.697,.675,.706,z,z+.012,dark,satin);
          }
        }
        for(const [a,b] of [[.025,.24],[.28,.72],[.76,.975]]){
          rounded(a,.16,b,.835,.79,.852,.095,copper);
          rounded(a+.008,.17,b-.008,.825,.852,.91,.105,linen);
          rounded(a,.145,b,.625,1.02,1.057,.091,graphite,satin);
          rounded(a+.006,.14,b-.006,.621,1.057,1.1,.089,steel,rim);
          rounded(a+.047,.18,b-.047,.336,1.1,1.116,.028,steel,silver);
        }
      }else if(kind==='trouserFinisher'){
        rounded(.36,.085,.64,.31,1.13,1.76,.042,steel,silver);
        rounded(.30,.21,.70,.67,1.56,1.7,.114,dark,linen);
        rounded(.32,.24,.68,.64,1.7,1.727,.111,linen);
        for(const x of [.21,.79]){
          box(x-.04,.32,x+.04,.93,.095,.18,dark,steel);
          box(x-.025,.74,x+.025,.86,.18,.49,steel);
          rounded(x-.15,.72,x+.15,.88,.49,.57,.058,copper,linen);
          rounded(x-.134,.729,x+.134,.871,.57,.591,.05,linen);
          box(x-.063,.758,x+.063,.812,.419,.483,graphite,satin);
        }
      }else{
        box(.45,.32,.55,.72,.10,.95,dark);
        // Padded buck. Join successive elliptical sections instead of
        // stacking blocks at the waist, shoulder and collar.
        const section=(r:number,s:number)=>Array.from({length:close?24:fine?16:8},(_,i)=>{
          const a=i*2*Math.PI/(close?24:fine?16:8);
          return at(.5+r*Math.cos(a),.565+s*Math.sin(a));
        });
        const sections=[[.905,.203,.146],[.97,.205,.152],[1.18,.169,.145],
          [1.435,.222,.168],[1.504,.314,.144],[1.542,.30,.128],[1.628,.099,.085]];
        for(let i=1;i<sections.length;i++){
          const [a,x,y]=sections[i-1],[b,u,v]=sections[i];
          link(section(x,y),section(u,v),a,b,i===1?copper:linen);
        }
        solid(section(.101,.086),1.622,1.662,graphite,silver);
        solid(section(.083,.071),1.662,1.74,steel,rim);
        if(kind==='shirtPress'){
          box(.045,.157,.955,.663,.062,.105,graphite,satin);
          for(const x of [.08,.92]){
            rounded(x-.07,.14,x+.07,.79,.1,1.48,.065,steel,silver);
            rounded(x-.06,.73,x+.06,.9,.81,1.46,.035,slate,sky);
            rounded(x-.049,.75,x+.049,.8,1.477,1.492,.017,graphite,silver);
          }
          rounded(.2,.07,.8,.29,1.13,1.66,.052,steel,silver);
          rounded(.23,.74,.77,.84,.82,1.48,.05,steel,rim);
          rounded(.265,.833,.735,.88,.88,1.425,.036,satin,silver);
          box(.43,.777,.57,.801,.09,.838,graphite);
        }else{
          for(const x of [.10,.90]){
            box(x-.03,.28,x+.03,.8,.1,.17,dark);
            box(x-.025,.65,x+.025,.75,.17,.97,steel);
            rounded(x-.06,.6,x+.06,.78,.97,1.05,.05,copper,linen);
            rounded(x-.044,.632,x+.044,.754,.861,.9,.025,graphite,silver);
          }
        }
      }
      return;
    }
    if(kind==='monitor')return screen(q,work);
    if(kind==='desk'){
      legs(.72,.56);
      box(.054,.055,.946,.096,.32,.71,wood);
      rounded(.014,.014,.986,.546,.683,.708,.024,graphite);
      rounded(0,0,1,.56,.704,.76,.039,wood,oak);
      screen(subQuad(q,.26,.045,.74,.302),.76);
      if(fine){
        rounded(.32,.357,.68,.466,.76,.778,.012,dark,graphite);
        if(close)for(let i=0;i<4;i++){
          const v=.367+i*.024;
          box(.333,v,.667,v+.014,.778,.782,graphite,steel);
        }
      }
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
          rounded(.464,y-dy,.536,y+dy,.155,1.055,.052,graphite,sky);
          rounded(.473,y-dy*.76,.527,y+dy*.76,1.055,1.65,.046,steel,rim);
          if(fine){
            rounded(.448,y-dy*1.25,.552,y+dy*1.25,1.011,1.077,.036,track,silver);
            rounded(.45,y-dy,.55,y+dy,1.597,1.665,.046,graphite,silver);
          }
        }
        bar(at(.08,.925),at(.92,.075),g*.083,.084,.163,ink,slate);
        bar(at(.5,.041),at(.5,.959),g*.075,1.63,1.69,steel,rim);
        if(fine)bar(at(.5,.041),at(.5,.959),g*.035,1.69,1.695,silver,rim);
        return;
      }
    }
    if(kind==='worktop'||kind==='sink')legs(work-.045);
    if(kind==='worktop'){
      box(.04,.055,.96,.945,work-.10,work-.045,steel);
      rounded(.016,.022,.984,.978,work-.059,work-.043,.03,graphite,satin);
      rounded(0,0,1,1,work-.043,work-.006,.027,steel,rim);
      rounded(.004,.008,.996,.992,work-.006,work,.022,silver,silver);
      return;
    }
    if(kind==='cart'||kind==='sink'){
      const cart=kind==='cart',z=cart?.118:.53,top=cart?.80:work;
      const side=cart?slate:steel,lip=cart?sky:rim;
      const x=cart?.068:.083,y=cart?.068:.18;
      const rimOuter=outline(0,0,1,1,.085),opening=outline(x,y,1-x,1-x,.089);
      const inner=outline(x+.025,y+.025,.975-x,.975-x,.11);
      const well=outline(x+.095,y+.095,.905-x,.905-x,.144);
      const bottom=outline(.047,.046,.953,.954,.108),upper=outline(.022,.02,.978,.98,.079);
      const dx=.065*g/w,dy=.065*g/h;
      const disc=(y:number,r:number,a:number,b:number,body:RGB,lid=body)=>
        rounded(.5-dx*r,y-dy*r,.5+dx*r,y+dy*r,a,b,.065*r,body,lid);
      if(fine&&!cart){
        // Short trap below the measured drain. No inferred pipework
        // along a wall or beyond the sink footprint.
        disc(.55,.84,z-.055,z,steel);
        disc(.55,.56,z-.211,z-.054,satin);
        disc(.55,.72,z-.12,z-.095,graphite,silver);
        rounded(.5-.57*dx,.31,.5+.57*dx,.55+.57*dy,z-.219,z-.169,.04,steel,silver);
        disc(.31,.56,z-.194,z-.074,satin);
        rounded(.5-.56*dx,.09,.5+.56*dx,.31+.56*dy,z-.123,z-.074,.032,steel,silver);
      }
      solid(bottom,z,z+.045,cart?graphite:steel,cart?track:steel);
      link(bottom,upper,z+.045,top-.049,side);
      link(upper,rimOuter,top-.049,top-.031,cart?track:satin);
      link(rimOuter,rimOuter,top-.031,top-.009,side);
      const edge=outline(.009,.009,.991,.991,.079);
      link(rimOuter,edge,top-.009,top,rim);
      link(edge,opening,top,top,lip);
      link(opening,inner,top,top-.035,side);
      link(inner,well,top-.035,z+.045,cart?track:satin);
      if(cart){
        if(fine)for(const y of [.005,.955]){
          rounded(.32,y,.68,y+.04,top-.113,top-.051,.023,graphite,steel);
          rounded(.347,y+.004,.653,y+.037,top-.095,top-.059,.018,track,sky);
        }
      }else{
        disc(.55,1,z+.045,z+.051,steel,rim);
        disc(.55,.74,z+.051,z+.054,graphite,dark);
        disc(.55,.31,z+.054,z+.057,steel,silver);
        disc(.09,1,top,top+.021,steel,rim);
        disc(.09,.62,top+.021,top+.226,steel,silver);
        disc(.09,.74,top+.064,top+.123,satin,silver);
        rounded(.5-.51*dx,.09-.57*dy,.5+.51*dx,.425+.57*dy,top+.222,top+.266,.037,steel,rim);
        disc(.425,.51,top+.162,top+.223,satin,rim);
        disc(.425,.61,top+.157,top+.176,graphite,silver);
        if(fine)rounded(.5,.074,.5+2.4*dx,.109,top+.101,top+.132,.018,steel,rim);
      }
      return;
    }
    if(kind==='press'){
      rounded(.18,.09,.82,.87,0,.10,.042,dark,steel);
      rounded(.23,.12,.77,.83,.10,.805,.048,steel,silver);
      rounded(.025,.025,.975,.975,.805,.855,.063,steel,silver);
      rounded(.18,.07,.82,.58,.855,.94,.07,copper,linen);
      solid([at(.18,.499),at(.82,.499),at(.66,.89),at(.57,.936),at(.43,.936),at(.34,.89)],.855,.94,copper,linen);
      rounded(.81,.125,.94,.44,.855,1.15,.048,steel,silver);
      rounded(.14,.125,.90,.44,1.07,1.17,.094,graphite,silver);
      rounded(.19,.16,.79,.407,1.17,1.186,.071,satin,rim);
      if(fine)for(const z of [.222,.264,.306])box(.312,.828,.688,.842,z,z+.016,dark,satin);
    }
  };
}
