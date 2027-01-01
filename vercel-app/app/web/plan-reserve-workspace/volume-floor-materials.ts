import type {Finish} from './volume-room-finish';
import type {ProjectedFloor} from './volume-geometry';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

// Display palette only. No material, tile size or quantity enters the plan.
export const finishes={
  bath:    {color:'#c7dbd8',cols:4,rows:4,fr:'Salle de bains et WC',en:'Bathroom and WC',es:'Baño y aseo'},
  bedroom: {color:'#e4c49f',cols:2,rows:12,fr:'Chambre',en:'Bedroom',es:'Dormitorio'},
  kitchen: {color:'#c4c5c2',cols:3,rows:6,fr:'Cuisine',en:'Kitchen',es:'Cocina'},
  living:  {color:'#eadbba',cols:2,rows:2,fr:'Salon',en:'Living room',es:'Sala de estar'},
  laundry: {color:'#b8cbdf',cols:8,rows:8,fr:'Laverie',en:'Laundry',es:'Lavandería'},
  closet:  {color:'#cdaa88',cols:2,rows:16,fr:'Dressing',en:'Closet',es:'Vestidor'},
  terrace: {color:'#dbbba9',cols:4,rows:6,fr:'Terrasse',en:'Terrace',es:'Terraza'},
};

// Small seamless samples, generated lazily once per finish. All grain is
// deterministic and independent of the sheet, the viewport and the camera.
const size=288;
const samples=new Map<Finish,HTMLCanvasElement>();
function sample(kind:Finish){
  const cached=samples.get(kind);
  if(cached)return cached;
  const tile=document.createElement('canvas');
  tile.width=tile.height=size;
  const ctx=tile.getContext('2d');
  if(!ctx)return;
  const {color,cols,rows}=finishes[kind],value=parseInt(color.slice(1),16);
  const wood=kind==='bedroom'||kind==='closet',stone=kind==='living';
  const w=size/cols,h=size/rows;
  const pixels=ctx.createImageData(size,size),data=pixels.data;
  const wave=(x:number)=>Math.sin(x*2*Math.PI/size);
  let seed=547;
  for(let y=0;y<size;y++){
    const row=Math.floor(y/h),v=y%h;
    const shift=wood?(row*47+row*row*13)%w:kind==='kitchen'||kind==='terrace'?row%2*w/2:0;
    for(let x=0;x<size;x++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const pore=(seed/4294967296-.5);
      const u=(x+shift)%w,col=Math.floor((x+shift)/w)%cols;
      const id=(col*31+row*47+row*row*13)%17;
      let d=(id-8)*(wood?1.12:.52)+pore*(wood?5:7);
      if(wood){
        const grain=v+1.6*wave(x+id*13)+.6*wave(x*3+row*12);
        d+=2.8*wave(grain*37)+1.5*wave(grain*91+x)+2*wave(grain*14+id*21);
      }else{
        const cloud=wave(2*x+3*y)+wave(7*x-y)+.7*wave(9*x+12*y);
        d+=cloud*(stone?2.3:1.55);
        if(stone&&wave(3*x-5*y+cloud*7)<-.975)d-=6;
        if(pore<-.478)d-=7;
      }
      if(!u||!v)d-=wood?24:32;
      else if(u===1||v===1)d+=wood?5:10;
      const k=(y*size+x)*4;
      data[k]=(value>>16)+d;
      data[k+1]=((value>>8)&255)+d;
      data[k+2]=(value&255)+d;
      data[k+3]=255;
    }
  }
  ctx.putImageData(pixels,0,0);
  samples.set(kind,tile);
  return tile;
}

// Recover the room's longest direction before foreshortening. Anchor to
// a real vertex so that neither orbit nor panning makes the joints slide.
export function finishFrame(points:Point[],sine:number){
  if(points.length<3||!(sine>.001))return;
  const a=points[0];
  let span=0,cos=1,sin=0;
  for(let i=0;i<points.length;i++){
    const p=points[i],q=points[(i+1)%points.length];
    const x=q.x-p.x,y=(q.y-p.y)/sine,len=Math.hypot(x,y);
    if(len>span*1.000001){span=len;cos=x/len;sin=y/len;}
  }
  if(!(span>0&&Number.isFinite(span)))return;
  return frameBounds(points,sine,{origin:a,cos,sin});
}

function frameBounds(points:Point[],sine:number,{origin:a,cos,sin}:ProjectedFloor['finishAxis']){
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for(const p of points){
    const x=p.x-a.x,y=(p.y-a.y)/sine;
    const u=x*cos+y*sin,v=y*cos-x*sin;
    left=Math.min(left,u);right=Math.max(right,u);
    top=Math.min(top,v);bottom=Math.max(bottom,v);
  }
  return {a,cos,sin,left,right,top,bottom};
}

// Caller has already clipped the slab (even-odd including its voids)
// and the openings for paired stairs. Each room clip further restricts it.
export function paintFinishes(ctx:CanvasRenderingContext2D,f:ProjectedFloor,
  rings:(paths:Point[][])=>Path2D,moving:boolean,blue:boolean){
  if(!f.footprints.length)return;
  const sine=Math.sin(f.tilt),pitch=f.finishUnit*2.4;
  // A single non-zero path and grid for all wet areas. Coincident
  // edges cancel at doorways, so no anti-aliased hairline or phase jump
  // appears between the bathroom, the WC and the shower. Disjoint paths
  // remain disjoint, including technical gaps between two rooms.
  const baths:Point[][]=[...f.wetZones??[]];
  const paint=(paths:Point[][],finish:Finish,axis?:ProjectedFloor["finishAxis"])=>{
    const style=finishes[finish],shape=rings(paths);
    ctx.save();
    if(blue)ctx.globalAlpha=.6;
    ctx.fillStyle=style.color;
    ctx.fill(shape);
    if(!moving&&pitch*sine/style.rows>=3.5&&Number.isFinite(pitch)){
      const frame=axis?frameBounds(paths.flat(),sine,axis):paths.length>1||finish==='bath'?frameBounds(paths.flat(),sine,f.finishAxis):finishFrame(paths[0],sine);
      const tile=frame&&sample(finish),pattern=tile&&ctx.createPattern(tile,'repeat');
      if(frame&&pattern){
        const {a,cos,sin,left,right,top,bottom}=frame,s=pitch/size;
        ctx.clip(shape);
        ctx.transform(cos*s,sin*s*sine,-sin*s,cos*s*sine,a.x,a.y);
        ctx.fillStyle=pattern;
        ctx.fillRect(left/s-1,top/s-1,(right-left)/s+2,(bottom-top)/s+2);
      }
    }
    ctx.restore();
  };
  const inferred=new Map<Finish,Point[][]>();
  for(const {points,finish,printed} of f.fixtureZones??[]){
    if(printed)continue;
    if(finish==='bath')baths.push(points);else {const group=inferred.get(finish)??[];group.push(points);inferred.set(finish,group);}
  }
  for(const [finish,paths] of inferred)paint(paths,finish);
  for(const {points,finishPoints,finish} of f.rooms){
    if(finish==='bath')baths.push(finishPoints??points);
    else if(finish)paint([finishPoints??points],finish);
  }
  for(const zone of f.fixtureZones??[])if(zone.printed&&!zone.localGrid)paint([zone.points],zone.finish);
  // One grid across adjacent panels of a landing, clipped to the slab.
  if(f.walkways?.length)paint(f.walkways,'living');
  if(baths.length)paint(baths,'bath');
  // Registered patches share one origin and grain direction within this
  // footprint. Draw wet finishes last and batch equal materials together.
  const registered=f.fixtureZones?.filter(z=>z.localGrid);
  if(!registered?.length||sine<=.001)return;
  for(const id of new Set(registered.map(z=>z.gridId))){
    const local=registered.filter(z=>z.gridId===id);
    const [origin,b]=local[0].points;
    const dx=b.x-origin.x,dy=(b.y-origin.y)/sine,len=Math.hypot(dx,dy);
    if(len>0)for(const kind of new Set(local.map(z=>z.finish))){
      paint(local.filter(z=>z.finish===kind).map(z=>z.points),kind,{origin,cos:dx/len,sin:dy/len});
    }
  }
}
