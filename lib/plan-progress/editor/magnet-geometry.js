import {distance} from './geometry.js';

// Positions, widths and query radii use plan coordinates, never PDF pixels.
// Keep derived segment data local. Inputs may also belong to a saved work.
const EPS=1e-7;
const finite=p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y);
const mid=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const at=(l,t)=>({x:l.a.x+l.ux*t,y:l.a.y+l.uy*t});
const along=(l,p)=>(p.x-l.a.x)*l.ux+(p.y-l.a.y)*l.uy;
const normal=(l,p)=>(p.y-l.a.y)*l.ux-(p.x-l.a.x)*l.uy;
const clamp=(v,n)=>Math.max(0,Math.min(v,n));

function segment(a,b,kind){
  const n=distance(a,b);
  return {a,b,kind,n,ux:n?(b.x-a.x)/n:0,uy:n?(b.y-a.y)/n:0,mid:mid(a,b)};
}

// Clip to the actual page, including paths extending outside the crop box.
function clip(input,width,height){
  const a=input?.a,b=input?.b;
  if(!finite(a)||!finite(b))return null;
  const kind=['ai','work','axis'].includes(input.kind)?input.kind:'line';
  let lo=0,hi=1;
  for(const [key,max] of [['x',width],['y',height]]){
    const value=a[key],d=b[key]-value;
    if(!Number.isFinite(d))return null;
    if(!d){if(value<0||value>max)return null;continue;}
    const t=-value/d,u=(max-value)/d;
    lo=Math.max(lo,Math.min(t,u));hi=Math.min(hi,Math.max(t,u));
    if(lo>hi)return null;
  }
  const pos=t=>({x:clamp(t===1?b.x:a.x+t*(b.x-a.x),width),y:clamp(t===1?b.y:a.y+t*(b.y-a.y),height)});
  const line=segment(pos(lo),pos(hi),kind);
  // A standalone equipment or work marker can be a valid target too.
  if(line.n<EPS&&!(kind==='work'&&distance(a,b)<EPS))return null;
  if(kind==='line'&&input.raster){
    line.raster=true;
    line.inkWidth=Number.isFinite(input.inkWidth)?input.inkWidth:0;
  }
  return line;
}

function crossing(a,b,tolerance=EPS){
  const det=a.ux*b.uy-a.uy*b.ux;
  if(Math.abs(det)<EPS)return null;
  const t=normal(b,a.a)/det,u=-normal(a,b.a)/det;
  if(t< -tolerance||t>a.n+tolerance||u< -tolerance||u>b.n+tolerance)return null;
  return at(a,tolerance===EPS?clamp(t,a.n):t);
}

// Scanning stops a few pixels before the end of a stroke where ink from
// two strokes merges. Only bridge short gaps along the detected direction.
// Never shorten a segment, change vector paths or move saved works.
function joinScanCorners(lines,width,height){
  const scans=lines.filter(l=>l.raster);
  if(!scans.length)return;
  const index=indexLines(scans,width,height),fixes=new Map(),maxGap=8;
  const limit=(l,other)=>Math.min(l.n*.4,maxGap,Math.max(2.8,2+(l.inkWidth+other.inkWidth)/2));
  for(const l of scans)for(const p of [l.a,l.b]){
    index.near(p,maxGap*2,r=>{
      if(r===l||Math.abs(l.ux*r.uy-l.uy*r.ux)<.6)return;
      const q=crossing(l,r,maxGap);
      if(!q||q.x<0||q.x>width||q.y<0||q.y>height)return;
      const d=p===l.a?-along(l,q):along(l,q)-l.n;
      if(d<=EPS||d>limit(l,r))return;
      const t=along(r,q),e=Math.max(0,-t,t-r.n);
      if(e>limit(r,l))return;
      // If the other stroke also has a gap, require both ends to agree.
      // A T junction only needs one correction at its stem.
      const partner=e>EPS?(t<0?r.a:r.b):null;
      if(!fixes.has(p)||d+e<fixes.get(p).cost)fixes.set(p,{cost:d+e,q,partner});
    },64); // Skip crowded scan cells where individual turns are ambiguous.
  }
  function corrected(p){
    const fix=fixes.get(p);
    return fix&&(!fix.partner||fixes.get(fix.partner)?.partner===p)?fix.q:p;
  }
  for(const l of scans)Object.assign(l,segment(corrected(l.a),corrected(l.b),l.kind));
}

// Match opposite edges only if both endpoints agree. At a mitred elbow
// the two ends are staggered by a duct width, so their midpoint is the turn.
function pairCost(l,r){
  const cos=Math.abs(l.ux*r.ux+l.uy*r.uy);
  if(cos<.99965)return Infinity;
  const gap=Math.abs(normal(l,r.mid));
  if(gap<.8||gap>40||gap*2.75>Math.min(l.n,r.n))return Infinity;
  const skew=Math.abs(l.ux*r.uy-l.uy*r.ux)*r.n;
  if(skew>gap*.18)return Infinity;
  const left=along(l,r.mid)-.5*cos*r.n,right=left+cos*r.n-l.n;
  if(l.n+Math.min(right,0)-Math.max(left,0)<gap*2.75)return Infinity;
  // A reconstructed edge needs a single, intact edge directly opposite it.
  if((l.joined||r.joined)&&(l.joined&&r.joined||Math.max(Math.abs(left),Math.abs(right))>.35))return Infinity;
  const error=Math.max(mismatch(left,gap),mismatch(right,gap));
  // An exact pair of equal-length edges is stronger evidence than an
  // apparent pair of staggered elbows among neighbouring, shorter runs.
  return error>Math.max(.35,gap*.22)?Infinity:gap+2*error+skew+.1*Math.abs(right-left);
}
const mismatch=(d,gap)=>Math.min(Math.abs(d),Math.abs(Math.abs(d)-gap));

// A label or overprint may split one PDF edge. Use a composite edge only
// for inference, never for snapping to the underlying (interrupted) ink.
function splitEdges(raw){
  const cells=new Map(),joined=[];
  for(const l of raw){
    if(l.kind!=='line'||l.raster||l.n<20)continue;
    for(const p of [l.a,l.b]){
      const key=Math.floor(p.x/2.5)+512*Math.floor(p.y/2.5);
      for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
        const group=cells.get(key+i+512*j);
        if(!group||group.length>12)continue;
        for(const {edge:r,end} of group){
          const gap=distance(p,end);
          if(gap<EPS||gap>Math.min(2.5,.08*l.n,.08*r.n))continue;
          if(Math.abs(normal(l,r.a))>.01||Math.abs(normal(l,r.b))>.01)continue;
          const a=p===l.a?l.b:l.a,b=end===r.a?r.b:r.a;
          if(distance(a,b)>=l.n+r.n+gap-.01)joined.push({...segment(a,b,'line'),joined:true});
        }
      }
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push({edge:l,end:p});
    }
  }
  return joined;
}

function inferAxes(raw){
  const cells=new Map(),edges=[];
  function consider(l,r,cost){
    if(cost<l.best){l.second=l.best;l.best=cost;l.partner=r;}
    else if(cost<l.second)l.second=cost;
  }
  // Candidate midpoints of supported pairs are less than 64 units apart.
  // Limit work in oversized buckets full of text, hatches or repeated tables.
  for(const line of raw.concat(splitEdges(raw))){
    if(line.kind!=='line'||line.n<9)continue;
    const edge={line,best:Infinity,second:Infinity,partner:null};
    const x=Math.floor(line.mid.x/32),y=Math.floor(line.mid.y/32);
    const key=x+64*y,range=Math.min(2,Math.ceil(line.n*.58/32));
    for(let i=-range;i<=range;i++)for(let j=-range;j<=range;j++){
      const group=cells.get(key+i+64*j);
      if(!group)continue;
      for(let k=group.length-1;k>=Math.max(0,group.length-32);k--){
        const other=group[k],cost=pairCost(line,other.line);
        if(Number.isFinite(cost)){consider(edge,other,cost);consider(other,edge,cost);}
      }
    }
    if(!cells.has(key))cells.set(key,[]);
    cells.get(key).push(edge);edges.push(edge);
  }
  const axes=[];
  for(const e of edges){
    const f=e.partner;
    // The pair must be unambiguous in both directions. Repeated parallel
    // hatching or a third edge at equal distance is not a duct centre.
    if(!f||f.partner!==e||e.second<=1.28*e.best||f.second<=1.28*f.best)continue;
    f.partner=null;
    const a=e.line,b=f.line,reverse=a.ux*b.ux+a.uy*b.uy<0;
    axes.push(segment(mid(a.a,reverse?b.b:b.a),mid(a.b,reverse?b.a:b.b),'axis'));
  }
  return axes;
}

// Sparse grid. For a diagonal, index just the cells it traverses instead
// of the full bounding box. Segment lookups also serve the explicit Next action.
function indexLines(lines,width,height){
  const step=Math.max(width/64,height/128),cells=new Map();
  const key=(x,y)=>x+128*y;
  function walk(l,visit){
    const [a,b]=l.a.x<=l.b.x?[l.a,l.b]:[l.b,l.a];
    const yAt=x=>a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x);
    let y0=a.y;
    for(let i=Math.floor(a.x/step);i<=Math.floor(b.x/step);i++){
      const y1=(i+1)*step>=b.x?b.y:yAt((i+1)*step);
      for(let j=Math.floor(Math.min(y0,y1)/step);j<=Math.floor(Math.max(y0,y1)/step);j++)visit(key(i,j));
      y0=y1;
    }
  }
  for(const line of lines)walk(line,k=>{
    if(!cells.has(k))cells.set(k,[]);
    cells.get(k).push(line);
  });
  const reader=(callback,limit=Infinity)=>{
    const seen=new Set();
    return k=>{
      const list=cells.get(k);if(!list||list.length>limit)return;
      for(const line of list)if(!seen.has(line)){seen.add(line);callback(line);}
    };
  };
  return {
    along:(line,cb)=>walk(line,reader(cb)),
    near(p,r,cb,limit){
      const read=reader(cb,limit);
      for(let i=Math.floor(Math.max(0,p.x-r)/step);i<=Math.floor(Math.min(width,p.x+r)/step);i++)
        for(let j=Math.floor(Math.max(0,p.y-r)/step);j<=Math.floor(Math.min(height,p.y+r)/step);j++)read(key(i,j));
    },
  };
}

function nearest(l,p){
  const t=along(l,p);
  return t<=0?l.a:t>=l.n?l.b:at(l,t);
}
const isEnd=(l,p)=>distance(p,l.a)<EPS||distance(p,l.b)<EPS;
const byDistance=(a,b)=>a.distance-b.distance;
const byScore=(a,b)=>a.score-b.score||byDistance(a,b)||Number(b.corner)-Number(a.corner);

function unique(hits,epsilon){
  const out=[];
  for(const h of hits.sort(byScore)){
    if(out.some(other=>distance(h.point,other.point)<epsilon))continue;
    out.push(h);
    if(out.length>=16)break;
  }
  return out;
}

/**
 * Input kind defaults to a visible PDF line. 'work', 'ai' and 'axis'
 * remain independent targets, so disabling them cannot leave hidden snaps.
 */
export function buildMagnet(lines,bounds){
  const {width,height}=bounds||{};
  const all=[],keys=new Set();
  if(Number.isFinite(width)&&Number.isFinite(height)&&width>0&&height>0){
    for(const input of lines||[]){
      const l=clip(input,width,height);
      if(!l)continue;
      const a=l.a.x+','+l.a.y,b=l.b.x+','+l.b.y;
      const key=l.kind+':'+(a<b?a+':'+b:b+':'+a);
      if(!keys.has(key)){keys.add(key);all.push(l);}
    }
  }
  joinScanCorners(all,width,height);
  for(const axis of inferAxes(all))all.push(axis);
  const index=indexLines(all,width,height);

  function query(point,radius,options={}){
    if(!all.length||!finite(point)||!Number.isFinite(radius)||radius<0)return [];
    const types=options.types?new Set(options.types):null,allow=k=>!types||types.has(k);
    const last=options.before?.at(-1);
    const hits=[],local={line:[],work:[],axis:[],ai:[]};
    index.near(point,radius+EPS,line=>{
      const pos=nearest(line,point),gap=distance(pos,point);
      if(gap<=radius+EPS)local[line.kind].push({line,pos,distance:gap});
    });
    function add(kind,pos,l,bias,corner=false){
      if(!allow(kind))return;
      const d=distance(pos,point);
      if(d>radius+EPS||last&&distance(pos,last)<EPS)return;
      // Exact geometry wins. Within a few screen pixels, a junction or an
      // endpoint is usually preferable to a projection just beside it.
      const score=d+Math.min(Math.max(EPS,radius),1+d*4)*bias*(options.precision ? .6 : 1);
      hits.push({kind,point:{x:pos.x,y:pos.y},line:l,distance:d,score,corner});
    }
    for(const [kind,rows] of Object.entries(local)){
      const raw=kind==='line';
      if(!raw&&!allow(kind))continue;
      rows.sort(byDistance);
      for(const {line:l,pos} of rows.slice(0,96)){
        const end=raw?'end':kind;
        add(end,l.a,l,raw ? .11 : 0);add(end,l.b,l,raw ? .11 : 0);
        if(raw)add('middle',l.mid,l,.15);
        add(kind,pos,l,raw ? .28 : kind==='axis' ? .11 : .08);
      }
      // Only local segments can possibly intersect within the capture disk.
      // Bound the quadratic portion even on a very dense technical drawing.
      if(raw&&!allow('cross')&&!allow('corner'))continue;
      const n=Math.min(rows.length,32);
      for(let i=0;i<n;i++)for(let j=0;j<i;j++){
        const a=rows[i].line,b=rows[j].line,q=crossing(a,b);
        if(!q)continue;
        const corner=isEnd(a,q)&&isEnd(b,q);
        add(raw?(corner?'corner':'cross'):kind,q,a,raw ? .04 : 0,corner);
      }
    }
    return unique(hits,Math.max(EPS,radius*.012));
  }

  function next(hit,previous){
    if(!finite(hit?.point)||!hit.line?.n||!all.length)return [];
    const origin=hit.point,from=finite(previous)?distance(previous,origin):0;
    const found=[],connected=[];
    // Follow only connected segments of the selected family. A dimension
    // crossing a duct in the background is not a junction on that duct.
    index.near(origin,EPS,l=>{
      if(connected.length<32&&l.n&&l.kind===hit.line.kind&&distance(nearest(l,origin),origin)<=EPS)connected.push(l);
    });
    for(const l of connected){
      const t=along(l,origin);
      let left={pos:l.a,t:0},right={pos:l.b,t:l.n};
      index.along(l,other=>{
        if(other===l||other.kind!==l.kind)return;
        const p=crossing(l,other);
        if(!p)return;
        const u=along(l,p);
        if(u<t-EPS&&u>=left.t-EPS)left={pos:p,t:u,other};
        if(u>t+EPS&&u<=right.t+EPS)right={pos:p,t:u,other};
      });
      for(const {pos,other} of [left,right]){
        const d=distance(pos,origin);
        if(d<=EPS)continue;
        const cos=from>EPS?((origin.x-previous.x)*(pos.x-origin.x)+(origin.y-previous.y)*(pos.y-origin.y))/(from*d):0;
        if(cos<-.9999)continue;
        const corner=!!other&&isEnd(l,pos)&&isEnd(other,pos);
        const kind=l.kind==='line'?(corner?'corner':other?'cross':'end'):l.kind;
        found.push({point:{...pos},kind,distance:d,line:l,score:1-cos,corner});
      }
    }
    return unique(found,EPS);
  }
  // A distant visual guess is never an anchor. Keep only a supported,
  // parallel run (or a real paired axis) and clip it to the common length.
  function support(a,b,target,tolerance){
    if(!finite(a)||!finite(b)||!(tolerance>0))return null;
    const run=segment(a,b,'ai');
    if(run.n<1)return null;
    const limit=Math.min(tolerance,run.n*.15);
    let best=null,score=Infinity;
    for(const l of all){
      if(l.kind!=='line'&&l.kind!=='axis'||l.n<run.n*.32)continue;
      if(Math.abs(run.ux*l.ux+run.uy*l.uy)<.9986)continue;
      const ta=along(l,a),tb=along(l,b);
      const lo=Math.max(0,Math.min(ta,tb)),hi=Math.min(l.n,Math.max(ta,tb));
      const coverage=(hi-lo)/run.n;
      if(coverage<.45)continue;
      const left=at(l,lo),right=at(l,hi);
      const gap=Math.max(Math.abs(normal(run,left)),Math.abs(normal(run,right)));
      if(gap>limit)continue;
      const penalty=l.kind==='axis'?0:target==='ducts' ? .55 : .14;
      const rank=gap/limit+penalty+.45*(1-coverage);
      if(rank>=score)continue;
      score=rank;
      const from=lo<limit*.5?l.a:left,to=l.n-hi<limit*.5?l.b:right;
      best=ta<tb?[from,to]:[to,from];
    }
    return best;
  }
  return {query,next,support};
}
