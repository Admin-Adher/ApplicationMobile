import type { PlanFeature,Point } from '../../../../lib/copilot/plan-intelligence';
import type { BedContext } from './volume-bed-frames';
import { insideRoom } from './volume-geometry';

type Patch=Point & {area:number;xx:number;xy:number;yy:number};
type Match={quad:Point[];room:Point[];depth:number;width:number};

// A simplified drafting convention omits pillows and folds. Only accept
// repeated closed symbols inside separately labelled bedrooms. The head
// needs both a continuous backing wall and a short hatched bedside unit.
export function outlineBeds(pool:Patch[],tone:Uint8Array,w:number,h:number,rooms:PlanFeature[],context:BedContext){
  const {footprints,structuralWalls:walls,openings,stairs}=context;
  if(pool.length<2||pool.length>192||!walls.length||walls.length>1024||!footprints.length||
    footprints.length>64||footprints.reduce((n,r)=>n+r.length,0)>4096||openings.length>256||stairs.length>64)return [];
  const valid=(r:Point[])=>r.length>=3&&r.every(p=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100);
  if(!footprints.every(valid)||stairs.some(q=>q.length>256||!valid(q)))return [];
  const bedrooms=rooms.filter(r=>r.kind==='room'&&!r.axis&&!r.reference&&!r.candidate&&!r.inferred&&!r.learned&&
    r.polygon&&r.polygon.length<=256&&valid(r.polygon)&&/^(?:dormitorio|chambre|(?:master )?bedroom)\b/i.test(r.label));
  if(bedrooms.length<2||bedrooms.length>64)return [];
  const accepted:Match[]=[];
  for(const {x,y,xx,yy,xy,area} of pool){
    const tall=yy>xx,depth=Math.sqrt(12*Math.max(xx,yy)),width=Math.sqrt(12*Math.min(xx,yy));
    if(depth<36||depth>88||width/depth<.55||width/depth>.95||Math.abs(xy)>.035*Math.min(xx,yy)||
      width*depth>area*1.012)continue;
    const at=(u:number,v:number)=>({x:x+(tall?u:-v),y:y+(tall?v:u)});
    const point=(u:number,v:number)=>{
      const p=at(u,v);
      return {x:p.x*100/w,y:p.y*100/h};
    };
    const probes=[point(0,0),...[-1,1].flatMap(a=>[-1,1].map(b=>point(a*width*.48,b*depth*.48)))];
    const eligible=bedrooms.filter(r=>probes.every(p=>insideRoom(p,r.polygon!)));
    if(eligible.length!==1||!probes.every(p=>footprints.reduce((inSlab,r)=>inSlab!==insideRoom(p,r),false)))continue;
    const local=(p:Point)=>{
      const dx=p.x*w/100-x,dy=p.y*h/100-y;
      return tall?{u:dx,v:dy}:{u:dy,v:-dx};
    };
    const blocks=(a:Point,b:Point)=>{
      const s=local(a),t=local(b);
      return Math.max(s.u,t.u)>-width/2-1&&Math.min(s.u,t.u)<width/2+1&&
        Math.max(s.v,t.v)>-depth/2-1&&Math.min(s.v,t.v)<depth/2+1;
    };
    const crosses=(q:Point[])=>q.some((p,i)=>blocks(p,q[(i+1)%q.length]));
    if(walls.some(l=>blocks(l.a,l.b))||openings.some(l=>blocks(l.a,l.b))||
      footprints.some(crosses)||stairs.some(q=>insideRoom(probes[0],q)||crosses(q)))continue;
    const directions=[-1,1].filter(sign=>walls.some(({a,b})=>{
      const s=local(a),t=local(b);
      return Math.min(s.u,t.u)<-width/2&&Math.max(s.u,t.u)>width/2&&Math.abs(s.v-t.v)<.04*depth&&
        sign*s.v>.55*depth&&sign*s.v<.86*depth;
    }));
    if(directions.length!==1)continue;
    const head=directions[0];
    const grey=(u:number,v:number,max=226)=>{
      const p=at(u,v);
      if(p.x<0||p.y<0||p.x>=w||p.y>=h)return false;
      const c=tone[Math.floor(p.y)*w+Math.floor(p.x)];
      return c>=110&&c<=max;
    };
    function line(test:(t:number)=>boolean){
      let count=0;
      for(let i=0;i<20;i++)if(test((i+.5)/20))count++;
      return count>=17;
    }
    const sides=[-1,1];
    if(!sides.every(sign=>[.5,1,1.5].some(d=>line(t=>grey(sign*(width/2+d),(t-.5)*depth)))&&
      [.5,1,1.5].some(d=>line(t=>grey((t-.5)*width,sign*(depth/2+d))))))continue;
    // Check an independent front edge, white floor just beyond it and
    // diagonal hatching on the inside. A neighbouring outline alone fails.
    function bedside(sign:number){
      const marked=(u:number,v:number)=>grey(sign*(width/2+u),head*(depth/2-v),237);
      for(let front=.16*depth;front<=.25*depth;front+=.5){
        if(!line(t=>marked((.13+.21*t)*depth,front))||!line(t=>!marked((.13+.21*t)*depth,front+3)))continue;
        let hatch=0;
        for(let u=.16*depth;u<.33*depth;u++)for(let v=3;v<front-2;v++){
          if(marked(u,v)&&!marked(u+2,v)&&!marked(u-2,v)&&
            sides.some(d=>marked(u-1,v-d)&&marked(u+1,v+d)))hatch++;
        }
        if(hatch>=4)return true;
      }
      return false;
    }
    if(!sides.some(bedside))continue;
    const quad=[point(head*width/2,head*depth/2),point(-head*width/2,head*depth/2),
      point(-head*width/2,-head*depth/2),point(head*width/2,-head*depth/2)];
    accepted.push({quad,room:eligible[0].polygon!,depth,width});
  }
  return accepted.filter(a=>accepted.some(b=>a.room!==b.room&&Math.abs(a.depth-b.depth)<a.depth*.06&&
    Math.abs(a.width-b.width)<a.width*.10)).map(a=>a.quad);
}
