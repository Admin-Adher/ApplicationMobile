import type { Point } from '../plan-intelligence';

type Stroke={a:Point;b:Point;layer:string;label:string};
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const sub=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const norm=(a:Point)=>Math.hypot(a.x,a.y);
const cross=(a:Point,b:Point)=>a.x*b.y-a.y*b.x;
const pipe=new Set(['Eau froide','Eau chaude','Bouclage ECS','Évacuation sanitaire','Réseau incendie']);

// Some CAD exports use one short dash for one service and two short
// dashes for another. Learn the cadence per layer from long sequences.
// End dashes may be trimmed or extended equally to meet a fitting.
type Dash={a:Point;b:Point;w:number;dir:Point};
export function dashGroups(rows:Dash[]){
  const groups:{i:number;j:number;gap:number;period:number;long:number}[]=[];
  for(let i=0;i<rows.length;){
    const first=rows[i],u=first.dir;
    let j=i+1,gap=0;
    while(j<rows.length){
      const r=rows[j],space=dot(u,sub(r.a,rows[j-1].b));
      if(space<.025||space>.22||Math.abs(cross(u,sub(r.a,first.a)))>.006||
        Math.abs(cross(u,sub(r.b,first.a)))>.006||dot(u,r.dir)<.9996||
        (gap&&Math.abs(space-gap)>.12*gap))break;
      if(!gap)gap=space;
      j++;
    }
    const last=rows[j-1],count=j-i;
    if(count>=4&&first.w>=1.55*gap&&first.w<=9*gap&&Math.abs(first.w-last.w)<.14*first.w&&
      norm(sub(last.b,first.a))>=.65){
      for(const period of [2,3]){
        if((count-1)%period)continue;
        const long=count>period+1?rows[i+period].w:0;
        if(long&&(long<gap*2||long>gap*8))continue;
        let ok=true;
        for(let k=i+1;k<j-1;k++){
          const w=(k-i)%period?gap:long;
          if(Math.abs(rows[k].w-w)>.14*w){ok=false;break;}
        }
        if(ok){groups.push({i,j,gap,period,long});break;}
      }
    }
    i=j;
  }
  const ends=new Map<number,number>();
  const strong=groups.filter(g=>g.j-g.i>=g.period*3+1);
  for(const g of groups){
    if(g.j-g.i>=g.period*3+1||strong.some(t=>t.period===g.period&&
      Math.abs(t.gap-g.gap)<.12*g.gap&&(!g.long||Math.abs(g.long-t.long)<.12*t.long)))
      ends.set(g.i,g.j);
  }
  return ends;
}

// Within one visible service layer, preserve PDF drawing order. There is
// no nearest-neighbour search between detached pipes or adjacent systems.
// Work in percent of the long page edge, including for rotated drawings.
export function serviceGeometry(lines:Stroke[],sx:number,sy:number){
  const paths:Point[][]=[];
  const air=lines[0]?.label==='Gaine de ventilation';
  if(!air&&!pipe.has(lines[0]?.label))return {lines,paths};
  const local=(p:Point)=>({x:p.x*sx,y:p.y*sy});
  const rows=lines.map(s=>{
    const a=local(s.a),b=local(s.b),v=sub(b,a),w=norm(v);
    return {a,b,w,dir:{x:v.x/w,y:v.y/w},center:mid(a,b)};
  });
  const cadence=/^(?:Eau (?:froide|chaude)|Réseau incendie)$/.test(lines[0]?.label)?dashGroups(rows):undefined;
  const retained:Stroke[]=[];
  scan:for(let i=0;i<rows.length;){
    const first=rows[i];
    let j=i+1;
    if(air){
      // A flexible duct is drawn as a sequence of transverse ribs.
      // Compare against the original width as well as the previous rib
      // to avoid gradual drift through a fan of unrelated strokes.
      let step:Point|undefined;
      while(j<rows.length&&first.w>=.1&&first.w<=2.5){
        const prev=rows[j-1],r=rows[j],v=sub(r.center,prev.center),pitch=norm(v);
        if(Math.abs(r.w-first.w)>.05*first.w||Math.abs(dot(prev.dir,r.dir))<.98||
           pitch<.035*first.w||pitch>.42*first.w||Math.abs(dot(prev.dir,v))>.32*pitch)break;
        if(step&&(dot(step,v)<.94*norm(step)*pitch||pitch<.67*norm(step)||pitch>1.5*norm(step)))break;
        step=v;
        j++;
      }
      if(j-i>=7&&norm(sub(first.center,rows[j-1].center))>=.65){
        paths.push(thinRibs(lines.slice(i,j).map(s=>mid(s.a,s.b)),sx,sy));
        i=j;
        continue;
      }
      // A face or short cap may be printed in between the two sides.
      // Keep those strokes. Only project the span supported by both walls.
      if(j===i+1)for(;j<Math.min(rows.length,i+4);j++){
        const second=rows[j],u=first.dir;
        const rev=dot(u,second.dir)<0;
        const a=rev?second.b:second.a,b=rev?second.a:second.b;
        const lo=dot(u,sub(a,first.a)),hi=dot(u,sub(b,first.a));
        const start=Math.max(0,lo),end=Math.min(first.w,hi);
        const width=cross(u,sub(a,first.a)),w=Math.abs(width);
        const offset=Math.max(Math.abs(lo),Math.abs(hi-first.w));
        const aligned=Math.min(Math.abs(lo),Math.abs(hi-first.w))<.003&&offset<.85*w;
        const long=end-start>20*w&&end-start>.8*Math.max(first.w,second.w);
        if(w>=.12&&w<=2.5&&end-start>=Math.max(.65,w*(j===i+1?2.5:4))&&
          Math.abs(width-cross(u,sub(b,first.a)))<.003&&(aligned||long)&&
          rows.slice(i+1,j).every(r=>r.w<Math.max(3*w,(end-start)*.25))){
          const at=(d:number)=>({x:(first.a.x+u.x*d-u.y*width/2)/sx,y:(first.a.y+u.y*d+u.x*width/2)/sy});
          paths.push([at(start),at(end)]);
          for(let k=i+1;k<j;k++)retained.push(lines[k]);
          i=j+1;
          continue scan;
        }
      }
    }else{
      const end=cadence?.get(i);
      if(end){
        paths.push([lines[i].a,lines[end-1].b]);
        i=end;
        continue;
      }
      // CAD dash or dash-dot pattern. Require two repetitions, constant
      // clearances and direction, not just two aligned open ends.
      let gap=0;
      const u=first.dir;
      while(j<rows.length){
        const r=rows[j],v=sub(r.a,rows[j-1].b),space=dot(u,v);
        if(space<.012||space>.4||space>first.w*.85||Math.abs(cross(u,v))>.001||
           Math.abs(cross(u,sub(r.b,first.a)))>.001||dot(u,r.dir)<.99999||
           (gap&&Math.abs(space-gap)>.12*gap))break;
        if(j>=i+2){
          const ref=rows[i+(j-i)%2].w;
          if(Math.abs(r.w-ref)>.12*ref)break;
        }
        if(!gap)gap=space;
        j++;
      }
      if(j-i>=4&&norm(sub(rows[j-1].b,first.a))>=.65){
        paths.push([lines[i].a,lines[j-1].b]);
        i=j;
        continue;
      }
    }
    retained.push(lines[i++]);
  }
  return {lines:retained,paths};
}

// A wide CAD polyline may be exported as a mesh of filled triangle
// pairs. Only accept rectangular strips sharing the same diagonal.
// Unlike a single filled bar (often a symbol), each strip must carry
// the two complementary, explicitly closed faces.
export function stripAxes(path:ArrayLike<number>,point:(v:ArrayLike<number>,i:number)=>Point,
  visible:(p:Point)=>boolean,unit:number){
  const axes:{a:Point;b:Point;width:number}[]=[];
  const size=path.length%20===1&&path[path.length-1]===4?path.length-1:path.length;
  if(!size||size%20||size>2000)return [];
  for(let i=0;i<size;i+=20){
    for(const k of [i,i+10]){
      if(path[k]!==0||path[k+3]!==1||path[k+6]!==1||path[k+9]!==4)return [];
    }
    const a=point(path,i+1),b=point(path,i+4),c=point(path,i+7),d=point(path,i+17);
    const e=point(path,i+11),f=point(path,i+14);
    if(![a,b,c,d].every(visible)||norm(sub(b,e))>1e-5||norm(sub(c,f))>1e-5)return [];
    const u=sub(b,a),v=sub(c,a);
    const w=norm(u),l=norm(v);
    if(!(w>=unit*.0002&&w<=unit*.005&&l>=3.25*w&&l>=unit*.003)||
      Math.abs(dot(u,v))>.005*w*l||norm(sub(sub(d,c),u))>w*.01)return [];
    axes.push({a:mid(a,b),b:mid(c,d),width:w});
  }
  return axes;
}

// The exporter rounds the corners, not their midpoint. A cap at a
// half drawing unit can therefore miss another cap by that fraction.
// Restrict reconciliation to small, mutually coincident groups of
// two or three printed caps of equal thickness in the same OCG.
type Strip=Stroke&{width:number};
export function alignCaps(strips:Strip[],unit:number){
  if(strips.length>800)return;
  const ends=strips.flatMap(s=>[{s,p:s.a},{s,p:s.b}]);
  const near=ends.map(()=>[] as number[]);
  for(let i=0;i<ends.length;i++){
    const a=ends[i];
    for(let j=0;j<i;j++){
      const b=ends[j];
      if(a.s.layer!==b.s.layer||a.s.label!==b.s.label||a.s===b.s)continue;
      if(Math.abs(a.p.x-b.p.x)>unit*.00002||norm(sub(a.p,b.p))>unit*.00002)continue;
      if(near[i].length<3)near[i].push(j);
      if(near[j].length<3)near[j].push(i);
    }
  }
  for(let i=0;i<ends.length;i++){
    const list=near[i];
    if(!list.length||list.length>2||list.some(j=>j<i))continue;
    const a=ends[i],w=a.s.width;
    if(list.some(j=>near[j].length!==list.length||near[j].some(k=>k!==i&&!list.includes(k))||
      Math.abs(ends[j].s.width-w)>.02*w||norm(sub(a.p,ends[j].p))>.02*w))continue;
    for(const j of list)Object.assign(ends[j].p,a.p);
  }
}

// Some duct symbols use a continuous zigzag instead of separate ribs.
// Each complete period must repeat along one axis with equal pitch and
// two opposite crests. Project only the measured extent onto its centre.
export function flexAxis(points:Point[],sx:number,sy:number){
  if(points.length<13)return;
  const local=points.map(p=>({x:p.x*sx,y:p.y*sy}));
  const step=sub(local[4],local[0]),pitch=norm(step);
  if(pitch<.04||pitch>1)return;
  const dir={x:step.x/pitch,y:step.y/pitch};
  const from=local[0],offsets=local.map(p=>cross(dir,sub(p,from)));
  const low=Math.min(...offsets),high=Math.max(...offsets),width=high-low;
  if(width<pitch*.65||width>pitch*1.5)return;
  const center=(low+high)*.5;
  for(let i=0;i<local.length;i++){
    const d=dot(dir,sub(local[i],from)),y=offsets[i]-center;
    if(Math.abs(d-i*pitch/4)>.12*pitch)return;
    if(i>=4&&Math.abs(offsets[i]-offsets[i-4])>.08*width)return;
    if(i>=2&&Math.abs(y+offsets[i-2]-center)>.08*width)return;
    if(Math.min(Math.abs(y),Math.abs(Math.abs(y)-width/2))>.08*width)return;
    if(i&&Math.abs(Math.abs(offsets[i]-offsets[i-1])-width/2)>.1*width)return;
  }
  const last=dot(dir,sub(local[local.length-1],from));
  const at=(d:number)=>({x:(from.x+dir.x*d-dir.y*center)/sx,y:(from.y+dir.y*d+dir.x*center)/sy});
  return [at(0),at(last)];
}

// A short perpendicular end cap on a filled duct is part of the drawing
// convention. It must not appear as a separate length of duct.
export function isDuctCap(s:Stroke,strips:Strip[],width:number,height:number){
  if(s.label!=='Gaine de ventilation'||strips.length>300)return false;
  const raw=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  const a=raw(s.a),b=raw(s.b),v=sub(a,b),l=norm(v),center=mid(a,b);
  return strips.some(r=>{
    if(r.layer!==s.layer||r.label!==s.label||l>6*r.width)return false;
    const d=sub(r.b,r.a);
    return Math.abs(dot(v,d))<.01*l*norm(d)&&
      Math.min(norm(sub(r.a,center)),norm(sub(r.b,center)))<.05*r.width;
  });
}

// Some exports interleave the pipe with dimension text in a lengths
// layer. Never infer the trade from colour or "PIPE" alone. Require
// the matching visible sprinkler and diameter layers and red ink along
// the actual line, excluding text strokes and white masking rectangles.
export function sprinklerPipeLayers(names:string[]){
  const normal=(name:string)=>name.toUpperCase().split(/\||\$\d+\$/).pop()!.trim().replace(/[ _]+/g,'-');
  const keys=new Set(names.map(normal)),found=new Set<string>();
  for(const name of names){
    const n=normal(name);
    if(!/^(?:[A-Z0-9]+-)*NW-PIPE-LENGTHS?$/.test(n)||/DEMO|HIDDEN|LEGEND|HATCH|ABND/.test(n))continue;
    const prefix=n.slice(0,n.lastIndexOf('PIPE-'));
    if(keys.has(prefix+'PIPE')&&keys.has(prefix+'PIPE-DIAMETERS')&&keys.has(prefix+'SPRINKLER-TEXT'))found.add(name);
  }
  return found;
}

export function redPipe(a:Point,b:Point,width:number,height:number,
  sheet?:{width:number;height:number;pixels:Uint32Array}){
  if(!sheet||sheet.width*sheet.height!==sheet.pixels.length||norm(sub(a,b))<.012*Math.min(width,height))return false;
  let hits=0;
  for(let i=1;i<=13;i++){
    const x=Math.floor((a.x+(b.x-a.x)*i/14)*sheet.width/width);
    const y=Math.floor((a.y+(b.y-a.y)*i/14)*sheet.height/height);
    let red=false;
    for(let v=Math.max(0,y-1);v<=Math.min(y+1,sheet.height-1);v++){
      for(let u=Math.max(0,x-1);u<=Math.min(x+1,sheet.width-1);u++){
        const px=sheet.pixels[v*sheet.width+u],r=px&255;
        if(px>>>24&&r>155&&r>Math.max(px>>>8&255,px>>>16&255)+55)red=true;
      }
    }
    if(red)hits++;
  }
  return hits>=10;
}

// Keep long flex runs in a single selectable path wherever possible.
// Every omitted rib must be within .002% of the page extent from the
// resulting chord. Bounded lookahead keeps the cost linear.
function thinRibs(points:Point[],sx:number,sy:number){
  if(points.length<=128)return points;
  const local=points.map(p=>({x:p.x*sx,y:p.y*sy})),out=[points[0]];
  for(let i=0;i<points.length-1;){
    let j=Math.min(i+12,points.length-1);
    for(;j>i+1;j--){
      const v=sub(local[j],local[i]),l=norm(v);
      if(!l)continue;
      let ok=true;
      for(let k=i+1;k<j;k++){
        const d=sub(local[k],local[i]);
        if(dot(d,v)<0||dot(d,v)>l*l||Math.abs(cross(v,d))>.002*l){ok=false;break;}
      }
      if(ok)break;
    }
    out.push(points[j]);i=j;
  }
  return out;
}

// A narrow closed rectangular duct can be a single path. Require a
// long, visible span with opposing parallel sides. This excludes the
// usual square grille, unit and damper outlines.
export function ductOutline(path:ArrayLike<number>,point:(v:ArrayLike<number>,i:number)=>Point,
  visible:(p:Point)=>boolean,unit:number){
  if(path.length<13||path.length>16||path[0]!==0||path[3]!==1||path[6]!==1||path[9]!==1)return;
  const p=[1,4,7,10].map(i=>point(path,i));
  if(!p.every(visible))return;
  if(path[12]===1){
    if(path.length<15||norm(sub(p[0],point(path,13)))>1e-5)return;
  }else if(path[12]!==4)return;
  for(let i=path[12]===1?15:13;i<path.length;i++)if(path[i]!==4)return;
  const u=sub(p[1],p[0]),v=sub(p[3],p[0]),a=norm(u),b=norm(v);
  const w=Math.min(a,b),l=Math.max(a,b);
  if(w<.0014*unit||w>.025*unit||l<Math.max(4*w,.01*unit)||
    Math.abs(dot(u,v))>.005*w*l||norm(sub(u,sub(p[2],p[3])))>.01*w)return;
  return a<b?{a:mid(p[0],p[1]),b:mid(p[2],p[3])}:{a:mid(p[0],p[3]),b:mid(p[1],p[2])};
}

// A straight flexible tail is sometimes a single stroke beginning
// exactly on the centre of a rigid end face. A repeated tail may have
// a missing face at a crossing. Learn its length only from at least
// three independent aligned faces on this layer and page.
export function ductTails(lines:Stroke[],faces:Stroke[],sx:number,sy:number){
  const keep=new Set<Stroke>();
  if(faces.length<3||faces.length*lines.length>1000000)return keep;
  const local=(p:Point)=>({x:p.x*sx,y:p.y*sy});
  const ends=faces.flatMap(f=>[[local(f.a),local(f.b)],[local(f.b),local(f.a)]]);
  const support=new Map<number,Set<number>>();
  const size=(s:Stroke)=>Math.round(norm(sub(local(s.a),local(s.b)))*100);
  for(const s of lines){
    const l=size(s);
    if(l<65||l>400)continue;
    const a=local(s.a),b=local(s.b);
    const i=ends.findIndex(([p,q])=>{
      const v=sub(p,q);
      const u=norm(sub(a,p))<.002?sub(b,p):norm(sub(b,p))<.002?sub(a,p):undefined;
      return u&&dot(v,u)>.9999*norm(v)*norm(u);
    });
    if(i<0)continue;
    keep.add(s);
    if(!support.has(l))support.set(l,new Set());
    support.get(l)!.add(i);
  }
  for(const s of lines){
    if((support.get(size(s))?.size??0)>=3)keep.add(s);
  }
  return keep;
}
