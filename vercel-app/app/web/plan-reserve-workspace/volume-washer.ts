import type {Point} from '../../../../lib/copilot/plan-intelligence';
type Color=[number,number,number];
type Vertex=Point&{z:number};
type Tools={
  unit:number;rise:number;sine:number;blue:boolean;detail:boolean;
  quadAt:(ring:Point[],x:number,y:number)=>Point;
  subQuad:(ring:Point[],x:number,y:number,u:number,v:number)=>Point[];
  face:(p:Vertex[],color:Color,light:number,top:boolean)=>void;
  panel:(p:Point[],base:number,top:number,body:Color,lid:Color)=>void;
};

// The printed curve faces the aisle. Keep the glass, controls and feet
// inside the footprint. Height is illustrative for a domestic front loader.
export function washer(q:Point[],t:Tools){
  const {sine,rise,blue,unit,detail,quadAt,subQuad,panel,face}=t;
  const w=Math.hypot(q[1].x-q[0].x,(q[1].y-q[0].y)/sine);
  const close=detail&&w>42,m=Math.min(unit,1/.85);
  const rim:Color=blue?[226,237,254]:[251,252,250],body:Color=blue?[192,213,243]:[233,239,239];
  const steel:Color=blue?[130,163,212]:[165,179,187],rubber:Color=blue?[58,88,135]:[34,43,51];
  const glass:Color=blue?[85,132,188]:[63,94,105],led:Color=[126,229,224];
  const box=(x:number,y:number,u:number,v:number,z:number,h:number,c:Color,lid=c)=>
    panel(subQuad(q,x,y,u,v),z*m,h*m,c,lid);
  box(.08,.08,.92,.87,0,.043,rubber);
  box(.014,.02,.986,.9,.042,.68,body,rim);
  box(.024,.892,.976,.91,.096,.68,rim);
  box(.014,.02,.986,.756,.68,.8,body);
  box(0,0,1,.77,.8,.844,body);
  box(.012,.012,.988,.76,.844,.85,rim);
  // Rake the console so its controls are visible even in a plan view.
  const point=(x:number,y:number,z:number)=>{
    const p=quadAt(q,x,y-Math.max(0,z-.68)*1.25),h=z*m*rise;
    return {x:p.x,y:p.y-h,z:h};
  };
  const consoleFace=(x:number,y:number,u:number,z:number,h:number,c:Color)=>
    face([point(x,y,z),point(u,y,z),point(u,y,h),point(x,y,h)],c,1.04,false);
  for(const x of [.014,.986])face([point(x,.756,.68),point(x,.913,.68),point(x,.913,.8)],body,.93,false);
  consoleFace(.014,.913,.986,.68,.8,steel);
  consoleFace(.02,.916,.98,.685,.799,rim);

  // Sweep a closed profile around a horizontal spindle. Each annulus
  // has depth so the drum lip also reads in pitched and overhead views.
  const n=close?40:detail?22:12;
  const lathe=(x:number,z:number,profile:[number,number,Color][])=>{
    let prev:Vertex[]=[];
    for(const [r,y,c] of profile){
      const ring=Array.from({length:n},(_,i)=>{
        const a=i*2*Math.PI/n;
        return point(x+r*Math.cos(a),y,z+(z>.68?.48:.6)*r*Math.sin(a));
      });
      if(prev.length)for(let i=0;i<n;i++){
        const j=(i+1)%n,a=(i+.5)*2*Math.PI/n;
        const light=c===rubber?.96:c===glass?1+r*(.9*Math.sin(a)+.38*Math.cos(2*a)):1+.25*Math.sin(a-.55)+.13*Math.cos(4*a);
        face([prev[i],prev[j],ring[j],ring[i]],c,light,false);
      }
      prev=ring;
    }
  };
  lathe(.5,.39,[[.415,.904,rubber],[.41,.934,rubber],[.382,.98,steel],[.36,1,rim],
    [.308,1,rubber],[.281,.968,steel],[.254,.949,rubber],[.18,.966,glass],[0,.973,glass]]);
  consoleFace(.047,.921,.325,.705,.784,steel);
  consoleFace(.052,.928,.32,.71,.782,body);
  consoleFace(.087,.93,.285,.731,.747,rubber);
  consoleFace(.578,.922,.944,.699,.787,rubber);
  lathe(.451,.744,[[.081,.919,rubber],[.078,.934,rubber],[.066,.963,steel],[0,.963,rim]]);
  if(close){
    consoleFace(.448,.966,.455,.758,.774,rubber);
    for(const x of [.61,.65,.69,.864])consoleFace(x,.928,x+.022,.731,.744,led);
    // Soft reflected streaks on the curved window and stamped side ribs.
    const shine=(a:number,r:number)=>point(.5+r*Math.cos(a),.975-r*.047,.39+.6*r*Math.sin(a));
    for(let i=0;i<9;i++){
      const a=1.65+.15*i,b=a+.15,r=.212-.036*Math.sin(i*Math.PI/9);
      face([shine(a,.222),shine(b,.222),shine(b,r),shine(a,r)],steel,.9,false);
    }
    for(const y of [.22,.42,.62])box(.008,y,.992,y+.074,.16,.62,body,rim);
  }
}
