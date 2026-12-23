// Sweep both ways so each line is followed along its longer dimension.
// A track fits v = intercept + slope * (u - first) to centres of ink runs.
// Small gaps are allowed at crossings and on dashed lines.
function extend(t,u,v,width,ink){
  const x=u-t.first;
  t.streak=u===t.last+1?t.streak+1:1;
  t.maxStreak=Math.max(t.maxStreak,t.streak);
  t.width+=width;t.width2+=width*width;
  t.ink+=ink;t.ink2+=ink*ink;
  t.last=u;t.n++;t.sx+=x;t.sy+=v;t.sxx+=x*x;t.sxy+=x*v;
  t.slope=(t.n*t.sxy-t.sx*t.sy)/(t.n*t.sxx-t.sx*t.sx);
  t.intercept=(t.sy-t.slope*t.sx)/t.n;
}

async function sweep(ink,width,height,vertical,emit,checkpoint){
  const along=vertical?height:width,across=vertical?width:height;
  const stride=vertical?1:width,step=vertical?width:1;
  const bins=new Array(across);
  let tracks=[];
  function finish(t){
    const span=t.last-t.first;
    if(span<16||t.n<span*.5||Math.abs(t.slope)>(vertical ? .98 : 1.02))return;
    // Printed letters may share a baseline but vary strongly in thickness
    // and darkness. Reject such tracks, especially runs of short dashes.
    if(span<26&&(t.maxStreak<span||t.width<3*t.n||t.ink<80*t.n))return;
    if(t.maxStreak<18&&span<80||t.n*t.ink2>1.25*t.ink*t.ink)return;
    const variability=t.maxStreak>=26?1.95:1.16;
    if(t.n*t.width2>variability*t.width*t.width)return;
    // At a junction the two strokes merge, so the final run is much wider
    // and no longer centred. Continue only while ink covers the fitted axis.
    const thickness=t.width/t.n,at=u=>t.intercept+(u-t.first)*t.slope;
    function reach(start,dir){
      const limit=Math.min(32,Math.ceil(thickness*2+8));
      let n=0;
      for(let j=1;j<=limit;j++){
        const u=start+dir*j,v=Math.floor(at(u));
        if(u<0||u>=along||v<0||v>=across||ink[u*step+v*stride]<56)break;
        n=j;
      }
      return start+dir*Math.max(0,n-thickness/2);
    }
    const a=reach(t.first,-1),b=reach(t.last,1);
    if(vertical)emit(at(a),a+.5,at(b),b+.5,thickness);
    else emit(a+.5,at(a),b+.5,at(b),thickness);
  }
  for(let u=0;u<along;u++){
    if(!(u%32))await checkpoint();
    bins.fill(null);
    const active=[];
    for(const t of tracks){
      if(u-t.last>(t.n<5?2:10)){finish(t);continue;}
      active.push(t);
      t.next=t.intercept+t.slope*(u-t.first);
      const slot=Math.floor(t.next);
      if(slot>=0&&slot<across&&(!bins[slot]||bins[slot].n<t.n))bins[slot]=t;
    }
    tracks=active;
    let runs=0;
    for(let i=0;i<across;){
      const offset=u*step;
      if(ink[offset+i*stride]<56){i++;continue;}
      const start=i;
      let sum=0,moment=0;
      while(i<across&&ink[offset+i*stride]>=56){
        const weight=ink[offset+i*stride];
        sum+=weight;moment+=weight*(i+.5);i++;
      }
      if(i-start>32)continue;
      if(++runs>300)break;
      const v=moment/sum,slot=Math.floor(v);
      let nearest=null,best=1.35;
      for(let j=Math.max(0,slot-2);j<=Math.min(across-1,slot+2);j++){
        const t=bins[j];
        if(!t||t.last===u)continue;
        const error=Math.abs(t.next-v);
        if(error<best){best=error;nearest=t;}
      }
      const w=i-start,intensity=sum/w;
      if(nearest)extend(nearest,u,v,w,intensity);
      else tracks.push({first:u,last:u,n:1,streak:1,maxStreak:1,width:w,width2:w*w,ink:intensity,ink2:intensity*intensity,sx:0,sy:v,sxx:0,sxy:0,intercept:v,slope:0});
    }
  }
  tracks.forEach(finish);
}

// The caller limits the canvas dimensions. The temporary ink map costs one
// byte per pixel, and all tracks and buckets are released after each sweep.
export async function scanInk({data,width,height},emit,checkpoint){
  const ink=new Uint8Array(width*height);
  for(let i=0,j=0;i<ink.length;i++,j+=4){
    const r=data[j],g=data[j+1],b=data[j+2];
    ink[i]=255-(Math.min(r,g,b)+Math.max(r,g,b))/2;
    if(!(i%131072))await checkpoint();
  }
  await sweep(ink,width,height,false,emit,checkpoint);
  await sweep(ink,width,height,true,emit,checkpoint);
}
