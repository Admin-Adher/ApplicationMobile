import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;
const middle=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const samples=Array.from({length:18},(_,i)=>(i+.5)/18);
const curve=samples.map(t=>[Math.sin(t*1.52),Math.cos(t*1.52)]);
const count=(f:(t:number)=>boolean)=>samples.filter(f).length;

// Two quarter-arcs sharing ONE pivot. Look for an actual two-faced
// partition beyond the latch and an open path on both sides of the leaf.
// A bathtub rim, a single swing or a pair of wardrobe doors cannot qualify.
function pivot(ink:Ink,left:number,right:number,front:number){
  let best:{x:number;y:number;r:number;score:number}|undefined;
  for(let x=Math.ceil(left);x<=right;x+=.5){
    const strong=count(t=>ink(x-1.6,1+12*t)>130&&ink(x+1.6,1+12*t)>130);
    if(strong<12)continue;
    for(let y=front-9;y<=front-5;y+=.5){
      if(count(t=>Math.max(ink(x-1.5,y+1+2*t),ink(x+1.5,y+1+2*t))>145)<13)continue;
      for(let r=12;r<=19;r+=.5){
        if(y-r<12||y-r>24)continue;
        const leaf=count(t=>Math.max(ink(x-.7,y-r*t),ink(x,y-r*t),ink(x+.7,y-r*t))>118);
        const open=count(t=>ink(x-4,y-r*t)<100&&ink(x+4,y-r*t)<100);
        if(leaf<15||open<12)continue;
        let score=0;
        for(const sign of [-1,1]){
          // The sill must be distinguishable from the front wall.
          if(count(t=>Math.min(ink(x+sign*t*r,y+1),ink(x+sign*t*r,y+1.6))<100)<8){
            score=0;break;
          }
          const values=curve.map(([u,v])=>{
            const at=(d:number)=>ink(x+sign*(r+d)*u,y-(r+d)*v);
            return Math.max(at(-.7),at(0),at(.7));
          });
          if(values.filter(n=>n>80).length<14 || values.slice(-6).filter(n=>n>80).length<4 ||
             values.slice(0,6).filter(n=>n>80).length<4 ||
             count(t=>Math.max(ink(x+sign*t*r,y-.7),ink(x+sign*t*r,y+.7),ink(x+sign*t*r,y))>83)<13){
            score=0;break;
          }
          score+=values.reduce((a,b)=>a+b,0);
        }
        if(score && (!best||score>best.score))best={x,y,r,score};
      }
    }
  }
  return best;
}

// Find the ends of a recessed track. Use the contrast against the
// continuation, not a gap of a prescribed width in the reconstructed wall.
function track(ink:Ink,lo:number,hi:number){
  const density=(t:number)=>{
    let sum=0;
    for(let k=-3;k<=3;k++)sum+=ink(t,k);
    return sum/7;
  };
  let best:{a:number;b:number;score:number}|undefined;
  for(let a=lo;a<=hi;a+=.5)for(let b=a+18;b<=a+25;b+=.5){
    const stops=Math.min(density(a),density(b));
    if(stops<157)continue;
    const at=(t:number)=>a+(b-a)*t;
    const depth=samples.reduce((s,t)=>s+density(at(t)),0)/18;
    if(stops<depth+30||depth>162)continue;
    const rail=count(t=>Math.max(ink(at(t),-1),ink(at(t),0),ink(at(t),1))>105);
    const clear=count(t=>Math.min(ink(at(t),-2),ink(at(t),2))<98);
    const sides=count(t=>Math.min(ink(at(t),-7),ink(at(t),-9))<93&&Math.min(ink(at(t),7),ink(at(t),9))<93);
    const beyond=count(t=>density(b+3+13*t)>depth+17);
    if(rail<14||clear<11||sides<11||beyond<9)continue;
    const score=(stops-depth)+rail+clear+sides+beyond;
    if(!best||score>best.score)best={a,b,score};
  }
  return best;
}

export function wetPartitions(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  let walls=level.structuralWalls??[];
  const doors:WallTrace[]=[],sliding:WallTrace[]=[],repairs:WallTrace[]=[];
  const result=()=>({walls,doors,sliding,repairs});
  if(scale<.75||scale>1.2||w*h!==pixels.length||!walls.length||walls.length>500||
     !level.baths?.length||level.baths.length>60||!level.basins||level.basins.length>100)return result();
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const center=(q:Point[])=>px(middle(q[0],q[2]));
  const sinks=level.basins.filter(q=>q.length===4).map(center);
  const fixed=[level.doors,level.passages,level.halls,level.sideAccess,level.suiteAccess,level.slidingAccess,
    level.sliders,level.rails,level.posts,level.thresholds,level.openings,level.jambs].flatMap(a=>a??[]);
  let budget=24;
  for(const tub of level.baths){
    if(tub.length!==4||walls.length>500)continue;
    const bath=center(tub);
    const near=sinks.filter(s=>dist(s,bath)>34&&dist(s,bath)<81).sort((a,b)=>dist(a,bath)-dist(b,bath));
    if(near.length!==2||dist(near[0],near[1])<17||dist(near[0],near[1])>26)continue;
    const o=middle(near[0],near[1]),d=dist(o,bath);
    if(d<44||d>68)continue;
    // The local frame follows the measured long wall, even in a rotated
    // or mirrored unit. Do not orient the model using the page axes.
    const host=walls.find(line=>{
      const a=px(line.a),b=px(line.b),len=dist(a,b);
      if(len<d+25)return false;
      const X=(p:Point)=>((p.x-a.x)*(b.x-a.x)+(p.y-a.y)*(b.y-a.y))/len;
      const Y=(p:Point)=>((p.y-a.y)*(b.x-a.x)-(p.x-a.x)*(b.y-a.y))/len;
      return [bath,...near].every(p=>X(p)>4&&X(p)<len-4)&&Math.abs(Y(bath)-Y(o))<6&&
        Math.abs(Y(near[0])-Y(near[1]))<2&&Math.abs(Y(o))>30&&Math.abs(Y(o))<46;
    });
    if(!host||--budget<0)continue;
    const [a,b]=[px(host.a),px(host.b)].sort((p,q)=>dist(p,o)-dist(q,o));
    const u=(b.x-a.x)/dist(a,b),v=(b.y-a.y)/dist(a,b);
    const sign=Math.sign((a.y-o.y)*u-(a.x-o.x)*v);
    const X=(p:Point)=>(p.x-o.x)*u+(p.y-o.y)*v;
    const Y=(p:Point)=>((p.y-o.y)*u-(p.x-o.x)*v)*sign;
    const x=(p:Point)=>X(px(p)),y=(p:Point)=>Y(px(p));
    const point=(i:number,j:number)=>({x:(o.x+u*i-sign*v*j)*scale*100/w,y:(o.y+v*i+sign*u*j)*scale*100/h});
    const line=(i:number,j:number,k:number,l:number)=>({a:point(i,j),b:point(k,l)});
    const ink:Ink=(i,j)=>{
      const p=point(i,j),a=Math.floor(p.x*w/100),b=Math.floor(p.y*h/100);
      if(a<0||a>=w||b<0||b>=h)return 0;
      const z=pixels[b*w+a];
      return 255-((z&255)+(z>>>8&255)+(z>>>16&255))/3;
    };
    const front=Y(a),right=Math.min(...tub.map(x)),left=X(near[0]);
    if(left<6||right-left<16||right-left>31)continue;
    const turn=pivot(ink,left+10,right-3,front);
    if(!turn)continue;
    const {x:split,y:hinge,r}=turn,latch=hinge-r;
    const crosses=(l:WallTrace,t:number,z:number,lo:number,hi:number)=>{
      const dx=x(l.b)-x(l.a),dy=y(l.b)-y(l.a),n=dx*dx+dy*dy;
      if(!n)return true;
      const f=Math.max(0,Math.min(1,((t-x(l.a))*dx+(z-y(l.a))*dy)/n));
      return Math.abs(x(l.a)+f*dx-t)<lo&&Math.abs(y(l.a)+f*dy-z)<hi;
    };
    const gap=line(split,latch,split,hinge);
    if(!gate(gap)||[...fixed,...walls,...doors,...sliding].some(l=>crosses(l,split,hinge-r/2,4,r/2-1)))continue;
    const back=walls.filter(l=>Math.abs(y(l.a)-y(l.b))<2&&y(l.a)<-6&&y(l.a)>-32&&
      Math.min(x(l.a),x(l.b))<0&&Math.max(x(l.a),x(l.b))>d).sort((p,q)=>y(q.a)-y(p.a))[0];
    if(!back)continue;
    const rear=y(back.a)+(split-x(back.a))*(y(back.b)-y(back.a))/(x(back.b)-x(back.a));
    const nearWall=walls.some(l=>Math.abs(x(l.a)-split)<4&&Math.abs(x(l.b)-split)<4&&
      Math.min(y(l.a),y(l.b))<latch&&Math.max(y(l.a),y(l.b))>rear);
    const divider=line(split,rear,split,latch),jamb=line(split,hinge,split,front);
    if(nearWall||!gate(divider)||!gate(jamb)||
       count(t=>Math.max(ink(split-1.5,-7+t*(latch+6)),ink(split+1.5,-7+t*(latch+6)))>154)<15)continue;
    walls=walls.concat(divider,jamb);
    doors.push(gap);
    repairs.push(divider);

    // Check an adjoining dressing independently, anchored by the existing
    // WC enclosure at the other end. Never cut the door into that enclosure.
    const ends=(level.doors??[]).filter(l=>Math.abs(y(l.a)-y(l.b))<2&&
      y(l.a)>front+44&&y(l.a)<front+70&&Math.abs(x(middle(l.a,l.b)))<22);
    if(ends.length!==1)continue;
    const end=ends[0],stop=y(middle(end.a,end.b));
    const returnWall=walls.find(l=>Math.max(Math.abs(y(l.a)-stop),Math.abs(y(l.b)-stop))<1.6&&
      Math.min(dist(px(l.a),px(end.a)),dist(px(l.b),px(end.b)),dist(px(l.a),px(end.b)),dist(px(l.b),px(end.a)))<1.6&&
      Math.max(x(l.a),x(l.b))>12&&Math.max(x(l.a),x(l.b))<22);
    if(!returnWall)continue;
    const edge=Math.max(x(returnWall.a),x(returnWall.b));
    const across=track((i,j)=>ink(i,front-1+j),-15,-6);
    let along:ReturnType<typeof track>,side=0;
    for(let i=edge-1;i<=edge+4;i+=.5){
      const mark=track((t,j)=>ink(i+j,t),front+3,front+10);
      if(mark&&(!along||mark.score>along.score)){along=mark;side=i;}
    }
    if(!across||!along||across.b>side-1||along.b>stop-14)continue;
    const entry=line(across.a,front,across.b,front),access=line(side,along.a,side,along.b);
    const leg=line(side,along.b,edge,stop),stub=line(side,front,side,along.a);
    if(![entry,access,leg,stub].every(gate)||[...walls,...fixed,...sliding].some(l=>l!==host&&(
      crosses(l,(across.a+across.b)/2,front,(across.b-across.a)/2-1,4)||
      crosses(l,side,(front+stop)/2,4,(stop-front)/2-2))))continue;
    walls=walls.flatMap(l=>l===host?[line(X(a),front,across.a,front),line(across.b,front,X(b),front)]:[l]);
    walls.push(leg,stub);
    sliding.push(entry,access);
    repairs.push(leg);
  }
  return result();
}
