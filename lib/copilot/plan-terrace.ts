import type { Fixture } from './plan-fixtures';
import type { Point } from './plan-intelligence';

// Balanced logistic regression on 341 labeled footprints. Units are door
// widths, shape ratios and directions to nearby openings and fixtures.
// The logit is a ranking score, not a calibrated probability of correctness.
const weights = [
  .108028,.131253,.012061,.205643,.037545,
  .111921,.108903,-.141348,-.106949,
  .089287,.073417,-.152327,-.123756,
  1.058043,.499848,1.057215,1.173698,.870721,1.865582,.796459,.323016,1.491903,
];

export function isTerrace(polygon:Point[],fixtures:Fixture[],aspect:number){
  if(!(aspect>0)||polygon.length<3||polygon.length>96||fixtures.length<6||fixtures.length>2000)return false;
  const sizes=fixtures.filter(f=>f.kind==='door').map(f=>f.size).sort((a,b)=>a-b);
  if(sizes.length<4||fixtures.filter(f=>f.kind==='wc').length<2)return false;
  const scale=(sizes[(sizes.length-1)>>1]+sizes[sizes.length>>1])/2;
  if(!(scale>0))return false;
  // Work in the frame of the longest wall to support rotated drawings.
  let u=1,v=0,m=0,area=0;
  for(let i=0;i<polygon.length;i++){
    const p=polygon[i],q=polygon[(i+1)%polygon.length];
    const x=q.x-p.x,y=(q.y-p.y)*aspect,d=Math.hypot(x,y);
    area+=(p.x*q.y-q.x*p.y)*aspect;
    if(d>m){m=d;u=x/m;v=y/m;}
  }
  const along=polygon.map(p=>p.x*u+p.y*aspect*v);
  const cross=polygon.map(p=>p.y*aspect*u-p.x*v);
  const x0=Math.min(...along),y0=Math.min(...cross);
  const w=Math.max(...along)-x0,h=Math.max(...cross)-y0;
  const a=Math.max(w,h)/scale,b=Math.min(w,h)/scale,fill=Math.abs(area)/(2*w*h);
  // Decline irregular, very large or very small footprints.
  if(!(a>=3&&a<=9&&b>=2.25&&b<=5&&a<=3*b&&fill>=.85))return false;
  const rim=[Infinity,Infinity],centre=[Infinity,Infinity];
  const directions:{x:number;y:number;d:number}[]=[];
  for(const f of fixtures){
    const x=f.x*u+f.y*aspect*v-x0-w/2,y=f.y*aspect*u-f.x*v-y0-h/2;
    const dx=Math.abs(x)-w/2,dy=Math.abs(y)-h/2;
    if(dx<=0&&dy<=0)return false; // Never override furniture or plumbing.
    if(f.kind!=='door'&&f.kind!=='wc')continue;
    const i=f.kind==='door'?0:1,d=Math.hypot(x,y);
    rim[i]=Math.min(rim[i],Math.hypot(Math.max(0,dx),Math.max(0,dy))/scale);
    centre[i]=Math.min(centre[i],d/scale);
    directions.push({x:x/d,y:y/d,d});
  }
  if(rim[0]<=1||rim[1]<3||rim[1]>15)return false;
  directions.sort((p,q)=>p.d-q.d);
  const features=[a,b,a*b,a/b,fill];
  for(let i=0;i<2;i++)features.push(rim[i],centre[i],centre[i]/a,rim[i]/a);
  for(const count of [5,10,20]){
    const n=Math.min(count,directions.length);
    let x=0,y=0,left=0,top=0;
    for(let i=0;i<n;i++){
      const p=directions[i];
      x+=p.x/n;y+=p.y/n;
      if(p.x>0)left++;
      if(p.y>0)top++;
    }
    // Interior activity should lie across the long frontage, not surround
    // the space like an ordinary room in the centre of a floor.
    if(count===5&&Math.abs(w<h?x:y)<.75)return false;
    const concentration=Math.hypot(x,y);
    if(count===10&&concentration<.6)return false;
    features.push(concentration,Math.max(Math.abs(x),Math.abs(y)),Math.max(Math.abs(left/n-.5),Math.abs(top/n-.5)));
  }
  return features.reduce((score,x,i)=>score+x*weights[i],-9.193658)>=0;
}
