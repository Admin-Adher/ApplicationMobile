// Look for two continuous edges across the AI's approximate route. Only
// straighten an isolated straight run. Preserve elbows, oblique runs and
// ambiguous backgrounds for the reviewer. Width here is graphical, never m.
function align(run, pixels, w, h){
  if(run.points.length!==2)return null;
  const [a,b]=run.points,vertical=Math.abs(a.x-b.x)*w<Math.abs(a.y-b.y)*h;
  const unit=(vertical?h:w)/1000,across=(vertical?w:h)/1000;
  const u=(vertical?a.y:a.x)*unit,v=(vertical?b.y:b.x)*unit;
  const length=Math.abs(v-u);
  if(length<40 || Math.abs(vertical?a.x-b.x:a.y-b.y)*across>length*.035)return null;
  const centre=(vertical?a.x+b.x:a.y+b.y)*across/2;
  const bound=vertical?w:h,range=Math.min(95,Math.ceil(w*.047));
  const lo=Math.max(2,Math.floor(centre-range)),hi=Math.min(bound-3,Math.ceil(centre+range));
  const samples=56,profile=[];
  for(let col=lo;col<=hi;col++){
    let strength=0;
    for(let i=0;i<samples;i++){
      const row=Math.min((vertical?h:w)-1,Math.floor(Math.min(u,v)+length*(i+.5)/samples));
      const offset=4*(vertical?row*w+col:col*w+row);
      const ink=255-(pixels[offset]+pixels[offset+1]+pixels[offset+2])/3;
      strength+=Math.max(0,Math.min(1,(ink-36)/110));
    }
    profile.push(strength/samples);
  }
  const peaks=[];
  for(let i=0;i<profile.length;){
    if(profile[i]<.76){i++;continue;}
    const start=i;
    let sum=0,weight=0;
    while(i<profile.length&&profile[i]>.47){sum+=(lo+i+.5)*profile[i];weight+=profile[i++];}
    if(i-start<=Math.max(6,w*.007))peaks.push({at:sum/weight,score:weight/(i-start)});
  }
  let best;
  for(let i=0;i<peaks.length;i++)for(let j=i+1;j<peaks.length;j++){
    const l=peaks[i],r=peaks[j],mid=(l.at+r.at)/2,gap=r.at-l.at;
    if(gap<Math.max(4,w*.003)||gap>w*.08||Math.abs(mid-centre)>Math.min(w*.024,gap*.85))continue;
    const hint=run.width*w/1000;
    if(hint>0 && (gap>4*hint || gap<hint/4))continue;
    const score=Math.min(l.score,r.score)-.16*Math.abs(mid-centre)/range;
    if(score>.68&&(!best||score>best.score))best={mid,gap,score};
  }
  if(!best)return null;
  return {vertical,centre:best.mid/across,lo:Math.min(u,v)/unit,hi:Math.max(u,v)/unit,
    width:best.gap*1000/w,unit,across};
}

export function refineDucts(result,canvas){
  if(!Array.isArray(result?.ducts)||!result.ducts.length||result.ducts.length>32)return result;
  const w=canvas.width,h=canvas.height;
  if(!w||!h||w*h>2560000)return result;
  let pixels;
  try {pixels=canvas.getContext('2d').getImageData(0,0,w,h).data;}catch{return result;}
  const runs=result.ducts.map(run=>run?.points?.length===2 &&
    run.points.every(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)&&p.x>=0&&p.x<=1000&&p.y>=0&&p.y<=1000)
    ? align(run,pixels,w,h):null);
  const omit=new Set();
  // Coalesce split proposals on the very same detected pair of edges, but
  // never bridge a gap. Drop a spurious short jog only at such a shared seam.
  for(let i=0;i<runs.length;i++){
    const r=runs[i];if(!r||omit.has(i))continue;
    for(let j=i+1;j<runs.length;j++){
      const t=runs[j];
      if(!t||omit.has(j)||t.vertical!==r.vertical||Math.abs(t.centre-r.centre)*r.across>1.5||
        Math.abs(t.width-r.width)>2||Math.max(t.lo,r.lo)-Math.min(t.hi,r.hi)>1e-6)continue;
      const seam=Math.max(t.lo,r.lo);
      if(Math.abs(Math.min(t.hi,r.hi)-seam)<1){
        result.ducts.forEach((s,k)=>{
          if(runs[k]||s?.points?.length!==2)return;
          if(s.points.every(p=>Math.abs((r.vertical?p.y:p.x)-seam)<1 &&
              Math.abs((r.vertical?p.x:p.y)-r.centre)*r.across<=r.width*w/1000*.7))omit.add(k);
        });
      }
      r.lo=Math.min(t.lo,r.lo);r.hi=Math.max(t.hi,r.hi);omit.add(j);
    }
  }
  const ducts=[];
  result.ducts.forEach((item,i)=>{
    if(omit.has(i))return;
    const r=runs[i];
    if(!r){ducts.push(item);return;}
    const axis=n=>Math.min(1000,Math.max(0,n));
    const points=[r.lo,r.hi].map(n=>r.vertical?{x:r.centre,y:axis(n)}:{x:axis(n),y:r.centre});
    ducts.push({...item,points,width:r.width});
  });
  return {...result,ducts};
}
