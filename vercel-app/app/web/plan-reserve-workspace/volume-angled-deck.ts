import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';
import {deckKitchen} from './volume-deck-kitchen';

// A pool may be beside a five-leaf slider even when the long, shared
// fascia was classified as a pair of solid walls instead of a guard.
// Check the entire assembly in the slider's frame, independently of any
// terraces already resolved on a different wing of the same sheet.
export function angledDeck(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,{sliders,footprints,structuralWalls:walls}=level;
  if(level.cover||level.purpose||!footprints?.length||footprints.length>128||!walls?.length||walls.length>900||
     !sliders?.length||sliders.length>64||!level.tables?.length||level.tables.length>80||
     !level.chairs?.length||level.chairs.length>160||
     !Number.isInteger(w)||!Number.isInteger(h)||w<900||h<600||w*h!==pixels.length||pixels.length>4e6||
     (level.terracePools?.length??0)!==(level.poolShelves?.length??0)||(level.terracePools?.length??0)>=12||
     (level.decks?.length??0)>=80||(level.fittings?.length??0)>318)return level;
  const {abs,min,max,hypot,floor}=Math;
  const onSlab=(p:Point)=>footprints.reduce((odd,q)=>odd!==insideRoom(p,q),false);
  for(const bay of sliders){
    if(bay.panels!==5)continue;
    for(const a of [bay.a,bay.b]){
      const b=a===bay.a?bay.b:bay.a;
      const dx=(b.x-a.x)*w/100,dy=(b.y-a.y)*h/100,len=hypot(dx,dy);
      if(!(len>165*w/2000&&len<190*w/2000))continue;
      // Local metres. The two margins, basin edges and shelf are all
      // independently required before accepting this width hypothesis.
      const span=.30+6.15+1.30+.40,u=len/span,c=dx/len,s=dy/len;
      const local=(t:Point)=>{
        const x=(t.x-a.x)*w/100,y=(t.y-a.y)*h/100;
        return {x:(c*x+s*y)/u,y:(c*y-s*x)/u};
      };
      const centre=(q:Point[])=>local({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
      const diners=level.chairs.filter(q=>q.length===4).map(centre);
      const meal=level.tables.filter(q=>q.length===4).map(centre).find(t=>
        t.x>1&&t.x<3&&t.y>1&&t.y<2.6&&diners.filter(p=>hypot(p.x-t.x,p.y-t.y)<1.4).length===6);
      if(!meal)continue;
      const point=(x:number,y:number)=>({x:a.x+(c*x-s*y)*u*100/w,y:a.y+(s*x+c*y)*u*100/h});
      const box=(x:number,y:number,m:number,n:number)=>[point(x,y),point(x+m,y),point(x+m,y+n),point(x,y+n)];
      const ink=(x:number,y:number)=>{
        const i=floor(a.x*w/100+(c*x-s*y)*u),j=floor(a.y*h/100+(s*x+c*y)*u);
        if(i<0||j<0||i>=w||j>=h)return 0;
        const z=pixels[i+j*w];
        return z>>>24<230?0:255-((z&255)+(z>>>8&255)+(z>>>16&255))/3;
      };
      const stroke=(x:number,y:number,m:number,n:number,threshold=25)=>{
        let hits=0;
        for(let i=0;i<40;i++){
          const t=(i+.5)/40,xx=x+t*m,yy=y+t*n;
          const ex=n?1/u:0,ey=m?1/u:0;
          if(max(ink(xx,yy),ink(xx+ex,yy+ey),ink(xx-ex,yy-ey))>=threshold)hits++;
        }
        return hits;
      };
      const outline=(x:number,y:number,m:number,n:number)=>min(stroke(x,y,m,0),
        stroke(x,y+n,m,0),stroke(x,y,0,n),stroke(x+m,y,0,n));
      const x=.30,y=3.60,deep=6.15,shelf=1.30,B=deep+shelf,D=2.40,end=y+D+.30;
      const basin=box(x,y,B,D);
      if(!basin.every(onSlab)||outline(x,y,B,D)<34||stroke(x+deep,y,0,D)<34||
         stroke(x+.3,y+D*.5,B-.6,0)>10||stroke(.2,end+.16,span-.4,0,120)<36||
         stroke(.2,end+.49,span-.4,0,70)>9||stroke(.2,end+.8,span-.4,0,120)<36)continue;
      const onDeck=(t:Point)=>{
        const q=local(t);return q.x>0&&q.x<span&&q.y>0&&q.y<end;
      };
      // Corner tests alone can miss an opening surrounded by slab.
      if(footprints.some(q=>q.some(t=>{
        const p=local(t);return p.x>.1&&p.x<span-.1&&p.y>.15&&p.y<end;
      })))continue;
      // Some rasters already resolve the guard, basin and shelf upstream.
      // Match the pair by all eight corners, preserving its original index.
      const step=box(x+deep,y,shelf,D);
      const same=(q:Point[],target:Point[])=>q.length===4&&q.every((p,i)=>{
        const v=local(p),t=local(target[i]);return hypot(v.x-t.x,v.y-t.y)<.045;
      });
      const pools=level.terracePools??[],shelves=level.poolShelves??[];
      const known=pools.findIndex((q,i)=>same(q,basin)&&same(shelves[i],step));
      const overlaps=(q:Point[])=>q.some(onDeck)||insideRoom(point(span/2,y+D/2),q);
      if(level.decks?.some(overlaps)||pools.some((q,i)=>i!==known&&(overlaps(q)||overlaps(shelves[i]))))continue;
      // Permit only the two long coincident bands and a short overlapping
      // trace at a corner. Preserve all parts serving neighbouring rooms.
      const pieces:NonNullable<VolumeLevel['structuralWalls']>=[],bands=new Set<number>();
      const ends=(line:{a:Point;b:Point})=>[local(line.a),local(line.b)].sort((p,q)=>p.x-q.x);
      const crosses=([p,q]:Point[])=>p.x<span-.14&&q.x>.14&&max(p.y,q.y)>.15&&min(p.y,q.y)<end+.92;
      const guard=known<0?undefined:level.rails?.find(line=>{
        const [p,q]=ends(line);
        return abs(p.x)<.05&&abs(q.x-span)<.05&&abs(p.y-q.y)<.04&&abs(p.y-end-.14)<.06;
      });
      const rails=(level.rails??[]).filter(q=>q!==guard);
      if([...sliders,...level.doors??[],...level.openings??[],...level.passages??[],...rails]
        .some(line=>crosses(ends(line))))continue;
      let blocked=false;
      for(const line of walls){
        const [p,q]=ends(line);
        if(!crosses([p,q])){pieces.push(line);continue;}
        const band=abs(p.y-end-.16)<.11?1:abs(p.y-end-.8)<.11?2:0;
        const corner=band===1&&p.x>span-.5&&q.x>=span&&q.x-span<.5;
        if(line.widthPct||!band||abs(p.y-q.y)>.10||!corner&&(p.x>.1||q.x<span-.1||bands.has(band))){
          blocked=true;break;
        }
        if(corner)continue;
        bands.add(band);
        const at=(t:number)=>point(t,p.y+(q.y-p.y)*(t-p.x)/(q.x-p.x));
        if(p.x<-.1)pieces.push({a:at(p.x),b:at(0)});
        if(q.x>span+.1)pieces.push({a:at(span),b:at(q.x)});
      }
      if(blocked||bands.size!==(guard?0:2))continue;
      const occupied=[...level.chairs,...level.tables,...level.loungers??[],...level.sideTables??[],
        ...level.coffeeTables??[],...level.lowTables??[],...(level.fittings??[]).map(f=>f.ring)];
      const conflict=(q:Point[])=>{
        const [p,,r]=q.map(local);
        return occupied.some(shape=>{
          const pts=shape.map(local);
          return pts.length>0&&
            min(...pts.map(t=>t.x))<max(p.x,r.x)&&max(...pts.map(t=>t.x))>min(p.x,r.x)&&
            min(...pts.map(t=>t.y))<max(p.y,r.y)&&max(...pts.map(t=>t.y))>min(p.y,r.y);
        });
      };
      if(conflict(basin))continue;
      const result:VolumeLevel={...level,structuralWalls:pieces,
        decks:[...level.decks??[],[point(0,0),point(0,end),point(span,end),point(span,0)]],
        ...(guard?{rails}:{}),
        ...(known<0?{terracePools:[...pools,basin],poolShelves:[...shelves,step]}:{})};
      // The inlet symbol is a separate, sometimes partly obscured mark.
      if(stroke(x,y-.66,.60,0)>32&&stroke(x,y-.66,0,.66)>26&&stroke(x+.60,y-.66,0,.66)>20&&
        !level.poolFittings?.some(q=>q.some(onDeck)))
        result.poolFittings=[...level.poolFittings??[],box(x,y-.66,.60,.66)];
      // Paired one-by-two metre seats. Both cushion seams and all four
      // edges of each seat must be visible. Check the table separately.
      const seat=(m:number,n:number)=>min(outline(m,n,1,2),stroke(m,n+.55,1,0),stroke(m,n+.80,1,0));
      const matches:Point[]=[];
      for(let j=0;j<=20;j++)for(let i=0;i<=32;i++){
        const m=4.2+i*.025,n=.6+j*.025;
        if(stroke(m,n+.55,1,0)>=35&&seat(m,n)>=35&&seat(m+1.61,n)>=35)matches.push({x:m,y:n});
      }
      if(matches.length){
        // Centre the fitted outlines within the antialiasing band.
        const m=matches.reduce((v,t)=>v+t.x,0)/matches.length,n=matches.reduce((v,t)=>v+t.y,0)/matches.length;
        if(matches.some(t=>hypot(t.x-m,t.y-n)>.10))return result;
        const seats=[m,m+1.61].map(k=>box(k,n,1,2).reverse());
        if(seats.some(q=>!q.every(onSlab)||conflict(q)))return result;
        result.fittings=[...level.fittings??[],...seats.map(ring=>({kind:'deckChair' as const,ring,room:'',poolCushion:true}))];
        const tx=m+1.055,ty=n+.20,table=box(tx,ty,.50,.50);
        if((level.coffeeTables?.length??0)<80&&outline(tx,ty,.50,.50)>=34&&table.every(onSlab)&&!conflict(table))
          result.coffeeTables=[...level.coffeeTables??[],table];
      }
      return deckKitchen(result,{point,local,stroke,unit:u*100/w});
    }
  }
  return level;
}
