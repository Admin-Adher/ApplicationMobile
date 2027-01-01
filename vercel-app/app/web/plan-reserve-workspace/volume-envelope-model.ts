import type {Envelope} from './volume-envelope';

export type XYZ=[number,number,number];
export type Finish='lime'|'stone'|'green'|'pavers'|'water'|'glass'|'wood'|'alloy'|'clay'|'roof'|'soil'|'tile';
export type Surface={q:XYZ[];color:number;finish:Finish};
const ivory=0xf8f2e7,cream=0xe7daca,copper=0xac624a,dark=0x342f2b,slate=0x494c49;
const rad=Math.PI/180;

// Local X follows a facade, positive Y points to its terrace. Keep
// soffits, recessed glazing, balcony slabs and coping as separate faces.
export function envelopeModel(model:Envelope){
  const faces:Surface[]=[];
  const wing=model.kind==='pavilions',width=wing?67:model.width,length=wing?19:model.length;
  function local(x:number,y:number,angle=0){
    const c=Math.cos(angle*rad),s=Math.sin(angle*rad);
    const pt=(u:number,v:number,z:number):XYZ=>[x-width/2+c*u-s*v,y-length/2+s*u+c*v,z];
    const rect=(l:number,t:number,r:number,b:number,z:number)=>[pt(l,t,z),pt(r,t,z),pt(r,b,z),pt(l,b,z)];
    const add=(q:XYZ[],color:number,finish:Finish='lime')=>{faces.push({q,color,finish});};
    function box(l:number,t:number,r:number,b:number,z:number,h:number,color:number,finish:Finish='lime',lid=color){
      if(r<=l||b<=t||h<=z)return;
      const bottom=rect(l,t,r,b,z),top=rect(l,t,r,b,h);
      add(top,lid,finish);
      if(z>.01)add(bottom.slice().reverse(),color,finish);
      for(let i=0;i<4;i++){const j=(i+1)%4;add([bottom[i],bottom[j],top[j],top[i]],color,finish);}
    }
    function pane(l:number,y:number,r:number,z:number,h:number,n:number){
      box(l,y-.1,r,y,z,h,0x263336,'glass');
      for(let i=0;i<=n;i++){
        const a=l+.032+(r-l-.064)*i/n;
        box(a-.029,y-.13,a+.029,y+.04,z,h,dark,'alloy');
        if(i>0&&i<n&&i%2===0)box(a+.028,y+.035,a+.045,y+.068,z+.9,z+1.26,0x967757,'alloy');
      }
      for(const u of [z,h-.075])box(l,y-.12,r,y+.055,u,u+.075,slate,'alloy');
    }
    function rail(l:number,y:number,r:number,z:number){
      const n=Math.ceil((r-l)/1.45);
      for(let i=0;i<=n;i++){
        const x=l+(r-l)*i/n;
        box(x-.021,y-.021,x+.021,y+.021,z,z+.98,slate,'alloy');
      }
      for(const h of [.19,.4,.61,.82,.99])box(l,y-.014,r,y+.014,z+h,z+h+(h>.96?.043:.015),slate,'alloy');
    }
    function roof(w:number,d:number,z:number,green=false){
      box(0,0,w,d,z-.32,z,ivory);
      const h=z+(green?.38:.23),b=.17;
      box(b,b,w-b,d-b,z,z+(green?.23:.035),green?0x758047:0xd9d8d0,green?'green':'roof');
      for(const x of [0,w-b])box(x,0,x+b,d,z,h,ivory);
      for(const y of [0,d-b])box(b,y,w-b,y+b,z,h,ivory);
      return h;
    }
    function vent(u:number,v:number,z:number,size:number){
      box(u-size,v-size,u+size,v+size,z,z+.12,0xb7b6ac,'alloy',cream);
      box(u-size*.61,v-size*.61,u+size*.61,v+size*.61,z+.12,z+.31,slate,'alloy',0x90725e);
      box(u-size*.74,v-size*.74,u+size*.74,v+size*.74,z+.31,z+.353,0x827565,'alloy',0xcba68b);
    }
    return {box,rail,roof,pane,vent};
  }
  const {box,rail,pane}=local(0,0);
  if(model.kind==='pavilions'){
    const w=width,d=17.84,z=model.storey;
    box(0,0,w,d,0,.16,0x9b624b,'clay',0xc99477);
    box(0,0,w,d-3.38,.16,z-.46,0x9f6047,'clay');
    box(0,0,w,d,z-.47,z-.06,copper,'clay',0xd39b7d);
    box(.02,.02,w-.02,d-.02,z-.06,z,0xc1896b,'pavers');
    let prev=0;
    for(const [a,b] of model.bays){
      const x=w*a,end=w*b;
      if(x-prev>2){
        box(prev,d-3.5,prev+.32,d,.16,z-.46,copper,'clay');
        if(prev===0)box(.32,d-.52,x-.23,d-.45,.16,z-.46,0xd7d1c5,'tile');
        else box(prev+.32,d-3.27,x-.27,d-3.19,.16,z-.46,0x47392f,'wood');
      }
      box(x-.26,d-3.45,x+.11,d,.16,z-.46,copper,'clay');
      box(end-.1,d-3.45,end+.16,d,.16,z-.46,copper,'clay');
      pane(x+.11,d-3.22,end-.1,.16,z-.48,3);
      prev=end+.16;
    }
    box(prev,d-3.47,w,d,.16,z-.46,copper,'clay');
    for(const [x,r] of [[.06,16.9],[26.5,31.7],[39,43.35],[53.15,w-.06]])rail(x,d-.26,r,z);
    for(const x of [.15,w-.15])local(x,2,90).rail(0,0,d-2.25,z);
    // Narrow open circulation spine behind the three forward suites.
    box(15.7,.32,51.8,2.38,z+2.55,z+2.82,ivory);
    for(let i=0;i<=8;i++)box(15.9+4.43*i,.48,16.03+4.43*i,.63,z,z+2.55,slate,'alloy');
    rail(15.65,.24,51.6,z);
    for(const [i,[ox,oy,a,b,angle,setback]] of model.wings.entries()){
      const {box,pane,roof,vent}=local(w*ox,w*oy,angle),l=w*a,t=w*b,g=t-w*setback;
      const e=z+3.99,base=z+.05;
      box(0,0,l,t,z-.36,base,ivory);
      box(.29,g,l-.29,t-.045,base,base+.029,0x916a50,'wood');
      box(.16,.05,l-.16,g-.17,base,e-.3,ivory);
      for(const u of [0,l-.32])box(u,0,u+.32,t,base,e-.30,ivory);
      box(.32,0,l-.32,.18,base,e-.3,ivory);
      pane(.32,g,l-.32,base+.03,e-.48,i===2||i===3?5:4);
      box(.32,g-.1,l-.32,t,e-.57,e-.30,ivory);
      if(i===2||i===3)box(l*.59,g-.05,l*.59+.17,g+.15,base,e-.57,cream);
      const h=roof(l,t,e);
      vent(l*.24,t*.46,h-.185,.24);
      vent(l*.63,t*.32,h-.185,.15);
    }
  }else{
    const w=width,d=length,front=d-model.terrace,rear=model.annex+6.05,top=3.85;
    box(0,0,w,d,-.22,.025,cream,'stone');
    box(0,front-4,w,d,.025,.095,0xc99f80,'pavers');
    // Keep an open court between the main roof and the service wing.
    const short=local(0,0);
    box(0,0,w,model.annex-.12,.025,top-.58,ivory);
    short.roof(w,model.annex,top-.28,true);
    short.vent(w*.73,model.annex*.54,top-.046,.22);
    box(w*.50,model.annex-.1,w*.86,model.annex+1.4,2.61,2.86,ivory);
    pane(w*.57,model.annex+.01,w*.8,.03,2.61,3);
    box(.21,model.annex+.12,w*.48,rear-.16,.026,.057,0x969966,'green');
    for(const x of [0,w-.21])box(x,model.annex-.12,x+.21,rear,.025,top-.16,ivory);
    const room=local(0,rear),span=front-rear;
    room.roof(w,span,top,true);
    for(const [a,b] of [[.18,.18],[.75,.2],[.86,.52],[.15,.62],[.25,.84],[.75,.84]])
      room.vent(a*w,b*span,top+.23,.28);
    box(0,rear,w,front-4.85,.025,top-.30,ivory);
    const side=4.91;
    for(const u of [0,w-side]){
      box(u,front-5,u+side,front-1.42,.09,top-.3,ivory);
      pane(u+.24,front-1.24,u+side-.24,.095,top-.52,4);
      for(const x of [u,u+side-.24])box(x,front-1.51,x+.24,front,.09,top-.3,ivory);
    }
    pane(side,front-4.66,w-side,.095,top-.52,5);
    box(0,front-4.72,w,front,top-.54,top-.31,ivory);
    const x=(w-model.pool)/2,t=d-model.depth-.5;
    box(x-.2,t-.18,w-x+.2,d-.3,.095,.152,cream,'stone');
    box(x,t,w-x,d-.5,.152,.159,0x4ea2ab,'water');
    // Square inset on the terrace, leaving both routes to the pool clear.
    box(w-3.1,front+.7,w-1.1,front+2.7,.095,.13,0x928775,'stone');
    box(w-2.96,front+.84,w-1.24,front+2.56,.13,.14,0x748056,'green');
  }
  return faces;
}
