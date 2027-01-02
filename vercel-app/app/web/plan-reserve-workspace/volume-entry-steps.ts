import type {Point} from '../../../../lib/copilot/plan-intelligence';

type Frame={P:(x:number,y:number)=>Point; ink:(x:number,y:number)=>boolean};

// Re-read only an already verified side opening. Sample perpendicular
// to the jambs in the wing basis. Retain the printed footprint, never
// a surveyed elevation or a connection between storeys.
export function entryPair({P,ink}:Frame,t:number,b:number){
  if(!(b-t>30&&b-t<65))return;
  const count=(test:(f:number)=>boolean)=>{
    let n=0;
    for(let i=0;i<32;i++)if(test((i+.5)/32))n++;
    return n;
  };
  const along=(x:number)=>count(f=>ink(x,t+2+f*(b-t-4)));
  let pitch=0,best=0;
  for(let k=6;k<=11;k+=.125){
    const first=along(-k),last=along(-2*k);
    if(first<24||last<24||first+last<=best)continue;
    if(along(-k*.5)>7||along(-k*1.5)>7)continue;
    if([t-4,t-7,b+4,b+7].some(y=>ink(-k,y)&&ink(-2*k,y)))continue;
    pitch=k;best=first+last;
  }
  if(!pitch)return;
  const cap=(y:number)=>{
    let score=0,edge=NaN;
    for(let k=y-1.5;k<=y+1.5;k+=.25){
      const hits=count(f=>ink(-pitch*2*f,k));
      if(hits>score){edge=k;score=hits;}
    }
    return score>24?edge:NaN;
  };
  const start=cap(t),end=cap(b);
  if(!(end-start>30&&end-start<65))return;
  const q=[P(0,start),P(0,end),P(-2*pitch,end),P(-2*pitch,start)];
  if(q.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))return q;
}

// Illustrative only. Keep the high tread flush with the sill. The
// lower tread and the two risers extend downwards from the floor.
export function entryFaces(q:Point[],metre:number,tilt:number){
  if(q.length!==4||!q.every(p=>Number.isFinite(p.x+p.y))||!(metre>0&&Number.isFinite(metre)))return [];
  const drop=.17*metre*Math.max(0,Math.cos(tilt));
  const [a,b,c,d]=q;
  const mid=(p:Point,r:Point)=>({x:(p.x+r.x)/2,y:(p.y+r.y)/2});
  const down=(p:Point,k:number)=>({x:p.x,y:p.y+drop*k});
  const l=mid(a,d),r=mid(b,c);
  const out:{kind:'side'|'riser'|'tread';points:Point[]}[]=[];
  const add=(top:Point[],height:number)=>{
    const [p,s,,z]=top;
    const sign=Math.sign((s.x-p.x)*(z.y-p.y)-(s.y-p.y)*(z.x-p.x));
    if(!sign)return;
    for(let i=1;i<4;i++){
      const u=top[i],v=top[(i+1)%4];
      if((v.x-u.x)*sign>=0)continue;
      out.push({kind:i===2?'riser':'side',points:[u,v,down(v,i===2?1:height),down(u,i===2?1:height)]});
    }
    out.push({kind:'tread',points:top});
  };
  const outer=()=>add([l,r,c,d].map(p=>down(p,1)),1);
  const inner=()=>add([a,b,r,l],2);
  if(c.y+d.y>a.y+b.y){inner();outer();}else{outer();inner();}
  return out;
}
