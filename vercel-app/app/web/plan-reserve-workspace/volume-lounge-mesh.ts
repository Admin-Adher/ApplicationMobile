import type {SittingPiece} from './volume-sitting-room';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {material} from './volume-furniture-materials';

type RGB=[number,number,number];
type Vertex=Point&{z:number};
type Tools={
  width:number;height:number;rise:number;sine:number;unit:number;blue:boolean;detail:boolean;stone:RGB;
  quadAt:(ring:Point[],x:number,y:number)=>Point;
  panel:(q:Point[],from:number,to:number,body:RGB,lid:RGB)=>void;
  face:(p:Vertex[],color:RGB,shade:number,top:boolean)=>void;
};
const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,v));
const tau=Math.PI*2;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;

// Coordinates always follow the measured quadrilateral, including mirrored
// returns. Only the furniture height and the joinery are illustrative.
export function loungeRenderer({width,height,rise,sine,unit,blue,detail,stone,quadAt,panel,face}:Tools){
  const wood=material(blue?[139,165,204]:[145,95,64],'wood');
  const oak=material(blue?[180,202,229]:[198,150,99],'wood');
  const honey=material(blue?[208,222,244]:[226,185,134],'wood');
  const shade=material(blue?[74,97,135]:[88,58,43],'wood');
  const bronze=material(blue?[108,139,186]:[156,112,68],'metal');
  const brass=material(blue?[208,227,252]:[234,198,134],'metal');
  const metal=material(blue?[71,99,140]:[68,74,72],'metal');
  const cane=material(blue?[174,199,230]:[212,169,114],'cane');
  const camel=material(blue?[145,177,214]:[179,111,76],'leather');
  const sand=material(blue?[181,205,238]:[203,180,155],'fabric');
  const linen=material(blue?[222,235,252]:[242,229,207],'fabric');
  const piping=material(blue?[247,250,255]:[255,247,229],'fabric');
  const green=material(blue?[114,154,206]:[93,139,137],'fabric');
  const sage=material(blue?[161,192,228]:[161,189,175],'fabric');
  const deep=material(blue?[77,117,166]:[52,93,94],'fabric');
  const ceramic=material(blue?[195,218,244]:[208,220,206],'ceramic');
  const stoneEdge=material(blue?[164,187,219]:[184,160,130],'stone');
  const meter=Math.min(unit,1);
  const span=(p:Point,q:Point)=>Math.hypot(p.x-q.x,(p.y-q.y)/sine);

  function frame(q:Point[]){
    if(q.length!==4||!q.every(p=>p&&Number.isFinite(p.x+p.y))||
       !(rise>0&&sine>0&&meter>0&&Number.isFinite(rise+sine+meter))||
       q.every(p=>p.x<0)||q.every(p=>p.x>width)||q.every(p=>p.y<0)||q.every(p=>p.y>height+rise))return;
    const [a,b,,d]=q,L=span(a,b),D=span(a,d),g=Math.min(L,D);
    const det=(b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x);
    if(!(g>.1&&Math.abs(det)>.01))return;
    const fine=detail&&g>13,close=fine&&g>41;
    const at=(u:number,v:number)=>quadAt(q,clamp(u,0,1),clamp(v,0,1));
    const vertex=(u:number,v:number,z:number)=>{
      const p=at(u,v),h=z*meter*rise;
      return {x:p.x,y:p.y-h,z:h};
    };
    const box=(l:number,t:number,r:number,b:number,z:number,h:number,c:RGB,lid=c)=>{
      if(l>=r||t>=b||z>=h)return;
      panel([at(l,t),at(r,t),at(r,b),at(l,b)],z*meter,h*meter,c,lid);
    };
    // Connect rings in the projected frame. Lighting follows the outward
    // normal after undoing the camera tilt, including on a reflected wing.
    const join=(lower:Vertex[],upper:Vertex[],c:RGB,light:number,top=false)=>{
      for(let i=0;i<lower.length;i++){
        const j=(i+1)%lower.length,p=lower[i],s=lower[j];
        const dx=s.x-p.x,dy=(s.y+s.z-p.y-p.z)/sine;
        const dot=Math.sign(det)*(-.86*dy-.51*dx)/Math.max(.001,Math.hypot(dx,dy));
        face([p,s,upper[j],upper[i]],c,light+(top?.064:.14)*dot,top);
      }
    };
    // A soft welt, rolled shoulder and gently crowned seat. The silhouette
    // is a superellipse, fitted to the actual seat width and depth.
    const cushion=(l:number,t:number,r:number,b:number,z:number,h:number,body:RGB,lid:RGB,
      exponent=.32,lean=0,welt:RGB=piping,incline=0)=>{
      const n=close?24:fine?16:8;
      const curve=(x:number)=>Math.sign(x)*Math.pow(Math.abs(x),exponent);
      const radii=Array.from({length:n},(_,i)=>[curve(Math.cos(tau*i/n)),curve(Math.sin(tau*i/n))]);
      const ring=(s:number,scale:number)=>radii.map(([x,y])=>{
        const v=(t+b+(b-t-Math.abs(lean))*y*scale)/2+lean*(.5-s);
        return vertex((l+r+(r-l)*x*scale)/2,v,mix(z,h,s)+incline*(v-t));
      });
      const foot=ring(0,.92),belt=ring(.69,1),crown=ring(1,fine?.76:.92);
      if(fine){
        const seam=ring(.18,.997),lip=ring(.77,1),roll=ring(.95,.938);
        join(foot,seam,body,.79);
        join(seam,belt,body,.99);
        join(belt,lip,welt,.98);
        join(lip,roll,lid,.932,true);
        join(roll,crown,lid,1.016,true);
      }else{
        join(foot,belt,body,.96);
        join(belt,crown,lid,.95,true);
      }
      face(crown,lid,1,true);
    };
    // Splayed legs with a recessed ferrule. The foot and the shoulder are
    // inset separately so the leg can never project past the plan symbol.
    const legs=(top:number,size=.041,x=.115,y=.125)=>{
      const rx=size*g/L,ry=size*g/D;
      for(const u of [x,1-x])for(const v of [y,1-y]){
        const X=u+Math.sign(u-.5)*rx*.87,Y=v+Math.sign(v-.5)*ry*.87;
        const ring=(u:number,v:number,s:number,z:number)=>[
          vertex(u-rx*s,v-ry*s,z),vertex(u+rx*s,v-ry*s,z),
          vertex(u+rx*s,v+ry*s,z),vertex(u-rx*s,v+ry*s,z)];
        const base=ring(X,Y,.68,0),cap=ring(u,v,1,top);
        if(fine){
          const shoe=ring(X,Y,.7,.033);
          join(base,shoe,bronze,.98);
          join(shoe,cap,wood,.96);
          face(shoe,brass,1,true);
        }else join(base,cap,wood,.96);
        face(cap,oak,1,true);
      }
    };
    // The corner radius is measured in the untilted plane. In particular
    // the two fine bevels remain concentric during an orbit.
    const slab=(inset:number,radius:number,z:number,h:number,edge:RGB,top:RGB)=>{
      const u=inset*g/L,v=inset*g/D,x=radius*g/L,y=radius*g/D;
      const vertices:Point[]=[];
      const n=close?6:fine?4:2;
      for(let k=0;k<4;k++){
        const cx=k===0||k===3?u+x:1-u-x,cy=k<2?v+y:1-v-y;
        for(let j=0;j<=n;j++){
          const a=(k+2+j/n)*Math.PI/2;
          vertices.push(at(cx+x*Math.cos(a),cy+y*Math.sin(a)));
        }
      }
      panel(vertices,z*meter,h*meter,edge,top);
    };
    const disk=(r:number,z:number,h:number,body:RGB,lid=body)=>{
      const n=close?40:fine?24:12;
      panel(Array.from({length:n},(_,i)=>at(.5+r*Math.cos(i*tau/n),.5+r*Math.sin(i*tau/n))),
        z*meter,h*meter,body,lid);
    };
    return {L,D,g,fine,close,at,vertex,box,join,cushion,legs,slab,disk};
  }
  type Frame=NonNullable<ReturnType<typeof frame>>;

  // A continuous bent shell made of curved sections with open space under
  // the rail. At the ends the arm rolls down towards the front edge.
  function tubChair({cushion,vertex,disk,fine,close}:Frame){
    disk(.335,0,.074,metal,bronze);
    disk(.30,.074,.18,wood,oak);
    cushion(.025,.055,.975,.98,.15,.365,deep,green,.78,0,green);
    cushion(.122,.196,.878,.976,.325,.465,green,sage,.73,0,linen);
    const n=close?28:fine?18:10;
    const section=(i:number)=>{
      const t=-.48+(Math.PI+.96)*i/n,x=Math.cos(t),y=Math.sin(t);
      const peak=.548+.286*Math.pow(Math.sin(Math.PI*i/n),.8);
      const p=(r:number,z:number)=>vertex(.5+.492*x*r,.54-.525*y*r,z);
      return [p(.944,.209),p(1,peak-.089),p(.953,peak-.017),p(.86,peak),p(.769,peak-.051),p(.743,.306)];
    };
    let prev=section(0);
    face(prev,green,.89,false);
    for(let i=1;i<=n;i++){
      const cur=section(i),shade=.94+.085*Math.cos(Math.PI*i/n);
      for(let j=0;j<5;j++){
        const top=j===1||j===2||j===3;
        face([prev[j],prev[j+1],cur[j+1],cur[j]],j===2?sage:j===4?deep:green,
          shade+(j===2?.073:j===3?-.05:0),top);
      }
      prev=cur;
    }
    face(prev,green,.93,false);
    if(fine)cushion(.202,.142,.798,.396,.44,.69,sand,linen,.49,.052);
  }

  function couch(f:Frame,corner?:'main'|'side',outdoor=false,three=false){
    const {L,D,box,legs,fine,cushion}=f;
    const timbre=outdoor?green:sand,seat=outdoor?sage:linen;
    const arm=clamp(.19*D/L,.034,.145),left=corner?0:arm,right=1-arm;
    const n=three?3:outdoor?2:clamp(Math.round(L/D),corner?1:2,5);
    const pitch=(right-left)/n;
    legs(.18,.047,.10,.138);
    box(.045,.054,.955,.934,.126,.184,wood,oak);
    if(fine)box(.049,.939,.951,.953,.15,.17,bronze,brass);
    if(three)box(.025,0,.975,.06,.18,.61,timbre,sand);
    cushion(.005,.007,.995,.995,.172,.34,timbre,timbre,.20,0,timbre);
    for(const l of corner?[right]:[0,right]){
      cushion(l,.018,l+arm,.979,.276,.603,timbre,timbre,.30,0,outdoor?sage:linen);
    }
    if(three)cushion(left,.222,right,.993,.317,.455,timbre,seat,.26);
    for(let i=0;i<n;i++){
      const l=left+(i+.012)*pitch,r=left+(i+.988)*pitch;
      if(!three)cushion(l,.222,r,.993,.317,.455,timbre,seat,.26);
      cushion(l,.012,r,.333,.283,.819,timbre,outdoor?green:sand,.356,.076,outdoor?sage:linen);
    }
    if(corner==='main')cushion(.002,.306,arm,.999,.29,.819,sand,sand,.31,0,linen);
    if(fine&&n>1){
      for(const side of three?[-1,0,1]:corner?[1]:[-1,1]){
        const x=three?(side===0?.405:side<0?.19:.80):side<0?left+.36*pitch:right-.36*pitch;
        const half=three?.105:pitch*.295;
        cushion(x-half,three?(side===0?.31:.28):.287,x+half,three?(side===0?.61:.56):.49,.441,.693,outdoor?camel:deep,outdoor?linen:green,.52,.049,seat);
      }
    }
  }

  function lowTable(f:Frame,outdoor:boolean){
    const {fine,legs,slab,box}=f;
    legs(.342,.046,.138,.145);
    slab(.089,.092,.121,.149,wood,outdoor?oak:cane);
    slab(.048,.116,.292,.355,wood,oak);
    if(fine)slab(.029,.121,.347,.36,bronze,brass);
    slab(.003,.149,.36,.404,outdoor?wood:stoneEdge,outdoor?oak:stone);
    if(fine&&!outdoor)slab(.013,.139,.404,.411,stone,stone);
    if(outdoor&&fine)for(let i=0;i<7;i++){
      const u=.084+i*.121;
      box(u,.057,u+.113,.943,.403,.411,wood,i%2?honey:oak);
    }
  }
  function sittingPiece(q:Point[],kind:SittingPiece['kind']){
    const f=frame(q);
    if(!f)return;
    const {fine,legs,at,slab,box,disk,cushion}=f;
    if(kind==='seat'){
      legs(.24,.041,.108,.115);
      slab(.035,.076,.203,.264,wood,oak);
      cushion(.075,.127,.925,.998,.257,.445,green,sage,.24,.0,linen);
      cushion(.027,.009,.973,.211,.242,.837,deep,green,.24,.065,sage);
      if(fine)cushion(.144,.163,.856,.336,.427,.646,sand,linen,.46,.033);
      for(const x of [.006,.915]){
        for(const y of [.088,.831])box(x,y,x+.075,y+.054,.206,.587,wood,oak);
        box(x,.02,x+.079,.972,.571,.612,wood,honey);
        if(fine)box(x+.009,.071,x+.07,.919,.61,.618,bronze,oak);
      }
    }else if(kind==='end'||kind==='bench'){
      legs(.35,.052,.11,.09);
      slab(.045,.044,.116,.147,wood,cane);
      slab(.023,.055,.32,.384,wood,oak);
      if(kind==='end'){
        slab(.014,.062,.38,.508,wood,honey);
        slab(.002,.069,.505,.54,stoneEdge,stone);
      }else{
        cushion(.005,.005,.995,.995,.372,.472,sand,linen,.195);
      }
    }else if(kind==='pebble'){
      for(const [x,y] of [[.5,.143],[.137,.75],[.863,.75]]){
        box(x-.036,y-.036,x+.036,y+.036,0,.443,wood,oak);
        if(fine)box(x-.038,y-.038,x+.038,y+.038,0,.036,bronze,brass);
      }
      const top=Array.from({length:fine?48:18},(_,i)=>{
        const t=tau*i/(fine?48:18);
        return at(.5+.414*Math.sin(t)-.082*Math.sin(2*t),.524-.426*Math.cos(t)-.084*Math.cos(2*t));
      });
      panel(top,.425*meter,.46*meter,wood,oak);
      panel(top,.46*meter,.477*meter,bronze,honey);
    }else if(kind==='round'){
      disk(.286,0,.04,metal,bronze);
      disk(.204,.04,.464,wood,oak);
      disk(.425,.464,.496,wood,honey);
      disk(.498,.496,.528,stoneEdge,stone);
    }else{
      const floor=kind==='standingLamp',base=floor?0:.528,h=floor?1.39:.55;
      const band=(r:number,z:number,to:number,color:RGB,lid:RGB)=>disk(r,base+h*z,base+h*to,color,lid);
      band(.253,0,.036,bronze,brass);
      band(.156,.036,.082,ceramic,stone);
      band(.032,.082,.729,bronze,brass);
      band(.489,.717,.74,bronze,brass);
      const steps=fine?9:3;
      for(let i=0;i<steps;i++)band(.484-.131*i/steps,.74+.23*i/steps,.74+.23*(i+1)/steps,linen,piping);
      band(.362,.97,.99,bronze,brass);
      band(.324,.99,.992,linen,piping);
      band(.053,.992,1,bronze,brass);
    }
  }
  function livingPiece(q:Point[],kind:'sofas'|'armchairs'|'lowTables',corner?:'main'|'side',three=false){
    const f=frame(q);
    if(!f)return;
    if(kind==='lowTables')lowTable(f,false);
    else if(kind==='armchairs')tubChair(f);
    else couch(f,corner,false,three);
  }
  // Terrace benches use the long AD edge for the measured back.
  function lounger(q:Point[]){
    if(q.length!==4)return;
    const f=frame([q[0],q[3],q[2],q[1]]);
    if(f)couch(f,undefined,true);
  }

  function circular(f:Frame,dining:boolean){
    const {disk,fine,close,vertex,join}=f;
    const top=dining?.75:.508,cap=dining&&fine?top-.002:top;
    disk(.292,0,.028,metal,bronze);
    disk(.263,.028,.043,bronze,brass);
    const n=close?32:fine?20:10;
    const shaft=(r:number,z:number)=>Array.from({length:n},(_,i)=>{
      const a=i*tau/n,s=i%2&&fine?r*.924:r;
      return vertex(.5+s*Math.cos(a),.5+s*Math.sin(a),z);
    });
    const waist=shaft(.102,top*.54);
    join(shaft(.20,.042),waist,wood,.968);
    join(waist,shaft(.148,top-.084),oak,.94);
    disk(.249,top-.098,top-.055,wood,oak);
    disk(.485,top-.062,top-.038,bronze,brass);
    disk(.5,top-.04,top-.008,dining?wood:stoneEdge,dining?honey:brass);
    disk(.49,top-.008,cap,dining?oak:stoneEdge,dining?oak:ceramic);
    if(dining&&fine){
      disk(.463,cap,top-.001,bronze,honey);
      disk(.454,top-.001,top,oak,oak);
    }
  }
  function roundTable(q:Point[],dining=true){
    const f=frame(q);
    if(f)circular(f,dining);
  }
  function diningTable(q:Point[],square=false){
    const f=frame(q);
    if(!f)return;
    const {L,D,box,slab,legs,fine}=f;
    if(!square&&L<1.7*D)return circular(f,true);
    if(L/D<1.55)legs(.708,.037,.13,.13);
    else for(const u of [.205,.795]){
      const s=.072*D/L;
      box(u-s,.113,u+s,.887,0,.032,metal,bronze);
      box(u-s*.63,.171,u+s*.63,.829,.032,.679,wood,oak);
      box(u-s,.137,u+s,.863,.669,.699,bronze,brass);
    }
    slab(.063,.036,.647,.704,wood,shade);
    slab(.002,.058,.704,.741,wood,honey);
    slab(.011,.049,.741,fine?.748:.75,honey,oak);
    if(fine){
      slab(.035,.035,.748,.749,bronze,honey);
      slab(.045,.026,.749,.75,oak,oak);
    }
  }

  function chair(f:Frame,slats=false){
    const {box,legs,cushion,vertex,fine,close}=f;
    legs(.389,.042,.137,.16);
    box(.095,.12,.905,.91,.342,.409,wood,oak);
    if(slats){
      for(let i=0;i<7;i++){
        const u=.029+i*.137;
        box(u,.116,u+.12,.978,.408,.448,wood,i%2?oak:honey);
      }
    }else cushion(.029,.10,.971,.993,.389,.464,deep,sage,.39,0,green);
    for(const u of [.131,.869])box(u-.037,.11,u+.037,.183,.36,.844,wood,honey);
    // Bent timber rail with a recessed woven inner face.
    const n=close?12:fine?8:4;
    const section=(i:number)=>{
      const x=2*i/n-1,u=.5+.468*x,v=.009+.196*x*x,top=.886-.044*x*x;
      return [vertex(u,v,.577),vertex(u,v,top-.015),vertex(u,v+.019,top),
        vertex(u,v+.072,top),vertex(u,v+.092,top-.021),vertex(u,v+.092,.59)];
    };
    let prev=section(0);
    face(prev,wood,.86,false);
    for(let i=1;i<=n;i++){
      const cur=section(i);
      for(let j=0;j<5;j++)face([prev[j],cur[j],cur[j+1],prev[j+1]],
        j===0||j===4?slats?oak:cane:j===2?honey:wood,.91+.11*i/n,j>0&&j<4);
      prev=cur;
    }
    face(prev,wood,.9,false);
  }
  function patioPiece(q:Point[],seat:boolean,slats=false,pool=false){
    if(q.length!==4)return;
    const f=frame(seat?[q[0],q[3],q[2],q[1]]:q);
    if(!f)return;
    if(seat)chair(f,slats);
    else if(pool){
      // A low square table with a raised timber lip, inset stone and
      // the small circular detail at the centre of the printed square.
      f.legs(.35,.052,.149,.149);
      f.slab(.09,.07,.131,.153,wood,oak);
      f.slab(.057,.085,.31,.351,shade,bronze);
      f.slab(.002,.093,.351,.407,wood,honey);
      f.slab(.046,.068,.407,.412,bronze,bronze);
      f.slab(.064,.056,.412,.416,stoneEdge,stone);
      f.disk(.171,.416,.432,bronze,brass);
      f.disk(.142,.432,.438,metal,ceramic);
      f.disk(.096,.438,.448,ceramic,piping);
    }else lowTable(f,true);
  }

  // The elongated padded seat has a transverse pillow seam at CD.
  function chaise({legs,slab,cushion}:Frame){
    legs(.241,.044,.114,.11);
    slab(.056,.067,.201,.263,wood,oak);
    cushion(.015,.006,.985,.99,.232,.367,green,green,.24,0,sage);
    cushion(.045,.012,.955,.704,.345,.455,sand,linen,.27);
    for(const x of [.009,.856])cushion(x,.43,x+.135,.98,.323,.592,green,sage,.30,0,linen);
    cushion(.14,.684,.86,.992,.334,.831,green,green,.32,-.052,sage);
    cushion(.18,.615,.82,.836,.448,.748,sand,linen,.44,-.061,sage);
  }

  // The PDF reader confirms five longitudinal slats. Fold each slat
  // at the same hinge as the two side rails.
  function deckChair({vertex,legs,box,cushion,fine}:Frame,padded=false){
    legs(.315,.041,.117,.165);
    for(const t of [.121,.509,.813])box(.06,t,.94,t+.075,.262,.315,wood,oak);
    const z=(v:number)=>.35+Math.max(0,v-.59)*.91;
    const board=(l:number,t:number,r:number,b:number,base:number,top:number,lid:RGB)=>{
      const ring=(h:number)=>[vertex(l,t,z(t)+h),vertex(r,t,z(t)+h),vertex(r,b,z(b)+h),vertex(l,b,z(b)+h)];
      const lower=ring(base),upper=ring(top);
      for(let i=0;i<4;i++)face([lower[i],lower[(i+1)%4],upper[(i+1)%4],upper[i]],wood,.94,false);
      face(upper,lid,1,true);
    };
    for(const u of [.047,.861]){
      box(u,.512,u+.092,.888,.266,.315,wood,oak);
      board(u,.01,u+.092,.59,-.068,0,wood);
      board(u,.59,u+.092,.989,-.068,0,wood);
    }
    for(const t of [.094,.492,.835])board(.076,t,.924,t+.093,-.061,0,wood);
    for(let i=0;i<5;i++){
      const u=.094+i*.166,lid=i%2?honey:oak;
      board(u,.012,u+.148,.59,0,.042,lid);
      board(u,.59,u+.148,.988,0,.042,lid);
    }
    if(padded){
      // Follow the timber hinge. Keep the two pads separate and the
      // headrest tangent to the inclined frame, even on a mirrored pair.
      cushion(.075,.015,.925,.585,.39,.485,sand,linen,.19,0,piping);
      cushion(.075,.597,.925,.985,z(.597)+.04,z(.597)+.135,sand,linen,.19,0,piping,.91);
      cushion(.133,.738,.867,.884,z(.738)+.132,z(.738)+.21,green,sage,.39,0,linen,.91);
      if(fine){
        for(const v of [.752,.862])cushion(.16,v,.84,v+.009,z(v)+.195,z(v)+.212,deep,green,.24,0,sage,.91);
        for(const x of [.029,.919])box(x,.564,x+.052,.613,.337,.39,bronze,brass);
      }
    }
  }

  // Vector fittings store the back of a chair on CD.
  function loungeFitting(kind:string,q:Point[],padded=false){
    switch(kind){
      case 'diningRound':case 'roundStand':{
        const f=frame(q);
        if(f)circular(f,kind==='diningRound');
        break;
      }
      case 'diningSquare':case 'diningRect':diningTable(q,true);break;
      case 'diningChair':case 'paddedSeat':case 'deckSeat':case 'deckChair':{
        const f=frame(kind==='deckChair'||kind==='paddedSeat'?q:q.slice().reverse());
        if(f){
          if(kind==='deckSeat')couch(f,undefined,true);
          else if(kind==='paddedSeat')chaise(f);
          else if(kind==='deckChair')deckChair(f,padded);
          else chair(f);
        }
        break;
      }
      default:return false;
    }
    return true;
  }
  return {sittingPiece,livingPiece,lounger,roundTable,diningTable,patioPiece,loungeFitting};
}

// Rugs belong on the slab, before the contact shadows. Keep the weave in
// the measured local frame and clip even the selvage to the printed edges.
export function paintRug(ctx:CanvasRenderingContext2D,q:Point[],blue:boolean,detail:boolean){
  if(q.length!==4||!q.every(p=>Number.isFinite(p.x+p.y)))return;
  const [a,b,c,d]=q,det=(b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x);
  if(Math.abs(det)<.01)return;
  const size=Math.sqrt(Math.abs(det));
  const at=(u:number,v:number)=>({
    x:mix(mix(a.x,b.x,u),mix(d.x,c.x,u),v),
    y:mix(mix(a.y,b.y,u),mix(d.y,c.y,u),v),
  });
  const line=(u:number,v:number,begin=false)=>{
    const p=at(u,v);
    if(begin)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y);
  };
  const border=(t:number)=>{
    ctx.beginPath();line(t,t,true);line(1-t,t);line(1-t,1-t);line(t,1-t);ctx.closePath();
  };
  ctx.save();
  border(0);ctx.clip();
  const field=ctx.createLinearGradient(a.x,a.y,c.x,c.y);
  field.addColorStop(0,blue?'#c2d5ec':'#d5c4aa');
  field.addColorStop(.46,blue?'#e1ebf9':'#f1e7d4');
  field.addColorStop(1,blue?'#c8dbf4':'#e0cdb0');
  ctx.fillStyle=field;ctx.fill();
  const thread=blue?'#98b2d8':'#8caca3',binding=blue?'#859fcb':'#ac8966';
  const flax=blue?'#edf4ff':'#fff6df';
  for(const [t,w,color] of [[.013,.018,binding],[.036,.022,flax],[.066,.037,thread],
    [.10,.007,binding],[.116,.01,flax]] as const){
    border(t);ctx.strokeStyle=color;ctx.lineWidth=Math.max(.38,size*w);ctx.stroke();
  }
  if(detail&&size>45){
    ctx.beginPath();
    for(const side of [0,1]){
      for(let j=0;j<20;j++){
        const x=.067+j*.0433,y=Math.abs(side-.056),z=Math.abs(side-.076);
        line(x,y,true);line(x+.02165,z);line(x+.0433,y);
        line(y,x,true);line(z,x+.02165);line(y,x+.0433);
      }
    }
    ctx.lineWidth=Math.max(.5,size*.0055);ctx.strokeStyle=flax;ctx.stroke();
    const n=clamp(Math.round(size/1.6),32,320);
    for(const pass of [0,1]){
      ctx.beginPath();
      for(let i=0;i<n;i++){
        const t=(i+.45)/n;
        if(pass){line(t,0,true);line(t,1);}else{line(0,t,true);line(1,t);}
      }
      ctx.strokeStyle=pass?'rgba(255,255,255,.26)':'rgba(62,71,90,.16)';
      ctx.lineWidth=.54;ctx.stroke();
    }
  }
  ctx.restore();
}
