import type {Point} from '../../../../lib/copilot/plan-intelligence';
import {insideRoom,type VolumeLevel} from './volume-geometry';

type Line={a:Point;b:Point;widthPct?:number};

// Vector evidence arrives in groups: two opposite swings enclosing one
// bathroom and, optionally, a leaf sliding into a split jamb at its side.
export function wetAccess(level:VolumeLevel,access:unknown,occupied:Point[][],
  crosses:(p:Point[],a:Point,b:Point)=>boolean,touches:(a:Point[],b:Point[])=>boolean):VolumeLevel{
  const {width,height,footprints=[],fittings=[]}=level;
  let walls:Line[]=level.structuralWalls??[];
  if(!walls.length||walls.length>900||!footprints.length||!fittings.length||
     !Array.isArray(access)||access.length<2||access.length>32||
     access.some(a=>!Array.isArray(a)||a.length!==5||!a.every(Number.isFinite)))return level;
  const evidence=access as number[][];
  if(new Set(evidence.map(q=>q.join(','))).size!==evidence.length)return level;
  const rooms=level.rooms.filter(r=>r.kind==='room'&&r.polygon?.length&&!r.axis&&!r.candidate&&
    !r.reference&&!r.learned&&!r.inferred);
  const sx=width/100,sy=height/100;
  const pt=(x:number,y:number)=>({x:x/sx,y:y/sy});
  const fixed=[level.openings,level.sliders,level.posts,level.jambs,level.rails,level.thresholds,level.halls,
    level.suiteAccess,level.sideAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  const obstacles=[...occupied,...level.equipment??[],...level.racks??[],...fittings.map(f=>f.ring)];
  const doors=[...level.doors??[]],sliding=[...level.slidingAccess??[]];
  const clear=(q:Point[])=>q.every(p=>footprints.reduce((odd,s)=>odd!==insideRoom(p,s),false))&&
    !footprints.some(s=>s.some((a,i)=>crosses(q,a,s[(i+1)%s.length])))&&
    !fixed.some(w=>crosses(q,w.a,w.b))&&!obstacles.some(p=>touches(q,p));
  const owner=(points:Point[])=>{
    const candidates=rooms.filter(r=>points.some(p=>insideRoom(p,r.polygon!)));
    if(candidates.length!==1)return;
    const r=candidates[0];
    if(points.every(p=>insideRoom(p,r.polygon!)))return r;
  };
  const kinds=(room:typeof rooms[number])=>fittings.filter(f=>f.room===room.label&&f.ring.length===4&&
    f.ring.every(p=>insideRoom(p,room.polygon!))).map(f=>f.kind);
  const entries=evidence.filter(q=>q[0]===4);
  for(let i=0;i<evidence.length-entries.length;){
    const up=evidence[i++],down=evidence[i++],pocket=evidence[i]?.[0]===3?evidence[i++]:undefined;
    if(up[0]!==1||down?.[0]!==2)return level;
    const span=up[3]-up[1];
    if(![up,down].every(([,l,t,r,b])=>l>1&&t>1&&r<width-1&&b<height-1&&
        b-t>.055*(r-l)&&b-t<.15*(r-l))||
       !(span>22&&span<63&&Math.abs(up[1]-down[1])+Math.abs(up[3]-down[3])<.65&&
        down[2]-up[4]>1.8*span&&down[2]-up[4]<2.7*span))continue;
    const probe=(y:number)=>[.2,.5,.8].map(t=>pt(up[1]+span*t,y));
    const bath=owner([...probe(up[4]+span*.3),...probe(down[2]-span*.3)]);
    const above=owner(probe(up[2]-span*.3)),below=owner(probe(down[4]+span*.3));
    if(!bath||!above||!below||new Set([bath,above,below]).size!==3||!kinds(bath).includes('vanitySingle'))continue;
    const wet=[above,below].map(room=>kinds(room).filter(k=>k==='wcBowl'||k==='shower'));
    if(wet.some(q=>q.length!==1)||wet[0][0]===wet[1][0])continue;
    const targets=[up,down];
    if(pocket){
      const [,l,t,r,b]=pocket,probeSide=(x:number)=>[.2,.5,.8].map(v=>pt(x,t+v*(b-t)));
      const a=owner(probeSide(l-span*.29)),z=owner(probeSide(r+span*.29));
      const other=a===bath?z:z===bath?a:undefined;
      if(other&&/^(CLOSET|VESTIDOR|DRESSING)\b/i.test(other.label)&&t>up[4]&&b<down[2]&&
         l>1&&r<width-1&&r-l>.2*(b-t)&&r-l<.32*(b-t)&&
         b-t>span&&b-t<1.31*span&&Math.abs(l+r-up[1]-up[3])<2.1*span)targets.push(pocket);
    }
    for(const [kind,l,t,r,b] of targets){
      const vertical=kind===3;
      const [lo,hi,near,far]=vertical?[t,b,l,r]:[l,r,t,b];
      const axis=(near+far)/2,length=hi-lo;
      const point=(u:number,v:number)=>vertical?pt(v,u):pt(u,v);
      const along=(p:Point)=>vertical?p.y*sy:p.x*sx;
      const across=(p:Point)=>vertical?p.x*sx:p.y*sy;
      const start=(w:Line)=>Math.min(along(w.a),along(w.b)),end=(w:Line)=>Math.max(along(w.a),along(w.b));
      const aligned=(w:Line)=>across(w.a)===across(w.b)&&Math.abs(across(w.a)-axis)<3.25;
      const hosts=walls.filter(w=>w.widthPct==null&&aligned(w)&&start(w)<=lo+3&&end(w)>=hi-3&&
        end(w)-start(w)<3.6*length);
      if(hosts.length!==1)continue;
      const host=hosts[0],pos=across(host.a);
      // A broken trace needs a separate jamb outside the opposite edge.
      if(start(host)>lo-1&&!walls.some(w=>w!==host&&aligned(w)&&end(w)<=lo&&lo-end(w)<2.5)||
         end(host)<hi+1&&!walls.some(w=>w!==host&&aligned(w)&&start(w)>=hi&&start(w)-hi<2.5))continue;
      const band=[point(lo,near-1.6),point(hi,near-1.6),point(hi,far+1.6),point(lo,far+1.6)];
      const hits=(w:Line)=>crosses(band,w.a,w.b);
      if(!clear(band)||walls.some(w=>w!==host&&hits(w)&&(!vertical||start(w)<hi-2.25&&end(w)>lo+2.25||
           across(w.a)!==across(w.b)||w.widthPct!=null)))continue;
      const known=[...doors,...level.passages??[],...sliding].filter(hits);
      if(known.length&&(vertical||known.length!==1||!level.passages?.includes(known[0])||
         !aligned(known[0])||Math.abs(start(known[0])-lo)+Math.abs(end(known[0])-hi)>.18*length))continue;
      const [from,to]=along(host.a)<along(host.b)?[host.a,host.b]:[host.b,host.a];
      const gap={a:point(lo,pos),b:point(hi,pos)};
      // Retain every part of the measured wall outside the clear opening.
      const keep:Line[]=[];
      if(start(host)<lo)keep.push({a:from,b:gap.a});
      if(end(host)>hi)keep.push({a:gap.b,b:to});
      walls=walls.flatMap(w=>w===host?keep:[w]);
      if(!known.length)(vertical?sliding:doors).push(gap);
    }
  }
  // The closet pair is atomic. Both measured swings must be blocked by
  // the same uninterrupted trace, between two closets and one corridor.
  if(entries.length===2){
    const [[,l,t,r,b],[,u,y,v,z]]=entries,span=r-l;
    const probe=(x:number,h:number)=>[.2,.5,.8].map(k=>pt(x+k*span,h));
    const hall=owner([...probe(l,t-.3*span),...probe(u,t-.3*span)]);
    const a=owner(probe(l,b+.3*span)),c=owner(probe(u,b+.3*span));
    const runs=walls.filter(w=>w.widthPct==null&&w.a.y===w.b.y&&Math.abs(w.a.y*sy-t)<1.5&&
      Math.min(w.a.x,w.b.x)*sx<l-1&&Math.max(w.a.x,w.b.x)*sx>v+1);
    if(runs.length===1&&l>1&&t>1&&v<width-1&&b<height-1&&t===y&&b===z&&span>32&&span<65&&
       b-t>.13*span&&b-t<.21*span&&Math.abs(v-u-span)<.25&&u-r>1.4*span&&u-r<2.2*span&&
       hall&&/^(PASILLO|CORRIDOR|COULOIR)\b/i.test(hall.label)&&a&&c&&a!==c&&a.label!==c.label&&
       [a,c].every(room=>/^(CLOSET|DRESSING|PLACARD|ARMARIO|WARDROBE)\b/i.test(room.label))){
      const host=runs[0],at=(x:number)=>({x:x/sx,y:host.a.y});
      const barriers=[...walls,...doors,...sliding,...level.passages??[]].filter(w=>w!==host);
      if(entries.every(([,x,,end])=>{
        const q=[pt(x,t-1.6),pt(end,t-1.6),pt(end,b+span),pt(x,b+span)];
        return clear(q)&&!barriers.some(w=>crosses(q,w.a,w.b));
      })){
        const [from,to]=host.a.x<host.b.x?[host.a,host.b]:[host.b,host.a];
        walls=walls.flatMap(w=>w===host?[{a:from,b:at(l)},{a:at(r),b:at(u)},{a:at(v),b:to}]:[w]);
        doors.push({a:at(l),b:at(r)},{a:at(u),b:at(v)});
      }
    }
  }
  return walls===level.structuralWalls?level:{...level,structuralWalls:walls,
    ...(doors.length?{doors}:{}),...(sliding.length?{slidingAccess:sliding}:{})};
}
