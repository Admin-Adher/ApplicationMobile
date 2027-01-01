import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Frame={
  local:(p:Point)=>Point;
  P:(x:number,y:number)=>Point;
  inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;
  faint?:(x:number,y:number)=>boolean;
};
const {abs,min,max}=Math;

export function deluxeDetails(n:VolumeLevel,{local,P,inside,ink,faint}:Frame){
  const box=(points:Point[])=>{
    const q=points.map(local);
    const l=min(...q.map(p=>p.x)),t=min(...q.map(p=>p.y));
    const r=max(...q.map(p=>p.x)),b=max(...q.map(p=>p.y));
    return {l,t,r,b,x:(l+r)/2,y:(t+b)/2};
  };
  const room=(q:Point[])=>q.length===4&&inside(box(q));
  const beds=n.beds?.filter(room),stands=n.nightstands?.filter(room);
  const cabinets=n.wardrobes?.filter(room).map(box);
  const storage=cabinets?.filter(t=>t.b-t.t>55&&t.r-t.l<30);
  if((n.panelTracks?.length??0)>100||(n.slidingAccess?.length??0)>100||!beds?.length||beds.length>2||stands?.length!==2||storage?.length!==1||
    n.toilets?.filter(room).length!==1||n.baths?.filter(room).length!==1||!n.guestWallView)return n;
  const line=({a,b}:{a:Point;b:Point})=>{
    const {l,r,t,b:end,x,y}=box([a,b]);
    return r-l<end-t?{v:true,k:x,a:t,b:end}:{v:false,k:y,a:l,b:r};
  };
  const walls=n.guestWallView.map(line);
  const closet=storage[0],tracks=[...n.panelTracks??[]];
  const sliding=n.slidingAccess?.slice();
  const rails=(q:ReturnType<typeof line>)=>{
    let hits=0;
    for(let i=0;i<24;i++){
      const u=q.a+(q.b-q.a)*(i+.5)/24;
      if([-3,-2,-1,0,1,2,3].some(d=>q.v?ink(q.k+d,u):ink(u,q.k+d)))hits++;
    }
    return hits;
  };
  // Only an already detected access with a confirmed jamb at both
  // ends can acquire a sliding leaf. Never turn a bare gap into a door.
  for(const gap of n.slidingAccess??[]){
    const q=line(gap),width=q.b-q.a;
    if(width<21||width>34||!inside(box([gap.a,gap.b])))continue;
    const same=(z:typeof q)=>z.v===q.v&&abs(z.k-q.k)<4;
    const overlaps=(z:typeof q)=>same(z)&&q.a<z.b-3&&z.a<q.b-3;
    if(tracks.map(line).some(overlaps)||n.doors?.map(line).some(overlaps)||walls.some(overlaps))continue;
    const adjacent=q.v?abs(q.k-closet.x)>30&&abs(q.k-closet.x)<66&&
      q.a>closet.t-3&&q.a<closet.t+38&&q.b<closet.b-4:
      abs(q.k-closet.t)<8&&q.a>closet.r&&q.a-closet.r<20&&q.b-closet.r<50;
    if(!adjacent||!walls.some(z=>same(z)&&abs(z.b-q.a)<4)||!walls.some(z=>same(z)&&abs(z.a-q.b)<4))continue;
    if(!sliding||rails(q)<18)continue;
    const start=walls.find(z=>same(z)&&abs(z.b-q.a)<4)!;
    const end=walls.find(z=>same(z)&&abs(z.a-q.b)<4)!;
    const k=(start.k+end.k)/2;
    const point=(u:number)=>q.v?P(k,u):P(u,k);
    const fitted=abs(start.k-end.k)<1.5?{...gap,a:point(start.b),b:point(end.a)}:gap;
    sliding[sliding.indexOf(gap)]=fitted;
    tracks.push({...fitted,panels:1});
  }
  // An existing paired track supersedes only the collinear solid
  // fragment fully contained by its two end points.
  const view=n.guestWallView.filter(wall=>{
    const z=line(wall);
    return !tracks.some(track=>{
      if(track.panels===1||!inside(box([track.a,track.b])))return false;
      const t=line(track);
      return t.v===z.v&&abs(z.k-t.k)<2&&z.a>=t.a-1&&z.b<=t.b+1&&t.b-t.a>40&&
        n.slidingAccess?.map(line).some(s=>s.v===t.v&&abs(s.k-t.k)<2&&s.a>=t.a-2&&s.b<=t.b+2)&&rails(t)>=18;
    });
  });
  const units=stands.map(box).sort((a,b)=>a.y-b.y);
  const heads=beds.map(box).sort((a,b)=>a.y-b.y);
  const lamps=[...n.bedsideLights??[]],desk=[...n.deskLights??[]];
  const circle=(x:number,y:number)=>{
    let hits=0;
    for(let i=0;i<24;i++){
      const t=i*Math.PI/12;
      if([3.5,4.5,5.5].some(r=>ink(x+r*Math.cos(t),y+r*Math.sin(t))))hits++;
    }
    return hits;
  };
  const addLamp=(out:Point[][],x:number,y:number,r:number)=>{
    if(!out.some(q=>{const p=box(q);return abs(x-p.x)<7&&abs(y-p.y)<7;}))
      out.push([P(x-r,y-r),P(x+r,y-r),P(x+r,y+r),P(x-r,y+r)]);
  };
  const pair=units.map((a,i)=>{
    const y=a.b-a.t<18?a.y:i===0?a.b-6:a.t+6;
    return {x:a.x,y,r:min(6,(a.r-a.l)*.45,(a.b-a.t)*.45),hits:circle(a.x,y)};
  });
  if(abs(units[0].x-units[1].x)<5&&abs(units[0].b-heads[0].t)<10&&abs(units[1].t-heads[heads.length-1].b)<10&&
    pair.every(p=>p.r>4&&p.hits>=8)&&pair[0].hits+pair[1].hits>=24){
    for(const p of pair)addLamp(lamps,p.x,p.y,p.r);
    for(const q of n.consoles?.filter(room)??[]){
      const z=box(q);
      if(z.b-z.t<90||z.r-z.l<10||z.r-z.l>18||abs(z.x-closet.x)>75)continue;
      const y=z.b-(z.b-z.t<105?8:11);
      if(circle(z.x,y)>=9)addLamp(desk,z.x,y,5);
    }
  }
  // The long carpet continues under the settee. Require a second
  // short bedside rug, a matching sofa and the faint outer outline.
  const rugs=n.rugs?.map(q=>{
    if(!faint||!room(q)||beds.length!==1||n.rugs?.filter(room).length!==2)return q;
    const r=box(q),couch=n.sofas?.filter(room).map(box)[0];
    if(!couch||r.b-r.t<35||r.b-r.t>51||r.r-r.l<50||r.r-r.l>63||abs(couch.x-r.x)>30)return q;
    const up=couch.y<r.y,edge=couch.x<r.x?r.r:r.l;
    const from=up?r.t:r.b,to=up?couch.t-8:couch.b+8;
    if(abs(from-to)<50||abs(from-to)>82)return q;
    let hits=0;
    for(let i=0;i<30;i++)if([-2,-1,0,1,2].some(d=>faint(edge+d,from+(to-from)*(i+.5)/30)))hits++;
    if(hits<20)return q;
    return q.map(p=>{const a=local(p);return abs(a.y-from)<3?P(a.x,to):p;});
  });
  // A hatched rectangle beside the bath is a distinct fitting. Recover
  // its footprint only if all four edges and the interior ink survive.
  const marks=[...n.guestMarks??[]];
  const bath=box(n.baths.filter(room)[0]);
  if(bath.b-bath.t>40&&bath.b-bath.t<68&&faint){
    const toward=Math.sign(closet.x-bath.x);
    const origin=toward>0?bath.r:bath.l;
    const dark=(u:number,y:number)=>ink(origin+toward*u,y);
    const rows:number[]=[];
    for(let y=Math.round(bath.y);y<=bath.b+7;y++){
      let run=0;
      for(let x=8;x<=78;x++){
        run=dark(x,y)?run+1:0;
        if(run>=12){rows.push(y);break;}
      }
    }
    let found=rows.length>14;
    for(const t of rows)for(const b of rows){
      if(found||b-t<12||b-t>15)continue;
      const edges:number[]=[];
      for(let x=8;x<=74;x++){
        let support=0;
        for(let y=t;y<=b;y++)if(dark(x,y))support++;
        if(support>=b-t-1)edges.push(x);
      }
      for(const l of edges)for(const r of edges){
        if(found||r-l<12||r-l>31||!(r-l<=16||r-l>=25))continue;
        let border=0,fill=0;
        for(let x=l;x<=r;x++){
          if(dark(x,t)&&dark(x,b))border++;
          for(let y=t+2;y<=b-2;y++)if(faint(origin+toward*x,y))fill++;
        }
        const density=fill/((r-l+1)*(b-t-3));
        if(border<(r-l)*.86||density<.15||density>.82)continue;
        const x=origin+toward*l,u=origin+toward*r;
        const ring=[P(x,t),P(u,t),P(u,b),P(x,b)],a=box(ring);
        if(!ring.map(local).every(inside)||!n.wingFloors?.some(f=>f.patches.some(p=>{
          if(p.finish!=='bath')return false;
          const z=box(p.points);return a.x>=z.l&&a.x<=z.r&&a.y>=z.t&&a.y<=z.b;
        }))||marks.some(m=>{const z=box(m.ring);return abs(a.x-z.x)<9&&abs(a.y-z.y)<9;}))continue;
        if(walls.some(z=>z.v?z.k>a.l+1&&z.k<a.r-1&&z.b>a.t&&z.a<a.b:
          z.k>a.t+1&&z.k<a.b-1&&z.b>a.l&&z.a<a.r))continue;
        marks.push({kind:'block',ring});found=true;
      }
    }
  }
  return {...n,...(marks.length?{guestMarks:marks}:{}),slidingAccess:sliding,guestWallView:view,panelTracks:tracks,...(rugs?{rugs}:{}),
    ...(lamps.length?{bedsideLights:lamps}:{}),...(desk.length?{deskLights:desk}:{})};
}
