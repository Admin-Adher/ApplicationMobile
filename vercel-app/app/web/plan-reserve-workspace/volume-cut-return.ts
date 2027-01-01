import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Fit the outside strokes of a broken stair symbol. The upper drawing
// still owns the hidden flight and replaces this hint on registration.
export function cutReturn(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet,{stairs,stairRuns:runs,footprints}=level;
  if(!stairs||!runs||!footprints||level.cover||level.purpose||runs.length>100||
     pixels.length!==w*h||w*h>4e6||footprints.flat().length>4096)return level;
  const {abs,min,max,hypot,floor}=Math;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const pct=({x,y}:Point)=>({x:x*100/w,y:y*100/h});
  const pixel=(x:number,y:number)=>x>=0&&x<w&&y>=0&&y<h?pixels[floor(y)*w+floor(x)]:0;
  const ink=(x:number,y:number)=>{
    const p=pixel(x,y);
    return p>>>24>220&&max(p&255,p>>>8&255,p>>>16&255)<128;
  };
  const grey=(x:number,y:number)=>{
    const p=pixel(x,y),r=p&255,g=p>>>8&255,b=p>>>16&255;
    return p>>>24>240&&r>=210&&r<=242&&max(r,g,b)-min(r,g,b)<9;
  };
  const count=(test:(t:number)=>boolean)=>{
    let n=0;
    for(let i=0;i<32;i++)if(test((i+.5)/32))n++;
    return n;
  };
  for(const [i,run] of runs.entries()){
    if(!run?.exterior?.visibleFraction||run.exterior.turn||run.arrival||run.fold||
       run.ascent!==1||!run.inferred||stairs[i]?.length!==4)continue;
    const [a,b,c,d]=stairs[i].map(px),s=hypot(a.x-b.x,a.y-b.y);
    if(!(s>=18&&s<=80&&a.x>b.x&&c.x-b.x>.3*s&&c.x-b.x<.6*s&&
         b.y-c.y>s&&b.y-c.y<1.6*s&&d.x-c.x>.85*s&&d.y>c.y&&d.y-c.y<.45*s))continue;
    const bridges=runs.flatMap(v=>{
      const q=v?.exterior?.bridge?.map(px);
      if(!q||q.length!==4||!v.arrival)return [];
      const [,,end,start]=q;
      const slope=(end.y-start.y)/(end.x-start.x);
      const at=(x:number)=>end.y+slope*(x-end.x);
      return end.x>c.x+3*s&&end.x<c.x+4*s&&start.x<b.x&&slope>.2&&slope<.5&&
        run.exterior!.entry.filter(p=>abs(at(px(p).x)-px(p).y)<1.5).length===2?[{end,at}]:[];
    });
    if(bridges.length!==1)continue;
    const [{end,at}]=bridges;
    const wall=end.x;
    const edge=footprints.find(q=>q.map(px).some((p,k,r)=>{
      const next=r[(k+1)%r.length];
      return abs(p.x-wall)<.3&&abs(next.x-wall)<.3&&min(p.y,next.y)<c.y-2*s&&max(p.y,next.y)>a.y-.15*s;
    }));
    if(!edge)continue;
    // Search from the outside so the second parallel stroke does not
    // shrink the platform. Each boundary must have independent support.
    const seek=(from:number,to:number,test:(z:number,t:number)=>boolean,n=25)=>{
      const dir=Math.sign(to-from);
      for(let j=0;j<=abs(to-from);j++){
        const z=floor(from+j*dir)+.5;
        if(count(t=>test(z,t))>=n)return z;
      }
      return NaN;
    };
    const right=seek(c.x+2.55*s,c.x+2.05*s,(x,t)=>ink(x,c.y+s*(1.28*t-1.05)))-.75;
    const bottom=seek(c.y+.65*s,c.y+.26*s,(y,t)=>ink(right-s*(.1+.94*t),y));
    const inner=seek(d.x+.15*s,d.x+.36*s,(x,t)=>ink(x,bottom-s*(.07+.45*t)));
    const top=seek(c.y-1.8*s,c.y-1.32*s,(y,t)=>ink(c.x+s*(.55+1.6*t),y+s*(.11+1.6*t)*.15));
    if(!Number.isFinite(right+bottom+inner+top))continue;
    const l={x:c.x+(c.y-top)*(c.x-b.x)/(b.y-c.y),y:top};
    const r={x:right,y:top+(right-l.x)*.15};
    const knee={x:inner,y:d.y-(inner-d.x)*(a.y-d.y)/(d.x-a.x)};
    if(!(knee.y<bottom-.35*s&&knee.y>r.y+.45*s&&knee.y<c.y&&l.x>c.x&&l.x<d.x))continue;
    const side=(p:Point,q:Point)=>count(t=>{
      const x=p.x+(q.x-p.x)*t,y=p.y+(q.y-p.y)*t;
      return ink(x,y)||ink(x-1,y)||ink(x+1,y);
    })>=24;
    if(!side(c,l)||!side(d,knee))continue;
    const e={x:right,y:knee.y},f={x:inner,y:bottom},g={x:right,y:bottom};
    const turn=[[c,d,knee,l],[l,knee,e,r],[knee,f,g,e]].map(q=>q.map(pct));
    turn[0][0]=stairs[i][2];turn[0][1]=stairs[i][3];
    if(!turn.flat().every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
    const overlaps=(x:number,y:number,u:number,v:number)=>
      [...footprints,...level.roofPatches??[],...level.walkways??[],...level.decks??[],...stairs.filter((_,k)=>k!==i)]
        .some(q=>{
          const pts=q.map(px),xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
          return min(...xs)<u&&max(...xs)>x&&min(...ys)<v&&max(...ys)>y;
        });
    if(overlaps(c.x,top,right,bottom))continue;
    const out={...level,stairRuns:runs.map((v,k)=>k===i?{...run,exterior:{...run.exterior!,turn}}:v)};
    // Follow the separate shaded finish down to the actual oblique
    // bridge. Keep a notch for the return, never extend the floor.
    const x=seek(right-.45*s,right,(x,t)=>grey(x,bottom+s*(.2+1.8*t))&&grey(x+1,bottom+s*(.2+1.8*t)),16)-1.5;
    const y=seek(top-.4*s,top+.08*s,(y,t)=>grey(right+(wall-right)*t,y)&&grey(right+(wall-right)*t,y+1),14)-1.5;
    if(!(x<right&&y<r.y&&at(x)>bottom+s&&at(x)<bottom+3*s)||
       overlaps(x,y,wall-.5,at(wall)-.5)||(level.roofPatches?.length??0)>=24)return out;
    for(let j=0;j<8;j++){
      const row=y+(at(x)-y)*(j+.5)/8;
      if(count(t=>grey(right+(wall-right)*t,row))<10)return out;
    }
    const notch=[{x,y},{x:wall,y},end,{x,y:at(x)},{x,y:bottom},g,r,{x,y:top+(x-l.x)*.15}];
    out.roofPatches=[...level.roofPatches??[],notch.map(pct)];
    // A thick bounding stroke beside the shaded strip can be two
    // separate leaves. Require two continuous inner lines and end caps.
    for(const trace of level.structuralWalls??[]){
      const u=px(trace.a),v=px(trace.b),width=(trace.widthPct??0)*w/100;
      if(abs(u.x-v.x)>.1||abs(u.x-width/2-wall)>.3||width<.36*s||width>.55*s||
         u.y>y-s||v.y<bottom||v.y>end.y||v.y-u.y<4*s)continue;
      const X=wall+width,t=width*.235;
      const starts=level.sliders?.filter(q=>{
        const a=px(q.a),b=px(q.b);
        return abs(a.x-X)<.3&&abs(a.y-b.y)<.2&&a.y-u.y>s*.5&&a.y-u.y<s&&b.x-X>3*s;
      });
      if(starts?.length!==1)continue;
      if([...(level.openings??[]),...(level.doors??[]),...(level.passages??[])].some(q=>{
        const a=px(q.a),b=px(q.b);
        return min(a.x,b.x)<X-.5&&max(a.x,b.x)>wall&&min(a.y,b.y)<v.y&&max(a.y,b.y)>u.y;
      }))continue;
      const lines=[wall+.6,wall+t,X-t,X-.7];
      if(lines.some(x=>count(k=>ink(x,u.y+k*(v.y-u.y))||ink(x+.65,u.y+k*(v.y-u.y)))<22)||
         count(k=>!ink(u.x+1,u.y+k*(v.y-u.y)))<12||
         [u.y,v.y].some(y=>count(k=>ink(wall+width*k,y)||ink(wall+width*k,y+1))<22))continue;
      const p=(x:number,y:number)=>pct({x,y});
      const leaf=(x:number,y:number,a:number,b:number)=>({a:p(x,y),b:p(a,b),widthPct:t*100/w});
      const left=wall+t/2,right=X-t/2;
      out.structuralWalls=level.structuralWalls!.filter(q=>q!==trace).concat([
        leaf(left,u.y,left,v.y),leaf(right,u.y,right,v.y),
        leaf(left,u.y+t/2,right,u.y+t/2),leaf(left,v.y-t/2,right,v.y-t/2)]);
      out.serviceVoids=[...level.serviceVoids??[],[p(wall+t,u.y+t),p(X-t,u.y+t),p(X-t,v.y-t),p(wall+t,v.y-t)]];
      const rail=px(starts[0].b);
      out.sliders=level.sliders?.map(q=>{
        const a=px(q.a),b=px(q.b);
        if(q!==starts[0]&&(abs(a.x-rail.x)>t||abs(a.y-rail.y)>.2||abs(b.y-a.y)>.2||b.x-a.x<3*s))return q;
        return {...q,frameCut:true};
      });
      break;
    }
    return out;
  }
  return level;
}
