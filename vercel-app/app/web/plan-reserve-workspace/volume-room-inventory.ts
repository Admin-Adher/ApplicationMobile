import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {FittingKind} from './volume-fittings';
import {insideRoom,type ProjectedFloor,type VolumeLevel} from './volume-geometry';

const groups=['beds','nightstands','benches','wardrobes','consoles','bayCabinets',
  'sofas','armchairs','sideTables','lowTables','rugs','tables','chairs','loungers',
  'coffeeTables','islands','serviceCounters','serviceSinks','serviceCabinets',
  'baths','basins','toilets','bidets','recycling','racks','equipment'] as const;
type Group=typeof groups[number];
type Row={room:string;index:number;annex?:boolean}&({kind:'fittings';symbol:FittingKind}|{kind:Group});
type Floor=Pick<ProjectedFloor,Group|'rooms'|'bedsideShelves'|'fittings'|'walls'|'tilt'>;
const center=(q:Point[])=>q.reduce((a,p)=>({x:a.x+p.x/q.length,y:a.y+p.y/q.length}),{x:0,y:0});

// A bedroom contour often stops at the glass or at the bathroom door.
// Associate an adjacent bay only when two measured partitions bound the
// bedroom and continue past it, with a matching bath or terrace seat.
function guestBays(f:Floor,rooms:Floor['rooms']){
  const out:{name:string;test:(q:Point[])=>boolean;wet:boolean}[]=[];
  if(!f.beds.length||!f.walls.length||f.walls.length>900)return out;
  const sine=Math.sin(f.tilt);
  if(sine<.05)return out;
  const guests=rooms.filter(r=>/^(?:HABITACI[OÓ]N|GUEST ROOM|CHAMBRE)\s*#?\d/i.test(r.label)&&
    f.beds.some(q=>insideRoom(center(q),r.points)));
  if(guests.length<2||guests.length>60)return out;
  for(const room of guests){
    // Use the room's edge directions even in an oblique camera.
    const axes:Point[]=[];
    for(const [i,p] of room.points.entries()){
      const n=room.points[(i+1)%room.points.length],dx=n.x-p.x,dy=(n.y-p.y)/sine,d=Math.hypot(dx,dy);
      if(!d||axes.some(a=>Math.abs(a.x*dx+a.y*dy)>.999*d))continue;
      axes.push({x:dx/d,y:dy/d});
      if(axes.length===4)break;
    }
    for(const {x,y} of axes){
      const u=(p:Point)=>p.x*x+p.y*y/sine,v=(p:Point)=>p.y*x/sine-p.x*y;
      const lo=Math.min(...room.points.map(u)),hi=Math.max(...room.points.map(u));
      const l=Math.min(...room.points.map(v)),r=Math.max(...room.points.map(v)),w=r-l;
      if(w<=0||hi-lo<w*.8)continue;
      const sides=f.walls.filter(({a,b})=>Math.abs(v(a)-v(b))<.025*w&&
        Math.min(u(a),u(b))<=lo+.12*w&&Math.max(u(a),u(b))>=hi-.12*w);
      const left=sides.filter(s=>Math.abs(v(s.a)-l)<.08*w);
      const right=sides.filter(s=>Math.abs(v(s.a)-r)<.08*w);
      if(left.length!==1||right.length!==1)continue;
      const a=left[0],b=right[0];
      const min=Math.max(Math.min(u(a.a),u(a.b)),Math.min(u(b.a),u(b.b)));
      const max=Math.min(Math.max(u(a.a),u(a.b)),Math.max(u(b.a),u(b.b)));
      for(const [start,stop] of [[min,lo],[hi,max]]){
        if(stop-start<.4*w||stop-start>1.55*w)continue;
        const contains=(p:Point)=>v(p)>v(a.a)-.015*w&&v(p)<v(b.a)+.015*w&&
          u(p)>start-.025*w&&u(p)<stop+.025*w;
        const test=(q:Point[])=>q.length===4&&q.every(contains);
        const wet=f.baths.some(test),deck=f.loungers.some(test);
        if(wet===deck||rooms.some(k=>k!==room&&contains(center(k.points))))continue;
        out.push({name:room.label,test,wet});
      }
    }
  }
  return out;
}
// A room name is a reason to check a drawing, never evidence of a fixture.
export function wetRoomChecks(items:Row[],unmatched:string[]){
  const expected=new Map<string,Set<string>>();
  for(const name of unmatched)expected.set(name,new Set());
  for(const item of items){
    if(item.annex||!item.room)continue;
    if(!expected.has(item.room))expected.set(item.room,new Set());
    expected.get(item.room)!.add(item.kind==='fittings'?item.symbol:item.kind);
  }
  const missing:string[]=[];
  for(const [name,seen] of expected){
    const text=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
    if(/\b(TERRAZA|TERRASSE|TERRACE|CIRCULACION|EXTERIOR|OUTDOOR|HALL|PASILLO)\b/.test(text))continue;
    if(/^(DUCHA|DOUCHE|SHOWER)\b/.test(text)){
      if(!seen.has('shower'))missing.push(name);
    }else if(/^(INODORO|WC|TOILETS?)\b/.test(text)){
      if(!seen.has('toilets')&&!seen.has('wcBowl'))missing.push(name);
    }else if(/^(S\.?\s*S|BANO|BATHROOM|SALLE DE BAIN[S]?)\b/.test(text)&&
       !['baths','basins','bidets','toilets','washBasin','vanitySingle','vanityDouble','bathTub','wcBowl','bidetBowl','shower'].some(k=>seen.has(k))){
      missing.push(name);
    }
  }
  return missing;
}
export function inventory(floor:Floor,sheet?:Pick<VolumeLevel,'rooms'|'purpose'|'bedroomOwners'>){
  const items:Row[]=[];
  if(sheet?.purpose==='ceiling')return {items,unmatched:[] as string[]};
  const unreliable=new Set(sheet?.rooms.filter(r=>r.axis||r.candidate||r.learned||r.inferred||r.reference).map(r=>r.id));
  const rooms=floor.rooms.filter(r=>r.label.trim()&&!unreliable.has(r.id));
  const owner=(q:Point[])=>{
    if(q.length<3)return '';
    const c=center(q);
    const matches=rooms.filter(r=>insideRoom(c,r.points));
    if(matches.length!==1)return '';
    const room=matches[0];
    // Pull corners slightly off shared wall lines. Never attach a symbol to
    // the nearest label or cross a partition based on a single sample.
    const votes=q.filter(p=>insideRoom({x:p.x*.94+c.x*.06,y:p.y*.94+c.y*.06},room.points));
    return votes.length*4>=3*q.length?room.label:'';
  };
  floor.fittings.forEach((f,index)=>items.push({room:f.room,kind:'fittings',symbol:f.kind,index}));
  // Recycling detection already requires one unambiguous label plus a
  // continuous bank of three two-inlet modules. Its contour is the aisle.
  const recycling=rooms.filter(r=>/^(?:[ÁA]REA DE )?RECICLAJE\b/i.test(r.label));
  const bays=guestBays(floor,rooms);
  for(const kind of groups)floor[kind].forEach((q,index)=>{
    let room=owner(q);
    // A clipped contour can exclude a fitted unit. Keep the unambiguous
    // source-room association from the complete set only while all of
    // its indices survive projection. Never redirect a geometric match.
    if(!room&&sheet?.bedroomOwners&&(kind==='beds'||kind==='nightstands'||kind==='consoles')){
      const ids=sheet.bedroomOwners[kind];
      if(ids.length===floor[kind].length&&ids[index]){
        const matches=rooms.filter(r=>r.id===ids[index]&&r.finish==='bedroom');
        if(matches.length===1)room=matches[0].label;
      }
    }
    // Resolve a grouped dashed bed set inside a single wall-supported
    // bedroom when only the label was segmented. No nearest-room fallback.
    if(!room&&floor.bedsideShelves?.length&&['beds','nightstands','consoles'].includes(kind)){
      const matches=rooms.filter(r=>r.finish==='bedroom'&&r.finishPoints&&
        q.every(p=>insideRoom(p,r.finishPoints!)));
      if(matches.length===1)room=matches[0].label;
    }
    if(!room&&kind==='recycling'&&recycling.length===1&&floor.recycling.length===3){
      const front=center([q[2],q[3]]),back=center([q[0],q[1]]);
      const aisle={x:front.x+.25*(front.x-back.x),y:front.y+.25*(front.y-back.y)};
      if(insideRoom(aisle,recycling[0].points))room=recycling[0].label;
    }
    if(!room&&bays.length&&!rooms.some(r=>insideRoom(center(q),r.points))){
      const hits=bays.filter(b=>(b.wet?['toilets','basins','baths','bidets','wardrobes']:
        ['coffeeTables','tables','chairs','loungers']).includes(kind)&&b.test(q));
      if(hits.length===1){items.push({room:hits[0].name,kind,index,annex:true});return;}
    }
    items.push({room,kind,index});
  });
  const known=new Set(items.map(i=>i.room));
  return {items,unmatched:Array.from(new Set(rooms.map(r=>r.label).filter(n=>!known.has(n))))};
}
