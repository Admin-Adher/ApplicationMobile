// Repeated bays on one sheet. Only use registered, visible detail outlines,
// already placed in this sheet's frame. No identifiers, source labels or
// example images are returned. The result is a review suggestion only.
type Point={x:number;y:number};
type Texture={w:number;h:number;cells:string};
type Shape={polygon?:Point[]};
type Reference<K extends string>=Shape & {
  category?:K; reference?:string; candidate?:boolean; inferred?:boolean;
};
type Suggestion<K extends string>=Point & {
  category:K; polygon:Point[]; similarity:number; agreement:number;
};
type Rect={l:number;r:number;t:number;b:number};
type Part<K extends string>=Rect & {category:K;polygon:Point[]};
const mid=(r:Rect)=>(r.l+r.r)/2;
const width=(r:Rect)=>r.r-r.l;
const height=(r:Rect)=>r.b-r.t;
function bounds(p:Point[]):Rect{
  const x=p.map(v=>v.x),y=p.map(v=>v.y);
  return {l:Math.min(...x),r:Math.max(...x),t:Math.min(...y),b:Math.max(...y)};
}
function valid(p?:Point[]):p is Point[]{
  return !!p && p.length>=3 && p.length<=96 &&
    p.every(q=>q && Number.isFinite(q.x) && Number.isFinite(q.y) &&
      q.x>=0 && q.y>=0 && q.x<=100 && q.y<=100);
}
function boxMatch(a:Rect,b:Rect){
  const area=Math.max(0,Math.min(a.r,b.r)-Math.max(a.l,b.l))*
    Math.max(0,Math.min(a.b,b.b)-Math.max(a.t,b.t));
  return area/(width(a)*height(a)+width(b)*height(b)-area || 1);
}
function median(v:number[]){return v.sort((a,b)=>a-b)[Math.floor(v.length/2)]}

// Bilinear sampling at cell centers. Reject empty regions and bands
// explained almost entirely by long horizontal or vertical rulings.
function patch(sample:(x:number,y:number)=>number,x:number,w:number,t:number,b:number){
  const size=20,out=new Float64Array(size*size);
  const rows=new Float64Array(size),cols=new Float64Array(size);
  let sum=0;
  for(let i=0;i<size;i++)for(let j=0;j<size;j++){
    const u=x+w*.87*((i+.5)/size-.5)-.5,v=t+(b-t)*(.05+.9*(j+.5)/size)-.5;
    const a=Math.floor(u),c=Math.floor(v),dx=u-a,dy=v-c;
    const n=(sample(a,c)*(1-dx)+sample(a+1,c)*dx)*(1-dy)+
      (sample(a,c+1)*(1-dx)+sample(a+1,c+1)*dx)*dy;
    out[i*size+j]=n;
    sum+=n;rows[j]+=n;cols[i]+=n;
  }
  const mean=sum/out.length;
  let energy=0,residual=0;
  for(let i=0;i<out.length;i++){
    const d=out[i]-=mean;
    energy+=d*d;
    residual+=(d+2*mean-(rows[i%size]+cols[Math.floor(i/size)])/size)**2;
  }
  if(!(energy>out.length && residual>.18*energy))return;
  const norm=Math.sqrt(energy);
  for(let i=0;i<out.length;i++)out[i]/=norm;
  return out;
}

export function analogy<K extends string>(texture:Texture|undefined,outlines:Shape[],references:Reference<K>[]):Suggestion<K>[]{
  const result:Suggestion<K>[]=[];
  if(!texture || outlines.length<4 || outlines.length>180 || references.length<9 || references.length>320)return result;
  const {w,h,cells}=texture;
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<30||Math.max(w,h)>416||
    typeof cells!=='string'||cells.length!==w*h||/[^A-P]/.test(cells))return result;
  const sources=new Map<string,Part<K>[]>();
  const anchors=outlines.filter(s=>valid(s.polygon)).map(s=>bounds(s.polygon!));
  for(const f of references){
    if(f.candidate||f.inferred||!f.category||!f.reference||!valid(f.polygon))continue;
    const g=sources.get(f.reference)??[];
    g.push({...bounds(f.polygon),category:f.category,polygon:f.polygon});
    sources.set(f.reference,g);
  }
  if(sources.size<3 || sources.size>48)return result;
  const registered=references.filter(f=>valid(f.polygon)).map(f=>bounds(f.polygon!));
  let budget=2200;
  // Work in the row's frame, allowing either direction on either page axis.
  for(const swap of [false,true])for(const reverse of [false,true]){
    const across=swap?h:w,along=swap?w:h;
    const map=({x,y}:Point)=>({x:(swap?y:x)*across/100,y:(reverse?100-(swap?x:y):(swap?x:y))*along/100});
    const unmap=({x,y}:Point)=>{
      const u=x*100/across,v=reverse?100-y*100/along:y*100/along;
      return swap?{x:v,y:u}:{x:u,y:v};
    };
    const rect=(p:Rect)=>bounds([map({x:p.l,y:p.t}),map({x:p.r,y:p.b})]);
    const sample=(x:number,y:number)=>{
      if(x<0||y<0||x>=across||y>=along)return NaN;
      const a=reverse?along-1-y:y;
      return cells.charCodeAt(swap?x*w+a:a*w+x)-65;
    };
    const bands=anchors.map(rect).filter(a=>width(a)>=10&&height(a)>=width(a)&&height(a)<=width(a)*3);
    const assigned=new Set<Rect>();
    for(const seed of bands){
      if(assigned.has(seed))continue;
      const cluster=bands.filter(p=>Math.abs(width(p)/width(seed)-1)<.1 &&
        Math.abs(p.b-seed.b)<.08*width(seed)).sort((a,b)=>mid(a)-mid(b));
      // Two passes can return nearly coincident outlines. A bay still
      // contributes a single vote even when several contours survive.
      const row=cluster.filter((p,i)=>!i||mid(p)-mid(cluster[i-1])>.1*width(seed));
      if(row.length<4||row.some((p,i)=>i>0&&mid(p)-mid(row[i-1])<width(seed)*.85))continue;
      cluster.forEach(a=>assigned.add(a));
      const span=median(row.map(width));
      const templates=[];
      for(const [id,parts] of sources){
        const local=parts.map(p=>({...rect(p),category:p.category,polygon:p.polygon.map(map)}));
        const bases=local.filter(p=>Math.abs(width(p)/span-1)<.16&&
          Math.abs(p.b-seed.b)<.13*span&&row.some(r=>Math.abs(mid(r)-mid(p))<.1*span));
        if(bases.length!==1)continue;
        const base=bases[0],slot=row.find(r=>Math.abs(mid(r)-mid(base))<.1*span)!;
        const group=local.filter(p=>p.b<=base.t+span*.035 && p.t>=base.t-1.6*span &&
          p.l>=slot.l-.06*span && p.r<=slot.r+.06*span && Math.min(width(p),height(p))>1.5);
        if(group.length<2||group.length>10||new Set(group.map(p=>p.category)).size!==group.length)continue;
        group.sort((a,b)=>a.category<b.category?-1:1);
        templates.push({id,slot,group,category:base.category});
      }
      if(templates.length<3||new Set(templates.map(s=>s.slot)).size!==templates.length)continue;
      const t=median(templates.map(s=>Math.min(...s.group.map(p=>p.t))));
      const b=median(templates.map(s=>Math.max(...s.group.map(p=>p.b))));
      if(b-t<9)continue;
      const pixels=templates.map(s=>{
        const values=[];
        for(let i=-5;i<=5;i++){
          if(--budget<0)return [];
          const dx=i/4;
          const valuesAt=patch(sample,mid(s.slot)-dx,span,t,b);
          if(valuesAt)values.push({dx,valuesAt});
        }
        return values;
      });
      for(const target of row){
        if(budget<0||result.length>=24)return result;
        if(templates.some(s=>s.slot===target))continue;
        if(--budget<0)return result;
        const dest=patch(sample,mid(target),span,t,b);
        if(!dest)continue;
        const ranked=templates.map((s,i)=>{
          let best=-1,shift=0;
          for(const {dx,valuesAt} of pixels[i]){
            let score=0;
            for(let j=0;j<dest.length;j++)score+=dest[j]*valuesAt[j];
            if(score>best){best=score;shift=dx}
          }
          return {...s,score:best,offset:mid(target)-mid(s.slot)+shift};
        }).sort((a,b)=>b.score-a.score);
        const first=ranked[0],top=ranked.slice(0,3);
        if(first.score<.72||top[2].score<.62||top.some(s=>s.category!==first.category||
          s.group.length!==first.group.length||s.group.some((p,i)=>p.category!==first.group[i].category)))continue;
        // Transfer one complete template. Slivers assembled from different
        // details would silently manufacture new partition boundaries.
        const translated=top.map(s=>s.group.map(p=>{
          const polygon=p.polygon.map(q=>unmap({x:q.x+s.offset,y:q.y}));
          return {...bounds(polygon),polygon,category:p.category};
        }));
        let agreement=1;
        const medoids=translated.map(group=>{
          let total=0;
          for(const other of translated)for(let i=0;i<group.length;i++){
            const similar=boxMatch(group[i],other[i]);
            agreement=Math.min(agreement,similar);
            total+=similar;
          }
          return {group,total};
        }).sort((a,b)=>b.total-a.total);
        if(agreement<.7)continue;
        for(const p of medoids[0].group){
          if(!valid(p.polygon)||registered.some(r=>boxMatch(p,r)>.1))continue;
          const center={x:mid(p),y:(p.t+p.b)/2};
          let inside=false;
          for(let i=0,j=p.polygon.length-1;i<p.polygon.length;j=i++){
            const a=p.polygon[i],z=p.polygon[j];
            if((a.y>center.y)!==(z.y>center.y)&&center.x<(z.x-a.x)*(center.y-a.y)/(z.y-a.y)+a.x)inside=!inside;
          }
          if(!inside||result.length>=24)continue;
          registered.push(p);
          result.push({...center,polygon:p.polygon,category:p.category,agreement,similarity:top[2].score});
        }
      }
    }
  }
  return result;
}
