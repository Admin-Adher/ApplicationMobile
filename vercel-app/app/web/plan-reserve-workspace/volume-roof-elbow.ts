import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// The initial flood can split a drained roof where the provisional floor
// includes part of the grey finish. Recheck only after fitting the slab.
// Use the actual corner and both grey borders. Keep disconnected strips
// if even one section of the return is unprinted.
export function exposedElbow(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {roofPatches:patches,footprints}=level,{width:w,height:h,pixels}=sheet;
  if(!patches||patches.length<3||patches.length>24||!footprints?.length||level.cover||level.purpose||
     pixels.length!==w*h||w*h>4e6||footprints.flat().length>4096)return level;
  const {max,min,abs,round,floor}=Math;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const rect=(ring:Point[])=>{
    const a=ring.map(px),x=a.map(p=>p.x),y=a.map(p=>p.y);
    return {l:min(...x),r:max(...x),t:min(...y),b:max(...y)};
  };
  const cell=max(2,round(max(w,h)/500));
  const parts=patches.filter(q=>q.length===4&&q.every((p,i)=>{
    const b=q[(i+1)%4];return p.x===b.x||p.y===b.y;
  })).map(q=>({q,...rect(q)}));
  const upright=parts.filter(p=>p.r-p.l>=4*cell&&p.b-p.t>4*(p.r-p.l));
  const flat=parts.filter(p=>p.b-p.t>=4*cell&&p.r-p.l>4*(p.b-p.t));
  if(upright.length!==1||flat.length!==1)return level;
  const [v]=upright,[u]=flat;
  const sx=v.r<u.l?1:v.l>u.r?-1:0,sy=v.b<u.t?1:v.t>u.b?-1:0;
  if(!sx||!sy)return level;
  const inner=sx>0?v.r:v.l,base=sy>0?u.t:u.b;
  for(const slab of footprints){
    const outline=slab.map(px);
    for(const [i,o] of outline.entries()){
      if((o.x-inner)*sx<0||(o.x-inner)*sx>3*cell||(base-o.y)*sy<0||(base-o.y)*sy>2*cell)continue;
      const X=(x:number)=>(x-o.x)*sx,Y=(y:number)=>(y-o.y)*sy;
      const vertex=(x:number,y:number)=>({x:(o.x+sx*x)*100/w,y:(o.y+sy*y)*100/h});
      const offset=(d:number)=>outline[(i+d+outline.length)%outline.length];
      const dir=abs(Y(offset(1).y))<.2?1:-1;
      const side=offset(-dir),face=offset(dir);
      const top=min(Y(v.t),Y(v.b)),end=max(X(u.l),X(u.r));
      const left=min(X(v.l),X(v.r)),bottom=max(Y(u.t),Y(u.b));
      if(abs(X(side.x))>.2||abs(Y(face.y))>.2||X(face.x)<end||
        Y(side.y)>top*.85||top> -20*cell||end<20*cell||max(Y(v.t),Y(v.b))< -5*cell||
        min(X(u.l),X(u.r))>end*.55||max(-left,bottom)>18*cell)continue;
      const grey=(x:number,y:number)=>{
        const i=floor(o.x+sx*x),j=floor(o.y+sy*y);
        if(i<0||j<0||i>=w||j>=h)return 0;
        const p=pixels[j*w+i],r=p&255,g=p>>>8&255,b=p>>>16&255;
        return p>>>24>=250&&r>=210&&r<=242&&max(r,g,b)-min(r,g,b)<9?1:0;
      };
      // Stop at the first persistent end of the fill. Thin dark lines
      // through the grey surface can be section axes or drainage marks.
      const border=(a:number,s:number,f:(n:number,t:number)=>number)=>{
        let last=0,previous=false;
        for(let i=-cell;i<5*cell;i++){
          let hit=0;
          for(let k=0;k<48;k++)hit+=f(a+s*(i+.5),(k+.5)/48);
          if(hit>24&&previous)last=i+1;
          else if(i-last>=cell)break;
          previous=hit>24;
        }
        return last>=4*cell?NaN:a+s*(last+.6);
      };
      const l=border(left,-1,(x,t)=>grey(x,top*t));
      const b=border(bottom,1,(y,t)=>grey(end*t,y));
      const r=border(end,1,(x,t)=>grey(x,b*t));
      if(!Number.isFinite(l+b+r)||r>X(face.x)||l>left+1||b<bottom-1)continue;
      const filled=(x:number,y:number,r:number,b:number)=>{
        const cols=max(1,round((r-x)/(cell*3))),rows=max(1,round((b-y)/(cell*3)));
        for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
          let n=0;
          for(let dy=.5;dy<8;dy++)for(let dx=.5;dx<8;dx++)
            n+=grey(x+(i+dx/8)*(r-x)/cols,y+(j+dy/8)*(b-y)/rows);
          if(n<14)return false;
        }
        return true;
      };
      if(!filled(l+1,top+cell,-1,0)||!filled(l+1,1,r-1,b-1))continue;
      const inside=(p:Point)=>X(p.x)>l&&X(p.x)<r&&Y(p.y)>top&&Y(p.y)<b&&(X(p.x)<0||Y(p.y)>0);
      if([...level.stairs??[],...level.decks??[],...level.walkways??[],...footprints.filter(q=>q!==slab),
        ...patches.filter(q=>q!==v.q&&q!==u.q)].some(q=>q.map(px).some(inside)))continue;
      // The top can meet an oblique stair. Fit the two ends from the
      // first shaded samples on either side, staying outside the landing.
      const cap=(lo:number,hi:number)=>{
        const samples:number[]=[];
        for(let i=0;i<14;i++){
          const x=lo+(hi-lo)*(i+.5)/14;
          for(let j=-4*cell;j<=cell;j++)if(grey(x,top+j)&&grey(x,top+j+1)){
            samples.push(top+j);break;
          }
        }
        return samples.length>=6?min(top,samples.sort((a,b)=>a-b)[samples.length>>1]):top;
      };
      const outer=cap(l*.94,l*.65),wall=cap(l*.35,l*.06);
      const rim=[vertex(l,outer),vertex(0,wall),vertex(0,0),vertex(r,0),vertex(r,b),vertex(l,b)];
      if(!rim.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
      const out:VolumeLevel={...level,roofPatches:patches.filter(q=>q!==v.q&&q!==u.q).concat([rim])};
      // A continuous narrow band outside the guard is a slab lip.
      // Require matching end pieces, a clear reveal and two uninterrupted
      // ink bands across all three spans. Preserve the existing glazing.
      const width=X(face.x);
      const span=(t:{a:Point;b:Point})=>{
        const a=px(t.a),b=px(t.b);
        return {t,l:min(X(a.x),X(b.x)),r:max(X(a.x),X(b.x)),y:Y(a.y),s:Y(b.y)};
      };
      const starts=level.structuralWalls?.filter(t=>t.widthPct&&t.widthPct*w/100<cell)
        .map(span).filter(t=>abs(t.s-t.y)<.2&&t.y<0&&t.y>=-cell&&t.r-t.l>width*.2&&t.r-t.l<width*.4);
      const one=starts?.find(t=>abs(t.l)<.2),two=starts?.find(t=>abs(t.r-width)<.2);
      if(one&&two&&abs(one.y-two.y)<.2){
        const guard=level.rails?.map(span).find(t=>abs(t.l-one.r)<.2&&abs(t.r-two.l)<.2&&
          abs(t.y-t.s)<.2&&t.y< -2*cell&&t.y> -5*cell);
        const ink=(x:number,y:number)=>{
          const a=floor(o.x+sx*x),b=floor(o.y+sy*y);
          if(a<0||b<0||a>=w||b>=h)return 0;
          const p=pixels[b*w+a];
          return p>>>24>220?255-max(p&255,p>>>8&255,p>>>16&255):0;
        };
        if(guard&&level.sliders?.map(span).some(t=>t.r<one.r&&t.l>0&&t.r-t.l>one.r*.7&&abs(t.y-guard.y)<cell)&&
          ![...level.doors??[],...level.passages??[],...level.openings??[],...level.rails??[]]
            .map(span).some(t=>t.r>0&&t.l<width&&max(t.y,t.s)>guard.y+cell&&min(t.y,t.s)<cell)){
          let good=true;
          for(let j=1;j<24;j++){
            let strong=0,clear=0;
            for(let k=0;k<12;k++){
              const x=width*(j+(k-6)/12)/24;
              if(ink(x,one.y)>135&&ink(x,guard.y)>135)strong++;
              if(ink(x,guard.y*.5)<65)clear++;
            }
            if(strong<10||clear<6){good=false;break;}
          }
          if(good){
            out.structuralWalls=level.structuralWalls?.filter(t=>t!==one.t&&t!==two.t);
            out.rails=[...level.rails??[],{a:vertex(0,one.y),b:vertex(width,one.y),lip:true,widthPct:cell*.3*100/w}];
          }
        }
      }
      // A landing can be traced to a section stroke just outside the
      // facade. Require two parallel jambs joined by an actual opening,
      // and the same slab edge above and below it. Preserve all flights.
      for(const run of level.stairRuns??[]){
        const bridge=run?.exterior?.bridge;
        if(!bridge||bridge.length!==4)continue;
        const edge=bridge.map(px).filter(p=>X(p.x)<0&&X(p.x)>=-cell);
        if(edge.length!==2||abs(edge[0].x-edge[1].x)>.15)continue;
        const lo=min(...edge.map(p=>Y(p.y))),hi=max(...edge.map(p=>Y(p.y)));
        if(abs(hi-wall)>cell||hi-lo<8*cell||Y(side.y)<hi||Y(side.y)>hi+10*cell)continue;
        const within=(a:Point,b:Point)=>abs(a.x-b.x)<.2&&X(a.x)>0&&X(a.x)<cell;
        const opening=level.openings?.find(t=>{
          const a=px(t.a),b=px(t.b);
          return within(a,b)&&min(Y(a.y),Y(b.y))>lo&&max(Y(a.y),Y(b.y))<hi&&abs(a.y-b.y)>4*cell;
        });
        if(!opening)continue;
        const a=px(opening.a),b=px(opening.b);
        const joined=(p:Point,sign:number)=>level.structuralWalls?.some(t=>{
          const c=px(t.a),d=px(t.b);
          return within(c,d)&&min(Math.hypot(c.x-p.x,c.y-p.y),Math.hypot(d.x-p.x,d.y-p.y))<.5&&
            max((c.y-p.y)*sy*sign,(d.y-p.y)*sy*sign)>3*cell;
        });
        if(!joined(a,Math.sign((a.y-b.y)*sy))||!joined(b,Math.sign((b.y-a.y)*sy)))continue;
        const trim=new Set<number>();
        for(let j=1;j<outline.length;j++){
          const k=(i-dir*j+outline.length)%outline.length,p=outline[k];
          if(Y(p.y)<lo-cell){
            if(abs(X(p.x))>.2)trim.clear();
            break;
          }
          if(Y(p.y)>hi+10*cell||abs(X(p.x))>2*cell){trim.clear();break;}
          trim.add(k);
        }
        if(!trim.size||trim.size>24||trim.size>=slab.length-3)continue;
        const extended=bridge.map((p,k)=>{
          const a=px(p);
          if(!edge.some(q=>q.x===a.x&&q.y===a.y))return p;
          const b=px(bridge[(k+1)%4]),c=px(bridge[(k+3)%4]),near=abs(a.x-b.x)>.2?b:c;
          const slope=(near.y-a.y)/(near.x-a.x);
          return vertex(0,Y(a.y+(o.x-a.x)*slope));
        });
        if(!extended.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
        // Follow the sloping landing and its entry to the measured cap,
        // avoiding a triangular opening where the two end strokes meet.
        const entry=run.exterior?.entry.map(px).find(p=>X(p.x)>l&&X(p.x)<0&&
          Y(p.y)<=outer&&Y(p.y)>outer-2*cell);
        const tip=extended.map(px).find(p=>abs(X(p.x))<.1&&abs(Y(p.y)-wall)<cell);
        if(entry&&tip&&abs(Y(entry.y)-Y(tip.y))<abs(X(entry.x))*.65){
          rim[1]=vertex(0,Y(tip.y));
          rim.splice(1,0,vertex(X(entry.x),Y(entry.y)));
        }
        return {...out,footprints:footprints.map(q=>q===slab?q.filter((_,k)=>!trim.has(k)):q),
          stairRuns:level.stairRuns?.map(t=>t===run?{...t,exterior:{...run.exterior!,bridge:extended}}:t)};
      }
      return out;
    }
  }
  return level;
}
