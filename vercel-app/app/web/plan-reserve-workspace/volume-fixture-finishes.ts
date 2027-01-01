import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {Finish} from './volume-room-finish';
export type FixtureFinish={finish:Finish;points:Point[];printed?:true;localGrid?:true;gridId?:number};
// Material regions only. Close verified access spans on a temporary grid,
// then look for enclosed components containing corroborating furniture.
export function fixtureFinishes(level:VolumeLevel):FixtureFinish[]{
  const out:FixtureFinish[]=[];
  for(const halo of [1,2,3]){
    const next=regions(level,halo);
    for(const f of next){
      const [a,,b]=f.points;
      if(out.some(q=>{const [c,,d]=q.points;return c.x<=a.x&&c.y<=a.y&&d.x>=b.x&&d.y>=b.y;}))continue;
      if(out.some(q=>{const [c,,d]=q.points;return q.finish!==f.finish&&Math.min(b.x,d.x)-Math.max(a.x,c.x)>.15&&Math.min(b.y,d.y)-Math.max(a.y,c.y)>.15;}))continue;
      out.push(f);
    }
  }
  // Straighten the perimeter of a verified, rotated sleeping bay. Keep
  // the same winding as the grid to avoid punching holes in overlaps.
  for(const [finish,quads] of [['bedroom',level.bedroomInsets],['kitchen',level.kitchenInsets],['bath',level.bathInsets],['laundry',level.laundryInsets],['kitchen',level.utilityInsets],['living',level.livingInsets]] as const)if(quads===level.utilityInsets||quads===level.livingInsets||finish==='bath'||finish==='laundry'||out.some(f=>f.finish===finish))for(const q of quads??[]){
    if(q.length!==4||!q.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))continue;
    const [a,b,,d]=q;
    const cross=(b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x);
    out.push({finish,points:cross<0?q.slice().reverse():q});
  }
  const areas=[level.measuredFloors,...(level.wingFloors?.slice(0,12)??[])];
  for(const [gridId,traced] of areas.entries()){
    if(traced&&traced.outline.length>=3&&traced.outline.length<=64&&traced.patches.length<=120&&
      traced.patches.every(q=>q.points.length===4&&q.points.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))){
      // Omit coarse grid cells only in the independently traced footprint.
      for(let i=out.length-1;i>=0;i--){
        const [a,,b]=out[i].points,x=(a.x+b.x)/2,y=(a.y+b.y)/2;
        if(traced.outline.reduce((v,p,j)=>{
          const q=traced.outline[(j+1)%traced.outline.length];
          return v!==((p.y>y)!==(q.y>y)&&x<p.x+(q.x-p.x)*(y-p.y)/(q.y-p.y));
        },false))out.splice(i,1);
      }
      out.push(...(gridId?traced.patches.map(q=>({...q,gridId})):traced.patches));
    }
  }
  return out.length<=2400?out:[];
}
function regions(level:VolumeLevel,halo:number):FixtureFinish[]{
  if(level.purpose||level.cover||!level.structuralWalls?.length||!level.footprints?.length||
    !level.beds?.length||!level.fittings?.some(f=>f.kind==='wcBowl')||
    level.rooms.some(r=>r.kind==='room'&&!r.candidate&&!r.reference&&!r.inferred&&!r.learned)||
    !(level.width>0&&level.height>0))return [];
  const W=800,H=Math.round(W*level.height/level.width);
  if(H<200||H>1000)return [];
  const grid=new Int32Array(W*H),q=new Int32Array(grid.length);
  const x=(p:Point)=>Math.round(p.x*W/100),y=(p:Point)=>Math.round(p.y*H/100);
  const inside=(p:Point,r:Point[])=>r.reduce((v,a,i)=>{
    const b=r[(i+1)%r.length];return v!==((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y));
  },false);
  const walls=[level.structuralWalls,level.doors,level.passages,level.sliders,level.openings,level.panelTracks,level.swingPairs,
    level.slidingAccess,level.suiteAccess,level.sideAccess,level.halls].flatMap(a=>a??[]);
  if(walls.length>1000)return [];
  const line=(a:Point,b:Point)=>{
    let ax=x(a),ay=y(a),bx=x(b),by=y(b),n=Math.max(Math.abs(ax-bx),Math.abs(ay-by),1);
    if(![ax,ay,bx,by].every(Number.isFinite)||n>2*W)return;
    for(let i=0;i<=n;i++){
      const u=Math.round(ax+(bx-ax)*i/n),v=Math.round(ay+(by-ay)*i/n);
      // A one-cell halo closes raster aliasing at wall junctions only.
      for(let j=-halo;j<=halo;j++)for(let k=-halo;k<=halo;k++)if(u+j>=0&&u+j<W&&v+k>=0&&v+k<H)grid[(v+k)*W+u+j]=-1;
    }
  };
  for(const {a,b} of walls)line(a,b);
  for(const ring of level.footprints)for(let i=0;i<ring.length;i++)line(ring[i],ring[(i+1)%ring.length]);
  const seed=(r:Point[])=>({x:r.reduce((n,p)=>n+p.x,0)/r.length,y:r.reduce((n,p)=>n+p.y,0)/r.length});
  const groups:{finish:Finish;p:Point}[]=[
    ...level.beds.map(r=>({finish:'bedroom' as const,p:seed(r)})),
    ...level.fittings.filter(f=>['wcBowl','bidetBowl','vanitySingle','vanityDouble','vanityRight','washBasin','bathTub','shower'].includes(f.kind)).map(f=>({finish:'bath' as const,p:seed(f.showerFloor??f.ring)})),
    ...[...level.baths??[],...level.basins??[],...level.toilets??[],...level.bidets??[]].map(r=>({finish:'bath' as const,p:seed(r)})),
    ...level.kitchens?.map(k=>({finish:'kitchen' as const,p:seed(k.top)}))??[],
    ...level.sofas?.map(r=>({finish:'living' as const,p:seed(r)}))??[],
    ...level.wardrobes?.map(r=>({finish:'closet' as const,p:seed(r)}))??[]
  ];
  const seeds=new Map<number,Set<Finish>>();
  for(const {p,finish} of groups){
    if(!level.footprints.reduce((v,r)=>v!==inside(p,r),false))continue;
    const u=x(p),v=y(p);let best=-1,dd=Infinity;
    for(let j=-3;j<=3;j++)for(let k=-3;k<=3;k++){
      if(u+j<0||u+j>=W||v+k<0||v+k>=H)continue;
      let at=(v+k)*W+u+j,d=j*j+k*k;
      if(grid[at]===0&&d<dd){best=at;dd=d;}
    }
    if(best>=0){const t=seeds.get(best)??new Set<Finish>();t.add(finish);seeds.set(best,t);}
  }
  // The grid expands each wall by a whole cell at both sides. Trim
  // finish edges to the measured backing, including at a T junction
  // where a short crosspiece can otherwise leave a one-cell notch.
  const backs=(level.structuralWalls??[]).flatMap(w=>{
    if(!w.widthPct)return [];
    const u=w.a.x*W/100,v=w.a.y*H/100,d=w.b.x*W/100,e=w.b.y*H/100;
    const half=w.widthPct*W/200;
    if(Math.abs(u-d)<.01&&Math.abs(v-e)>1)return [{vertical:true,at:u,l:Math.min(v,e),r:Math.max(v,e),half}];
    if(Math.abs(v-e)<.01&&Math.abs(u-d)>1)return [{vertical:false,at:v,l:Math.min(u,d),r:Math.max(u,d),half}];
    return [];
  });
  const flush=(edge:number,lo:number,hi:number,vertical:boolean,dir:number)=>{
    let best=edge,dist=Infinity;
    for(const w of backs){
      if(w.vertical!==vertical||w.l>lo+1||w.r<hi-1)continue;
      const gap=(edge-w.at)*dir-w.half;
      if(gap>0&&gap<1.46&&gap<dist){best=w.at+dir*w.half*.65;dist=gap;}
    }
    return best;
  };
  const out:FixtureFinish[]=[];
  let id=0;
  for(const start of seeds.keys()){
    if(grid[start]!==0)continue;
    let n=1,leak=false,l=W,r=0,t=H,b=0;
    const kinds=new Set<Finish>();q[0]=start;grid[start]=++id;
    for(let i=0;i<n;i++){
      const at=q[i],u=at%W,v=Math.floor(at/W);
      l=Math.min(l,u);r=Math.max(r,u);t=Math.min(t,v);b=Math.max(b,v);
      for(const k of seeds.get(at)??[])kinds.add(k);
      if(!u||!v||u===W-1||v===H-1)leak=true;
      for(const next of [u>0?at-1:-1,u<W-1?at+1:-1,v>0?at-W:-1,v<H-1?at+W:-1]){
        if(next>=0&&grid[next]===0){grid[next]=id;q[n++]=next;}
      }
    }
    if(kinds.size===2&&kinds.has('bedroom')&&kinds.has('closet'))kinds.delete('closet');
    if(kinds.size===2&&kinds.has('living')&&kinds.has('kitchen'))kinds.delete('kitchen');
    if(leak||kinds.size!==1||n<22||n>W*H*.025||r-l<4||b-t<4||n<(r-l+1)*(b-t+1)*.52)continue;
    const finish=[...kinds][0];
    if(finish==='bath'&&n>W*H*.008)continue;
    // Run-length rectangles overlap by half a cell to reach the wall
    // centreline and eliminate anti-aliased gaps. Clip to actual slab in paint.
    const active=new Map<string,{u:number;v:number;end:number;bottom:number}>();
    const rects:{u:number;v:number;end:number;bottom:number}[]=[];
    for(let v=t;v<=b;v++){
      const keys=new Set<string>();
      for(let u=l;u<=r;u++){
        if(grid[v*W+u]!==id)continue;
        let end=u;while(end<r&&grid[v*W+end+1]===id)end++;
        const key=u+','+end;keys.add(key);
        const item=active.get(key);
        if(item)item.bottom=v;else active.set(key,{u,v,end,bottom:v});
        u=end;
      }
      for(const [key,item] of active)if(!keys.has(key)){rects.push(item);active.delete(key);}
    }
    rects.push(...active.values());
    if(out.length+rects.length>2400)break;
    for(const {u,v,end,bottom} of rects){
      const a=flush(u-halo,v,bottom,true,1)*100/W,c=flush(end+halo,v,bottom,true,-1)*100/W;
      const d=flush(v-halo,u,end,false,1)*100/H,e=flush(bottom+halo,u,end,false,-1)*100/H;
      out.push({finish,points:[{x:a,y:d},{x:c,y:d},{x:c,y:e},{x:a,y:e}]});
    }
  }
  return out;
}
