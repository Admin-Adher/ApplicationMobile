import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point, PlanFeature } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Span={offset:number};
type Furnishing={loungers:Point[][];tables:Point[][]};

// Measure each detached unit in its own glazing axes. A side can be
// nearly invisible in a global direction vote. Accept only strokes that
// run between their two junctions, never the projected box by itself.
export function refinePerimeters(sheet:SheetPixels, footprints:Point[][], walls:WallTrace[],
  sliders:WallTrace[], stairs:Point[][], rails:WallTrace[], rooms:PlanFeature[], furniture?:Furnishing){
  const original={footprints,walls,rails,decks:[] as Point[][]};
  const {width:w,height:h,pixels}=sheet,extent=Math.max(w,h);
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<200||extent>2400||w*h>4000000||
    pixels.length!==w*h||!walls.length||walls.length>480||!sliders.length||sliders.length>80||
    footprints.length<2||footprints.length>32||rooms.length>512||stairs.length>32||rails.length>200||
    footprints.reduce((n,r)=>n+r.length,0)>4096||footprints.some(r=>r.length<3||!r.every(valid))||
    [...walls,...sliders,...rails].some(l=>!valid(l.a)||!valid(l.b)))return original;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const rings=footprints.map(r=>r.map(px));
  const signed=(r:Point[])=>r.reduce((n,p,i)=>{
    const q=r[(i+1)%r.length];return n+(p.x*q.y-p.y*q.x)/2;
  },0);
  const large=rings.filter(r=>signed(r)>w*h*.004);
  if(large.length<2||large.length>12)return original;
  const fixed=footprints.slice(),decks:Point[][]=[];
  let structure=walls,edges=rails;
  const centres=(objects:Point[][]=[])=>objects.slice(0,100).filter(r=>r.length===4&&r.every(valid)).map(r=>
    px({x:(r[0].x+r[2].x)/2,y:(r[0].y+r[2].y)/2}));
  const benches=centres(furniture?.loungers),tables=centres(furniture?.tables);
  const buffer=Math.max(4,Math.round(extent*.006));
  const radius=Math.max(1,Math.round(extent*.001));
  let budget=24_000_000;
  for(const ring of large){
    const index=rings.indexOf(ring);
    let repaired=false;
    // Keep an independently verified rear wall even if the terrace
    // tracing fails, e.g. when only one balcony return is legible.
    let rear:WallTrace|undefined;
    for(const panel of sliders){
      if(repaired || budget<0)break;
      const p=px(panel.a),q=px(panel.b);
      const len=Math.hypot(p.x-q.x,p.y-q.y);
      if(len<extent*.028)continue;
      const sign=q.x>=p.x?1:-1;
      const heading=Math.atan2((q.y-p.y)*sign,(q.x-p.x)*sign);
      for(const delta of [0,-1,1,-2,2]){
        const angle=heading+delta*Math.PI/180;
        const c=Math.cos(angle),s=Math.sin(angle);
        const local=(r:Point)=>({x:(r.x-p.x)*c+(r.y-p.y)*s,y:(r.y-p.y)*c-(r.x-p.x)*s});
        const at=(x:number,y:number)=>({x:p.x+x*c-y*s,y:p.y+x*s+y*c});
        const point=(x:number,y:number)=>{
          const u=at(x,y);return {x:u.x*100/w,y:u.y*100/h};
        };
        const path=ring.map(local);
        const xs=path.map(t=>t.x),ys=path.map(t=>t.y);
        const l=Math.round(Math.min(...xs)),r=Math.round(Math.max(...xs));
        const t=Math.round(Math.min(...ys)),b=Math.round(Math.max(...ys));
        const width=r-l,height=b-t;
        const onDeck=(v:Point)=>v.x>=l-buffer&&v.x<=r+buffer&&v.y>0&&v.y<b+buffer;
        const furnished=benches.map(local).some(seat=>onDeck(seat)&&tables.map(local).some(table=>
          onDeck(table)&&Math.abs(table.x-seat.x)>width*.3&&Math.abs(table.y-seat.y)<b*.38));
        if(delta&&!furnished)break;
        const margin=furnished?Math.round(buffer*1.7):buffer;
        if(width<extent*.05||width>extent*.24||height<width*.82||height>width*2.7||
          b<height*.12||b>height*.34||len<width*.32||l>margin||r< -margin||
          sign*len<l-margin||sign*len>r+margin||signed(ring)<(furnished?.61:.76)*width*height)continue;
        const inside=(other:Point)=>{
          const v=local(other);return v.x>l-margin&&v.x<r+margin&&v.y>t-margin&&v.y<b+margin;
        };
        // A tiny hole in a bathroom must not veto an unrelated rear
        // facade. Keep every interior ring verbatim, including small voids.
        const nested=rings.filter(other=>other!==ring&&other.some(inside));
        if(nested.some(other=>signed(other)>=0||Math.abs(signed(other))>.03*width*height))continue;
        const edited=rooms.filter(m=>m.confirmed&&(inside(px(m))||m.polygon?.some(v=>inside(px(v)))));
        if(!furnished&&(edited.length||rooms.filter(m=>m.kind==='room'&&!m.axis&&inside(px(m))).length<2))continue;
        const inspect=(vertical:boolean,base:number,a:number,z:number,thin=false):Span|undefined=>{
          if(z<=a||budget<0)return;
          let best=0,offset:number|undefined;
          const rad=furnished?radius+1:radius;
          for(let shift=-margin;shift<=margin;shift++){
            let dark=0,miss=0,gap=0,dense=0;
            budget-=(z-a+1)*(2*rad+1);
            for(let k=a;k<=z;k++){
              let n=0;
              for(let d=-rad;d<=rad;d++){
                const v=vertical?at(base+shift+d,k):at(k,base+shift+d);
                if(v.x<0||v.x>=w||v.y<0||v.y>=h)continue;
                const color=pixels[Math.floor(v.y)*w+Math.floor(v.x)];
                if((color&255)+(color>>>8&255)+(color>>>16&255)<3*(furnished?205:185))n++;
              }
              if(!n){miss++;if(++gap>radius)break;}
              else gap=0;
              if(n>=2)dense++;
              dark+=Math.min(3,n);
            }
            const size=z-a+1,score=dark-Math.abs(shift)*.4;
            if(gap<=radius&&miss<=size*.035&&dense>=size*(thin?.46:furnished?.62:.72)&&score>best){
              best=score;offset=base+shift;
            }
          }
          if(offset!==undefined)return {offset};
        };
        const inset=Math.max(3,Math.round(margin*.6));
        const left=inspect(true,l,t+inset,-inset),right=inspect(true,r,t+inset,-inset);
        // A terrace is a separate observation. Validate all three of
        // its strokes without conditioning them on the rear wall.
        const aSide=inspect(true,l,inset,b-inset,true),bSide=inspect(true,r,inset,b-inset,true);
        const x=left?.offset??aSide?.offset??l,u=right?.offset??bSide?.offset??r;
        const front=aSide&&bSide?inspect(false,b,x+inset,u-inset,true):undefined;
        const end=front?.offset??b;
        let start=x,stop=u;
        let back=inspect(false,t,x+inset,u-inset);
        // The unroofed end of an exterior stair is deliberately open.
        // Test the shorter rear edge only if a measured flight meets it.
        if(!back)for(const run of stairs){
          if(run.length!==4||!run.every(valid))continue;
          const flight=run.map(v=>local(px(v)));
          const a=Math.min(...flight.map(v=>v.x)),z=Math.max(...flight.map(v=>v.x));
          if(Math.abs(Math.min(...flight.map(v=>v.y))-t)>margin*3||z-a>width*.32)continue;
          if(Math.abs(a-x)<margin*1.6){
            const found=inspect(false,t,Math.round(z)+radius,u-inset);
            if(found){start=Math.round(z);back=found;break;}
          }else if(Math.abs(z-u)<margin*1.6){
            const found=inspect(false,t,x+inset,Math.round(a)-radius);
            if(found){stop=Math.round(a);back=found;break;}
          }
        }
        if(back&&!rear&&!edited.length){
          // Locate both printed corners on the same scan, independently
          // of a cut-out along either of the long sides.
          const edge=back.offset;
          const a=inspect(true,l,edge+radius,edge+Math.round(height*.19));
          const z=inspect(true,r,edge+radius,edge+Math.round(height*.19));
          if(a&&z){
            const from=start===x?a.offset:start,to=stop===u?z.offset:stop;
            const line={a:point(from,edge),b:point(to,edge)};
            if(valid(line.a)&&valid(line.b))rear=line;
          }
        }
        if(!back||!left||!right||!front)continue;
        const y=back.offset;
        const outline=[point(x,y),point(u,y),point(u,end),point(x,end)];
        const internal=(m:Point)=>{
          const v=local(m);
          return v.x>x&&v.x<u&&v.y>y&&v.y<end;
        };
        if(!outline.every(valid)||nested.some(other=>!other.every(internal))||
          edited.some(m=>!m.polygon?.length||!m.polygon.every(v=>internal(px(v)))))continue;
        const returns=[{a:point(start,y),b:point(stop,y)},{a:point(x,y),b:point(x,0)},{a:point(u,y),b:point(u,0)}];
        const deck=[point(x,0),point(x,end),point(u,end),point(u,0)];
        const near=(v:Point)=>v.x>=x-margin&&v.x<=u+margin&&v.y>=y-margin&&v.y<=end+margin;
        // A second wall may run just inside the perimeter. A one-pixel
        // shift of the slab mask must not erase a separately printed run
        // ending at a cross wall or the glazing line. Keep only the original
        // trace, never extend it through a break or add a projected wall.
        const independent=(line:WallTrace)=>{
          const a=local(px(line.a)),d=local(px(line.b));
          const axis=(a.x+d.x)*.5,edge=axis<(x+u)*.5?x:u;
          const gap=Math.abs(edge-axis),lo=Math.min(a.y,d.y),hi=Math.max(a.y,d.y);
          if(Math.abs(a.x-d.x)>1||axis<=x||axis>=u||gap<Math.max(5,buffer-radius)||gap>buffer||
             hi-lo<buffer*6||lo<y-radius||hi>radius||Math.min(Math.abs(lo-y),Math.abs(hi))>radius||
             (budget-=64*11)<0)return false;
          let both=0,clear=0;
          for(let i=0;i<64;i++){
            const t=lo+(hi-lo)*(i+.5)/64;
            const shade=(s:number)=>{
              const p=at(s,t);
              if(p.x<0||p.x>=w||p.y<0||p.y>=h)return 255;
              const v=pixels[Math.floor(p.y)*w+Math.floor(p.x)];
              return ((v&255)+(v>>>8&255)+(v>>>16&255))/3;
            };
            const stroke=(s:number)=>Math.min(shade(s-1),shade(s),shade(s+1))<145;
            if(!stroke(edge)||!stroke(axis))continue;
            both++;
            let white=0;
            for(let k=-2;k<=2;k++)if(shade(edge+(axis-edge)*(.5+.08*k))>190)white++;
            if(white>=4)clear++;
          }
          return both>=60&&clear>=38;
        };
        // Remove only duplicates on these measured edges. A perpendicular
        // partition, a short jamb or a real discontinuity must survive.
        const duplicate=(line:WallTrace)=>{
          const a=local(px(line.a)),d=local(px(line.b));
          if(!near(a)||!near(d))return false;
          const along=(f:number,g:number,target:number)=>Math.max(Math.abs(f-target),Math.abs(g-target))<=buffer;
          if(Math.abs(a.x-d.x)<Math.abs(a.y-d.y)*.18)return along(a.x,d.x,x)||along(a.x,d.x,u);
          if(Math.abs(a.y-d.y)<Math.abs(a.x-d.x)*.18)return along(a.y,d.y,end)||
            (along(a.y,d.y,y)&&Math.min(a.x,d.x)>=start-margin&&Math.max(a.x,d.x)<=stop+margin);
          return false;
        };
        const kept=structure.filter(line=>!duplicate(line)||independent(line));
        structure=[...kept,...returns];
        edges=edges.filter(line=>!duplicate(line));
        decks.push(deck);
        fixed[index]=outline;
        repaired=true;
        break;
      }
    }
    if(!repaired&&rear){
      const a=px(rear.a),b=px(rear.b),dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
      const sameEdge=(v:Point)=>{
        const k=px(v),x=k.x-a.x,y=k.y-a.y;
        const t=(dx*x+dy*y)/len;
        return t>=-buffer&&t<=len+buffer&&Math.abs(dx*y-dy*x)<buffer*len*.6;
      };
      structure=[...structure.filter(l=>!sameEdge(l.a)||!sameEdge(l.b)),rear];
    }
  }
  return structure!==walls&&structure.length<=480&&edges.length<=200?{walls:structure,footprints:fixed,rails:edges,decks}:original;
}
