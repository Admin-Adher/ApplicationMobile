import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point, PlanFeature } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Span={offset:number};

// Measure each detached unit in its own glazing axes. A side can be
// nearly invisible in a global direction vote. Accept only strokes that
// run between their two junctions, never the projected box by itself.
export function refinePerimeters(sheet:SheetPixels, footprints:Point[][], walls:WallTrace[],
  sliders:WallTrace[], stairs:Point[][], rails:WallTrace[], rooms:PlanFeature[]){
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
  const margin=Math.max(4,Math.round(extent*.006));
  const radius=Math.max(1,Math.round(extent*.001));
  for(const ring of large){
    const index=rings.indexOf(ring);
    for(const panel of sliders){
      const p=px(panel.a),q=px(panel.b);
      const len=Math.hypot(p.x-q.x,p.y-q.y);
      if(len<extent*.028)continue;
      const sign=q.x>=p.x?1:-1;
      const c=(q.x-p.x)*sign/len,s=(q.y-p.y)*sign/len;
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
      if(width<extent*.05||width>extent*.24||height<width*.82||height>width*2.7||
        b<height*.12||b>height*.34||len<width*.32||l>margin||r< -margin||
        sign*len<l-margin||sign*len>r+margin||signed(ring)<.76*width*height)continue;
      const inside=(other:Point)=>{
        const v=local(other);return v.x>l-margin&&v.x<r+margin&&v.y>t-margin&&v.y<b+margin;
      };
      // A courtyard, another outline, or a confirmed room edit takes
      // precedence over any automatic perimeter correction.
      if(rings.some(other=>other!==ring&&other.some(inside))||
        rooms.some(m=>m.confirmed&&(inside(px(m))||m.polygon?.some(v=>inside(px(v))))))continue;
      if(rooms.filter(m=>m.kind==='room'&&!m.axis&&inside(px(m))).length<2)continue;
      const inspect=(vertical:boolean,base:number,a:number,z:number,thin=false):Span|undefined=>{
        let best=0,offset:number|undefined;
        for(let shift=-margin;shift<=margin;shift++){
          let dark=0,miss=0,gap=0,dense=0;
          for(let k=a;k<=z;k++){
            let n=0;
            for(let d=-radius;d<=radius;d++){
              const v=vertical?at(base+shift+d,k):at(k,base+shift+d);
              if(v.x<0||v.x>=w||v.y<0||v.y>=h)continue;
              const color=pixels[Math.floor(v.y)*w+Math.floor(v.x)];
              if((color&255)+(color>>>8&255)+(color>>>16&255)<3*185)n++;
            }
            if(!n){miss++;if(++gap>radius)break;}
            else gap=0;
            if(n>=2)dense++;
            dark+=Math.min(3,n);
          }
          const size=z-a+1,score=dark-Math.abs(shift)*.4;
          if(gap<=radius&&miss<=size*.035&&dense>=size*(thin?.46:.72)&&score>best){
            best=score;offset=base+shift;
          }
        }
        if(offset!==undefined)return {offset};
      };
      const inset=Math.max(3,Math.round(margin*.6));
      const left=inspect(true,l,t+inset,-inset),right=inspect(true,r,t+inset,-inset);
      if(!left||!right)continue;
      const x=left.offset,u=right.offset;
      const front=inspect(false,b,x+inset,u-inset,true);
      if(!front||!inspect(true,l,inset,b-inset,true)||!inspect(true,r,inset,b-inset,true))continue;
      const end=front.offset;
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
      if(!back)continue;
      const y=back.offset;
      const outline=[point(x,y),point(u,y),point(u,end),point(x,end)];
      if(!outline.every(valid))continue;
      const returns=[{a:point(start,y),b:point(stop,y)},{a:point(x,y),b:point(x,0)},{a:point(u,y),b:point(u,0)}];
      const deck=[point(x,0),point(x,end),point(u,end),point(u,0)];
      const near=(v:Point)=>v.x>=x-margin&&v.x<=u+margin&&v.y>=y-margin&&v.y<=end+margin;
      // Remove only duplicates on these measured edges. A perpendicular
      // partition, a short jamb or a real discontinuity must survive.
      const duplicate=(line:WallTrace)=>{
        const a=local(px(line.a)),d=local(px(line.b));
        if(!near(a)||!near(d))return false;
        const along=(f:number,g:number,target:number)=>Math.max(Math.abs(f-target),Math.abs(g-target))<=margin;
        if(Math.abs(a.x-d.x)<Math.abs(a.y-d.y)*.18)return along(a.x,d.x,x)||along(a.x,d.x,u);
        if(Math.abs(a.y-d.y)<Math.abs(a.x-d.x)*.18)return along(a.y,d.y,end)||
          (along(a.y,d.y,y)&&Math.min(a.x,d.x)>=start-margin&&Math.max(a.x,d.x)<=stop+margin);
        return false;
      };
      const kept=structure.filter(line=>!duplicate(line));
      structure=[...kept,...returns];
      edges=edges.filter(line=>!duplicate(line));
      decks.push(deck);
      fixed[index]=outline;
      break;
    }
  }
  return decks.length&&structure.length<=480&&edges.length<=200?{walls:structure,footprints:fixed,rails:edges,decks}:original;
}
