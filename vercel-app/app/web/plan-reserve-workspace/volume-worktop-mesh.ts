import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {Kitchen} from './volume-kitchen';
import {material} from './volume-furniture-materials';

type RGB=[number,number,number];
type Vertex=Point&{z:number};
type Tools={
  width:number;height:number;sine:number;rise:number;unit:number;detail:boolean;blue:boolean;
  levels?:{counter:number;wetUnit:number;basinRim:number;deck:number};
  stone:RGB;
  panel:(q:Point[],from:number,to:number,body:RGB,lid:RGB)=>void;
  face:(q:Vertex[],color:RGB,shade:number,top:boolean)=>void;
  strip:(a:Point,b:Point,gauge:number,from:number,to:number,color:RGB,lid:RGB,extend?:number)=>void;
  quadAt:(ring:Point[],u:number,v:number)=>Point;
  subQuad:(ring:Point[],u:number,v:number,x:number,y:number)=>Point[];
  kitchenBase:(top:Point[],sink:Point[])=>Point[];
};
const clamp=(v:number,l:number,r:number)=>Math.max(l,Math.min(v,r));

// Only the outlines and supplied fixtures are measured. Cabinet divisions,
// joinery, finish, fittings and tap profiles are illustrative within each ring.
export function worktopRenderer({width,height,sine,rise,unit,detail,blue,levels,stone,
  panel,face,strip,quadAt,subQuad,kitchenBase}:Tools){
  const wet=levels?.wetUnit??unit;
  const oak=material(blue?[177,200,232]:[199,153,110],'wood');
  const timber=material(blue?[145,169,215]:[163,115,80],'wood');
  const honey=material(blue?[195,214,238]:[216,170,126],'wood');
  const recess:RGB=blue?[73,98,142]:[74,52,43];
  const brass=material(blue?[149,181,223]:[190,140,75],'metal');
  const glint:RGB=blue?[220,237,254]:[255,226,161];
  const steel=material(blue?[138,165,203]:[145,161,167],'metal');
  const silver=material(blue?[192,215,242]:[217,224,225],'metal');
  const dark:RGB=blue?[67,88,123]:[68,77,80];
  const fabric=material(blue?[163,189,228]:[144,169,158],'fabric');
  const porcelain=material(blue?[194,215,239]:[230,236,237],'ceramic');
  const ivory=material(blue?[222,237,254]:[253,252,247],'ceramic');
  const pool:RGB=blue?[163,192,226]:[175,196,202];
  const fascia=material(blue?[189,205,232]:[210,191,167],'stone');
  const span=(a:Point,b:Point)=>Math.hypot(a.x-b.x,(a.y-b.y)/sine);
  const valid=(q:Point[])=>q.length===4&&sine>0&&rise>0&&q.every(p=>Number.isFinite(p.x+p.y))&&
    Math.abs((q[1].x-q[0].x)*(q[3].y-q[0].y)-(q[3].x-q[0].x)*(q[1].y-q[0].y))>.001;
  const visible=(q:Point[])=>!q.every(p=>p.x<0)&&!q.every(p=>p.x>width)&&!q.every(p=>p.y<0)&&!q.every(p=>p.y>height+rise);
  const lift=(p:Point,z:number):Vertex=>({x:p.x,y:p.y-z*rise,z:z*rise});
  const sample=(q:Point[],u:number,v:number,rx:number,ry:number,z:number,power:number,n:number)=>{
    const shape=(x:number)=>Math.sign(x)*Math.abs(x)**power;
    return Array.from({length:n},(_,i)=>{
      const t=i*2*Math.PI/n;
      return lift(quadAt(q,u+rx*shape(Math.cos(t)),v+ry*shape(Math.sin(t))),z);
    });
  };
  function join(a:Vertex[],b:Vertex[],c:RGB,shade:number,contrast:number){
    for(let i=0;i<a.length;i++){
      const j=(i+1)%a.length;
      face([a[i],a[j],b[j],b[i]],c,shade+contrast*Math.sin((i+.5)*2*Math.PI/a.length),true);
    }
  }

  // Sweep a round spout in the vertical plane through its mounting point
  // and outlet. The two radii stay circular after a change of viewing angle.
  function tap(a:Point,b:Point,bottom:number,crown:number,mouth:number,radius:number,chrome:boolean,fine:boolean){
    const run=span(a,b);
    if(!(crown>mouth&&mouth>bottom&&radius>0&&run>.1))return;
    const body=chrome?steel:brass,edge=chrome?silver:glint;
    const u=(b.x-a.x)/run,v=(b.y-a.y)/(sine*run);
    const n=fine?10:6,cos=Math.sqrt(Math.max(.00001,1-sine*sine));
    // The crown denotes the top of the metal, not its centreline.
    radius=Math.min(radius,(crown-mouth)*rise/(cos*2.35),run*.11);
    crown-=radius*cos/rise;
    const section=(t:number,z:number,angle:number,r=radius)=>Array.from({length:n},(_,i)=>{
      const phi=i*2*Math.PI/n,x=r*Math.cos(phi),y=r*Math.sin(phi);
      const d=t*run+x*Math.cos(angle);
      return lift({x:a.x+u*d-v*y,y:a.y+sine*(v*d+u*y)},z-x*Math.sin(angle)*cos/rise);
    });
    const mount=section(0,bottom+(crown-bottom)*.064,0,radius*1.52);
    join(section(0,bottom,0,radius*1.52),mount,body,.92,.3);
    face(mount,edge,1,true);
    const bend=Math.min(run*.27,(crown-bottom)*rise/cos*.42);
    const nose=Math.min(run*.14,(crown-mouth)*rise/cos*.82);
    let last=section(0,bottom,0);
    const to=(x:number,z:number,angle:number,r=radius)=>{
      const ring=section(x,z,angle,r);
      join(last,ring,body,.97,.29);
      last=ring;
    };
    const steps=fine?5:1;
    for(let k=0;k<=steps;k++){
      const t=k*Math.PI/(2*steps);
      to((1-Math.cos(t))*bend/run,crown-(1-Math.sin(t))*bend*cos/rise,t);
    }
    for(let k=0;k<=steps;k++){
      const t=k*Math.PI/(2*steps);
      to(1-(1-Math.sin(t))*nose/run,crown-(1-Math.cos(t))*nose*cos/rise,t+Math.PI/2);
    }
    to(1,mouth+(crown-mouth)*.1,Math.PI,1.08*radius);
    const lip=section(1,mouth,Math.PI,1.08*radius);
    join(last,lip,edge,.96,.17);
    face(lip,dark,1,true);
  }

  // First edge against the wall. A second front is only used on islands.
  function casework(q:Point[],toe:number,under:number,flush=false,twoSided=false,metal=false){
    const length=span(q[0],q[1]),depth=span(q[0],q[3]),ratio=length/depth;
    const fine=detail&&length>38&&depth>15;
    const close=fine&&depth>58;
    const side=Math.min(.025,.02/ratio),back=flush?0:twoSided?.085:.018;
    const slab=(l:number,r:number,v:number,w:number,z:number,h:number,c:RGB,lid=c)=>{
      if(r>l&&w>v&&h>z)panel(subQuad(q,l,v,r,w),z,h,c,lid);
    };
    slab(side*2,1-side*2,flush?0:.115,.86,0,toe,recess,timber);
    slab(side,1-side,back,.915,toe,under,metal?steel:timber,oak);
    const n=clamp(Math.round(ratio*(twoSided?1.64:1.04)),1,9);
    const darkLine=metal?dark:recess;
    const front=(p:Point[])=>{
      const part=(x:number,y:number,u:number,v:number,z:number,h:number,c:RGB,lid=c)=>{
        const level=(t:number)=>toe+(under-toe)*t;
        panel(subQuad(p,x,y,u,v),level(z),level(h),c,lid);
      };
      part(side,.91,1-side,.931,0,.996,darkLine,darkLine);
      const gap=Math.min(.005,.009/ratio),slot=(1-2*side)/n;
      for(let i=0;i<n;i++){
        const l=side+slot*i+gap,r=side+slot*(i+1)-gap;
        const drawers=n<=2||i===0||i===n-1;
        const handle=metal?steel:brass,lip=metal?silver:glint;
        const leaf=(z:number,h:number)=>{
          const color=metal?silver:i%2?oak:honey;
          part(l,.929,r,.957,z,h,metal?steel:timber,color);
          const ribbed=close&&!drawers&&!metal;
          part(l+gap,.955,r-gap,.965,z+.008,h-.008,ribbed?timber:color,color);
          if(!fine)return;
          if(drawers){
            const t=(z+h)*.5+.025,mid=(l+r)/2,w=Math.min((r-l)*.23,.155/ratio);
            if(close)for(const d of [-1,1]){
              const x=mid+d*w*.73;
              part(x-w*.07,.964,x+w*.07,.986,t-.013,t+.013,handle,lip);
            }
            part(mid-w,close?.979:.964,mid+w,.994,t-.011,t+.012,handle,lip);
          }else{
            const x=i%2?r-.105*slot:l+.105*slot;
            if(ribbed){
              const count=clamp(Math.round(ratio*(r-l)/.064),7,20),pitch=(r-l-2*gap)/count;
              for(let k=0;k<count;k++){
                const a=l+gap+k*pitch;
                part(a+pitch*.09,.964,a+pitch*.91,.977,z+.013,h-.013,oak,honey);
              }
              for(const t of [.645,.875])part(x-slot*.014,.964,x+slot*.014,.989,t-.012,t+.012,handle,lip);
            }
            part(x-slot*.015,ribbed?.982:.964,x+slot*.015,.994,.63,.89,handle,lip);
          }
        };
        if(drawers){leaf(.018,.479);leaf(.498,.958);}
        else leaf(.018,.958);
      }
    };
    front(q);
    if(twoSided)front([q[3],q[2],q[1],q[0]]);
  }

  function bathDeck(points:Point[]){
    if(!valid(points)||!visible(points))return;
    const top=levels?.deck??.52*unit,base=top-.035*wet;
    panel(subQuad(points,.014,.014,.986,.986),0,.052*wet,recess,recess);
    panel(points,.052*wet,base-.009*wet,fascia,fascia);
    panel(subQuad(points,.006,.006,.994,.994),base-.01*wet,base,brass,brass);
    panel(points,base,top,fascia,stone);
  }
  function vanity(points:Point[],cabinet=false,fitted=false,abutment?:Point[],service=false,flush=false){
    if(!valid(points)||!visible(points))return;
    const measured=fitted||!!levels&&!cabinet&&!service;
    const top=measured?levels?.counter??.80*unit:cabinet?.306:.25;
    const under=measured?top-.035*wet:cabinet?.282:.228;
    const toe=measured?.075*wet:.033;
    casework(points,toe,under,flush,false,cabinet||service);
    if(abutment&&valid(abutment)){
      // The short cheek is on the vanity side of the shared bath edge.
      const [a,,,d]=points,[p,,,q]=abutment;
      const behind=(r:Point)=>({x:r.x+(a.x-d.x)*.07,y:r.y+(a.y-d.y)*.07});
      panel([p,q,behind(q),behind(p)],0,under,fascia,stone);
    }
    panel(points,under,top,cabinet?steel:fascia,cabinet?silver:stone);
    if(cabinet)panel(subQuad(points,.2,.475,.8,.525),.306,.312,dark,silver);
  }

  function basin(q:Point[],kind:'basins'|'serviceSinks',rectangular=false,hand=false,fitted=false,wallTap=false){
    if(!valid(q)||!visible(q))return;
    const service=kind==='serviceSinks',profile=service?undefined:levels;
    const top=profile?.basinRim??(fitted?.88*unit:.30);
    const depth=profile?clamp((top-profile.counter)*.90,0,.055*wet):fitted?.055*unit:.036;
    const bottom=profile?profile.counter-.03*wet:fitted?.77*unit:top-.075;
    const length=span(q[0],q[1]),run=span(q[0],q[3]),gauge=Math.min(length,run);
    const fine=detail&&gauge>24;
    const n=fine?32:12;
    const steelBowl=service?steel:porcelain,lip=service?silver:ivory;
    const arc=(radius:number,z:number,power:number)=>sample(q,.5,.5,.49*radius,.49*radius,z,power,n);
    const shape=hand?.21:rectangular||service?.32:.4;
    const inside=rectangular||service?.35:.85;
    const r=hand?.82:rectangular?.68:.79;
    const base=arc(.87,bottom,shape),outside=arc(1,top-.005,shape);
    const rim=arc(.984,top,shape),opening=arc(r,top,inside),well=arc(r*.78,top-depth,inside);
    join(base,outside,steelBowl,.86,.10);
    join(outside,rim,lip,.98,.07);
    join(rim,opening,lip,1,.012);
    const cove=arc(r*.965,top-depth*.21,inside);
    join(opening,cove,steelBowl,.86,.12);
    join(cove,well,steelBowl,.91,.14);
    face(well,service?steel:pool,1,true);
    const drain=(size:number,h:number,color:RGB)=>{
      face(sample(q,.5,hand?.38:.35,size*gauge/length,size*gauge/run,top-depth+h*depth,1,fine?16:8),color,1,true);
    };
    drain(.051,.04,dark);
    if(fine){drain(.041,.062,silver);drain(.026,.079,steel);}
    if(hand)panel(subQuad(q,.12,.001,.88,.068),bottom,top,porcelain,ivory);
    if(!wallTap){
      const high=profile?Math.min(1,top+.128*wet):top+(hand?.045:.035);
      tap(quadAt(q,.5,.071),quadAt(q,.5,hand?.54:.32),top,high,top+(high-top)*.59,
        gauge*.033,service,fine);
    }
  }
  function fittedVanity(q:Point[],kind:'vanityDouble'|'vanityRight'|'vanitySingle',cabinet?:Point[],basinSpan?:[number,number]){
    if(!valid(q)||!valid(cabinet??q)||!visible(cabinet??q))return;
    vanity(cabinet??q,false,true,undefined,false,!!cabinet);
    const double=kind==='vanityDouble',right=kind==='vanityRight';
    const measured=!double&&basinSpan&&basinSpan[0]>.04&&basinSpan[1]<.96&&basinSpan[1]-basinSpan[0]>.12?basinSpan:undefined;
    const radius=measured?(measured[1]-measured[0])/2:double?.10:right?.13:.18;
    const base=levels?.counter??.80*unit,top=levels?.basinRim??.88*unit;
    const high=Math.min(1,top+.10*wet);
    for(const x of double?[.27,.77]:[measured?(measured[0]+measured[1])/2:right?.73:.5]){
      basin(subQuad(q,x-radius,.36,x+radius,.89),'basins',true,false,true,true);
      const gauge=Math.min(span(q[0],q[1])*radius,span(q[0],q[3])*.5);
      tap(quadAt(q,x,.075),quadAt(q,x,.51),base,high,top+(high-top)*.54,
        gauge*.038,false,detail&&gauge>12);
    }
  }
  function kitchen({top,sink,hob,hobStyle,seats,single}:Kitchen){
    if(!valid(top)||!valid(sink)||!visible([...top,...seats.flat()]))return;
    const m=Math.min(unit,1/1.26);
    const fine=detail&&span(sink[0],sink[1])>20;
    const box=(q:Point[],lo:number,hi:number,body:RGB,lid=body)=>panel(q,lo*m,hi*m,body,lid);
    const disc=(q:Point[],u:number,v:number,rx:number,ry:number,z:number,round=1)=>
      sample(q,u,v,rx,ry,z*m,round,fine?24:8);
    const base=seats.length?kitchenBase(top,sink):subQuad(top,.014,.034,.986,.966);
    casework(base,.085*m,.855*m,false,true);
    // Leave a real opening through the slab. Filling the whole top first
    // would occlude both inset bowls in the depth buffer.
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      box([top[i],top[j],sink[j],sink[i]],.855,.90,fascia,stone);
    }
    box(sink,.855,.863,steel);
    for(const u of single?[.5]:[.26,.74]){
      const rim=disc(sink,u,.48,single?.47:.235,.475,.909,.2);
      const lip=disc(sink,u,.48,single?.43:.208,.415,.909,.22);
      const well=disc(sink,u,.48,single?.38:.176,.35,.865,.25);
      const curve=disc(sink,u,.48,single?.414:.202,.395,.895,.24);
      face(well,steel,1,true);
      join(well,curve,silver,.84,.13);
      join(curve,lip,steel,.8,.2);
      join(lip,rim,silver,1,.05);
      join(disc(sink,u,.48,single?.47:.235,.475,.863,.2),rim,steel,.96,.08);
      face(disc(sink,u,.49,.038,.071,.868),dark,1,true);
      face(disc(sink,u,.49,.027,.049,.87),silver,1,true);
    }
    const mount=single?.5:.39,spout=single?.5:.29;
    const gauge=Math.min(span(sink[0],sink[3]),span(sink[0],sink[1]))*.034;
    tap(quadAt(sink,mount,.94),quadAt(sink,spout,.49),.861*m,1.211*m,1.132*m,gauge,true,fine);
    if(fine){
      box(subQuad(sink,mount+.011,.925,mount+.074,.953),.97,.992,steel,silver);
      box(subQuad(sink,mount+.062,.929,mount+.075,.95),.988,1.067,steel,silver);
    }
    if(hob&&valid(hob)){
      const glass:RGB=blue?[48,70,111]:[55,61,64];
      box(hob,.90,.915,steel,silver);
      box(subQuad(hob,.02,.03,.98,.97),.915,.92,glass);
      if(hobStyle==='outlined'){
        // A separate inset and four fine diagonals, without making
        // assumptions about fuel, controls or individual burners.
        const rim=subQuad(hob,.028,.044,.972,.956);
        const centre=subQuad(hob,.33,.29,.67,.71);
        for(let i=0;i<4;i++){
          const j=(i+1)%4;
          face([rim[i],rim[j],centre[j],centre[i]].map(p=>lift(p,.924*m)),
            glass,[1.12,1.04,.92,.99][i],true);
          if(fine)strip(rim[i],centre[i],Math.min(.9,span(hob[0],hob[1])*.009),.924*m,.926*m,steel,steel);
        }
        box(centre,.924,.928,steel);
        box(subQuad(centre,.025,.04,.975,.96),.928,.93,glass);
      }else{
        if(fine){
          const grate:RGB=blue?[82,107,152]:[89,96,98];
          for(let i=1;i<=9;i++)box(subQuad(hob,.02,i/10-.014,.98,i/10+.014),.92,.926,grate);
          for(const x of [.34,.66])box(subQuad(hob,x-.006,.04,x+.006,.96),.92,.93,steel);
        }
        const ratio=Math.min(2.4,span(hob[0],hob[1])/span(hob[0],hob[3]));
        for(const [x,y,r] of [[.18,.28,.086],[.18,.72,.093],[.5,.5,.122],[.82,.28,.093],[.82,.72,.086]]){
          face(disc(hob,x,y,r,r*ratio,.934),silver,1,true);
          face(disc(hob,x,y,r*.79,r*ratio*.79,.94),glass,1,true);
          if(fine)face(disc(hob,x,y,r*.48,r*ratio*.48,.942),steel,1,true);
        }
      }
    }
    for(const q of seats){
      if(!valid(q)||!visible(q))continue;
      // Edge 0–3 faces away from the worktop. Leave the space below
      // the seat open, including in the low-detail orbit preview.
      for(const u of [.12,.87])for(const v of [.14,.86])
        box(subQuad(q,u-.04,v-.04,u+.04,v+.04),0,.61,timber);
      box(subQuad(q,.84,.14,.90,.86),.20,.232,brass,glint);
      if(fine)for(const y of [.14,.86])box(subQuad(q,.12,y-.023,.87,y+.023),.32,.353,timber,oak);
      box(subQuad(q,.08,.065,.95,.935),.58,.616,timber,oak);
      if(!fine){
        box(subQuad(q,.09,.07,.94,.93),.616,.65,fabric);
        box(subQuad(q,.015,.07,.13,.93),.60,.91,timber,fabric);
        continue;
      }
      const edge=disc(q,.52,.5,.44,.45,.616,.35),seam=disc(q,.52,.5,.44,.45,.639,.35);
      const pad=disc(q,.52,.5,.403,.41,.666,.36);
      join(edge,seam,fabric,.81,.09);
      join(seam,pad,fabric,.95,.08);
      face(pad,fabric,1,true);
      // The short curved back wraps the outside of the seat.
      const back=(t:number)=>quadAt(q,.065+.14*(2*t-1)**2,.06+.88*t);
      const thick=Math.min(span(q[0],q[1]),span(q[0],q[3]))*.10;
      for(let i=0;i<8;i++){
        const a=back(i/8),b=back((i+1)/8);
        strip(a,b,thick,.60*m,.91*m,timber,oak,thick*.04);
        strip(a,b,thick*.84,.91*m,.925*m,oak,honey,thick*.04);
      }
    }
  }
  return {kitchen,vanity,bathDeck,basin,fittedVanity};
}
