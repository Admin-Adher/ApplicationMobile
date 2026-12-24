import type { SheetPixels } from './plan-extract-raster';
import type { PlanFeature, Point } from './plan-intelligence';

type Tag=Point & {text:string;h:number;w:number};
export type AxisBubble=Point & {radius:number;tag:Tag;feature?:PlanFeature};
type View={width:number;height:number};

export const primeAxis=(s:string)=>/^(?:[A-Za-z]{1,2}|\d{1,3})['’′]{1,2}$/.test(s);
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const letter=(s:string)=>/^[a-z]/i.test(s);
const directions=[[1,0],[0,1],[-1,0],[0,-1]];
const angles=Array.from({length:48},(_,k)=>[Math.cos(k*Math.PI/24),Math.sin(k*Math.PI/24)]);

// Measure ink relative to white. A very pale underlay can have only
// twenty grey levels of contrast, even on a clean original drawing.
function ink(r:SheetPixels,x:number,y:number) {
  if(!(x>=0&&y>=0&&x<r.width&&y<r.height))return 0;
  const p=r.pixels[Math.floor(y)*r.width+Math.floor(x)];
  return 255-((p&255)+(p>>8&255)+(p>>16&255))/3;
}

// Require a stem leaving the circle, not just a centred text label.
// A slightly tilted wing may use upright lettering.
function stem(r:SheetPixels,x:number,y:number,radius:number,dir:number) {
  const [u,v]=directions[dir];
  for(const angle of [0,-.06,.06,-.12,.12]){
    let count=0;
    for(let i=0;i<16;i++){
      const d=radius+1.5+(radius*2.4-1.5)*i/15;
      const a=x+d*(u-angle*v),b=y+d*(v+angle*u);
      if(Math.max(ink(r,a,b),ink(r,a-.7*v,b+.7*u),ink(r,a+.7*v,b-.7*u))>16)count++;
    }
    if(count>=13)return true;
  }
  return false;
}

// Some PDF writers flatten circles to short straight strokes. Recover
// only two mutually perpendicular families with coherent stems, ordered
// tags and similar sizes. A single row of numbered notes cannot qualify.
function fallback(tags:Tag[],view:View,r:SheetPixels) {
  const sx=r.width/view.width,sy=r.height/view.height;
  type Mark=AxisBubble & {dir:number;ordinal:number};
  const found:Mark[]=[];
  let budget=256;
  for(const tag of tags){
    if(!/^(?:[a-z]|[1-9]\d?)$/i.test(tag.text))continue;
    const x=tag.x*sx,y=tag.y*sy,h=tag.h*sx,w=tag.w*sx;
    if(h<4||h>24||w>40)continue;
    if(--budget<0||found.length>100)return [];
    let best=41,radius=0;
    for(let rad=Math.max(6,h*.82,w*.53);rad<=Math.min(25,h*1.72)+.1;rad+=.5){
      let n=0,tested=0;
      for(const [u,v] of angles){
        const at=(d:number)=>ink(r,x+u*(rad+d),y+v*(rad+d));
        const arc=Math.max(at(-1.25),at(-.6),at(0),at(.6),at(1.25));
        if(arc>Math.max(at(-3.1),at(3.1))+12)n++;
        if(n+48-++tested<=best)break;
      }
      if(n>best){best=n;radius=rad;}
    }
    if(!radius)continue;
    const stems=directions.map((_,i)=>i).filter(i=>stem(r,x,y,radius,i));
    if(stems.length!==1)continue;
    found.push({x:tag.x,y:tag.y,tag,radius:radius/sx,dir:stems[0],
      ordinal:letter(tag.text)?tag.text.toUpperCase().charCodeAt(0):Number(tag.text)});
  }
  if(found.length<5)return [];
  const keep=new Set<Mark>();
  for(const a of found){
    const [u,v]=directions[a.dir];
    const row=found.filter(b=>a.dir===b.dir&&letter(a.tag.text)===letter(b.tag.text)&&
      Math.abs(b.radius/a.radius-1)<.18&&Math.abs(b.tag.h/a.tag.h-1)<.1&&
      Math.abs((b.x-a.x)*u+(b.y-a.y)*v)<a.radius*.4)
      .sort((p,q)=>(p.x-q.x)*v-(p.y-q.y)*u);
    if(row.length<2)continue;
    const sign=Math.sign(row[1].ordinal-row[0].ordinal);
    if(!sign||row.some((p,i)=>i>0&&((p.ordinal-row[i-1].ordinal)*sign<=0||
      Math.abs(p.ordinal-row[i-1].ordinal)>6||distance(p,row[i-1])<2*p.radius)))continue;
    for(const p of row)keep.add(p);
  }
  const all=[...keep];
  return all.filter(a=>{
    const others=all.filter(b=>letter(b.tag.text)!==letter(a.tag.text)&&a.dir%2!==b.dir%2&&
      Math.abs(a.radius/b.radius-1)<.18&&Math.abs(a.tag.h/b.tag.h-1)<.1&&
      (b.x-a.x)*directions[a.dir][0]+(b.y-a.y)*directions[a.dir][1]>a.radius&&
      (a.x-b.x)*directions[b.dir][0]+(a.y-b.y)*directions[b.dir][1]>b.radius);
    return others.length>=2&&(others.length>=3||all.filter(b=>b.dir===a.dir).length>=3);
  });
}

// This pass only returns extra printed markers. It cannot infer or clip
// rooms, materialize unseen intersections or alter existing correction IDs.
export function extraAxes(bubbles:AxisBubble[],tags:Tag[],view:View,r?:SheetPixels):AxisBubble[]{
  const grid=bubbles.filter(b=>b.feature?.axis);
  if(!grid.length)return r&&!bubbles.length?fallback(tags,view,r):[];
  if(grid.length<3||bubbles.length>600)return [];
  const extras=new Set<AxisBubble>();
  const rest=bubbles.filter(a=>!a.feature?.axis);
  const sx=r?r.width/view.width:0,sy=r?r.height/view.height:0;
  const hasStem=(a:AxisBubble,d:number)=>!!r&&stem(r,a.x*sx,a.y*sy,a.radius*sx,d);
  for(const a of rest){
    const text=a.tag.text;
    const family=grid.filter(b=>letter(b.tag.text)===letter(text)&&
      Math.abs(b.radius/a.radius-1)<.36&&Math.abs(b.tag.h/a.tag.h-1)<.38);
    if(family.length<2)continue;
    if(primeAxis(text)){
      // Prime marks are real axis names. A bare prime in a dimension
      // does not suffice: the circle must continue a known printed row.
      const close=family.filter(b=>Math.abs(b.radius/a.radius-1)<.14&&distance(a,b)>a.radius);
      if(close.some(b=>close.some(c=>b!==c&&distance(b,c)>2*a.radius&&
          Math.abs((a.x-b.x)*(c.y-b.y)-(a.y-b.y)*(c.x-b.x))<.4*a.radius*distance(b,c))))
        extras.add(a);
      continue;
    }
    if(!r||!a.feature||a.tag.h>1.16*a.radius)continue;
    const same=family.filter(b=>b.tag.text===text);
    const nearby=same.some(b=>distance(a,b)<2.5*a.radius&&distance(a,b)>a.radius);
    const staggered=/[.,]/.test(text)&&same.some(b=>distance(a,b)>6*a.radius&&
      Math.min(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<1.1*a.radius);
    if((nearby||staggered)&&directions.some((_,i)=>hasStem(a,i)))extras.add(a);
    // Secondary number between adjacent principal axes on a tilted sheet.
    if(/^\d+[.,]\d+$/.test(text)){
      const n=Math.floor(Number(text.replace(',','.')));
      const left=family.filter(b=>b.tag.text===String(n)&&distance(a,b)<18*a.radius);
      const right=family.filter(b=>b.tag.text===String(n+1)&&distance(a,b)<18*a.radius);
      if(left.some(b=>right.some(c=>{
        const dx=c.x-b.x,dy=c.y-b.y,d=distance(b,c);
        const t=((a.x-b.x)*dx+(a.y-b.y)*dy)/(d*d);
        return d>4*a.radius&&t>.08&&t<.92&&
          Math.abs((a.x-b.x)*dy-(a.y-b.y)*dx)<2*a.radius*d;
      }))&&directions.some((_,i)=>hasStem(a,i)))extras.add(a);
    }
  }
  // An isolated rotated corner in a different wing. Both tags must
  // repeat known labels and both stems must point at their common corner.
  const repeated=rest.filter(a=>a.feature&&grid.some(b=>a.tag.text===b.tag.text&&
    Math.abs(b.radius/a.radius-1)<.08&&Math.abs(b.tag.h/a.tag.h-1)<.1));
  if(r&&repeated.length<=40)for(const a of repeated)for(const b of repeated){
    if(!letter(a.tag.text)||letter(b.tag.text)||Math.abs(b.radius/a.radius-1)>.08)continue;
    const dx=b.x-a.x,dy=a.y-b.y;
    if(Math.min(Math.abs(dx),Math.abs(dy))<5*a.radius||distance(a,b)>40*a.radius)continue;
    if(hasStem(a,dx>0?0:2)&&hasStem(b,dy>0?1:3)){extras.add(a);extras.add(b);}
  }
  return [...extras];
}

// Three loose numbered notes can be ordered, aligned vector circles too.
// Downgrade only when the raster independently shows *every* circle and
// an uninterrupted white annulus outside each. Crops, tiny rasters, faint
// circles, leaders and rotated axes all retain the original result.
export function rejectIsolatedRow(bubbles:AxisBubble[],view:View,r?:SheetPixels) {
  if(!r)return;
  const row=bubbles.filter(a=>a.feature?.axis);
  if(row.length<3||row.length>80||row.some(a=>letter(a.tag.text)!==letter(row[0].tag.text)))return;
  const sx=r.width/view.width,sy=r.height/view.height;
  if(Math.abs(sx/sy-1)>.01)return;
  for(const a of row){
    const x=a.x*sx,y=a.y*sy,rad=a.radius*sx,d=2*rad;
    if(!(rad>=6&&rad<=32&&x>d&&x<r.width-d&&y>d&&y<r.height-d))return;
    let seen=0;
    for(const [u,v] of angles){
      const at=(t:number)=>ink(r,x+u*(rad+t),y+v*(rad+t));
      if(Math.max(at(-1),at(0),at(1))>12)seen++;
    }
    if(seen<40)return;
    for(let i=Math.floor(x-d);i<=x+d;i++)for(let j=Math.floor(y-d);j<=y+d;j++){
      const delta=(i+.5-x)**2+(j+.5-y)**2;
      if(delta>=(rad+2)**2&&delta<=d*d&&ink(r,i,j)>12)return;
    }
  }
  for(const a of row)if(a.feature)delete a.feature.axis;
}

const rays=Array.from({ length:32 },(_,k)=>[Math.cos(k*Math.PI/16),Math.sin(k*Math.PI/16)]);
const axisCode=(s:string)=>s.trim().toUpperCase().replace(/,/g,'.').replace(/[′’‘]/g,"'").replace(/[″"]/g,"''");

// A short visible stroke only. Never extrapolate to the far side of the
// drawing or create an apparent second marker on an unprinted endpoint.
export function axisStartSegments(features:PlanFeature[],r:SheetPixels):Map<PlanFeature,Point>{
  const ends=new Map<PlanFeature,Point>();
  const axes=features.filter(f=>f.axis&&f.kind==='symbol'&&!f.reference);
  if(axes.length<2||axes.length>150)return ends;
  const {width:w,height:h,pixels}=r;
  const unit=Math.max(w,h)/2000;
  if(unit<.55||unit>2.5||pixels.length!==w*h)return ends;
  const ink=(x:number,y:number)=>{
    if(!(x>=0&&y>=0&&x<w&&y<h))return 0;
    const c=pixels[Math.floor(y)*w+Math.floor(x)];
    return 255-((c&255)+(c>>8&255)+(c>>16&255))/3;
  };
  for(const a of axes){
    if(a.confirmed||a.axisEnds)continue;
    const code=axisCode(a.label);
    if(axes.some(b=>a!==b&&axisCode(b.label)===code))continue;
    const x=a.x*w/100,y=a.y*h/100;
    let best=23,radius=0;
    for(let d=Math.max(5,6*unit);d<=18*unit;d+=.5){
      let n=0,tested=0;
      for(const [u,v] of rays){
        const at=(t:number)=>ink(x+(d+t)*u,y+(d+t)*v);
        if(Math.max(at(-.85),at(0),at(.85))>Math.max(at(-2.8),at(2.8))+12)n++;
        if(n+32-++tested<=best)break;
      }
      if(n>best){best=n;radius=d;}
    }
    if(!radius)continue;
    const options:Point[]=[];
    for(const [u,v] of [[0,1],[0,-1],[1,0],[-1,0]]){
      const inRow=axes.some(b=>{
        if(a===b||/^[a-z]/i.test(b.label)!==/^[a-z]/i.test(code))return false;
        const dx=b.x*w/100-x,dy=b.y*h/100-y;
        return Math.abs(dx*u+dy*v)<radius*.25 && Math.abs(dx*v-dy*u)>radius*2.5;
      });
      if(!inRow)continue;
      let gap=0,n=0,hits=0,length=0;
      for(let d=radius+1.5;d<=12*radius;d++){
        const at=(t:number)=>ink(x+d*u+t*v,y+d*v-t*u);
        n++;
        const line=Math.max(at(-.8),at(0),at(.8));
        if(line<=Math.max(at(-2.6),at(2.6))+12){
          // A dashed chain can have a blank interval nearly as long as
          // its marker radius. Never bridge the initial gap or a larger break.
          if(++gap>Math.min(radius*.92,10)||(!hits&&gap>2))break;
          continue;
        }
        gap=0;hits++;
        if(hits>=n*.73)length=d;
      }
      if(length>=radius*5)options.push({x:Math.round((x+length*u)*1e5/w)/1000,
        y:Math.round((y+length*v)*1e5/h)/1000});
    }
    if(options.length===1)ends.set(a,options[0]);
  }
  return ends;
}
