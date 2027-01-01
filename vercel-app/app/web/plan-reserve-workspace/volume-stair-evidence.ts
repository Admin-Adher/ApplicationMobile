import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {PlanAnalysis,Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel,StairRun} from './volume-geometry';

// Recover stairs missed by a first pass (thin lines, dashed projection,
// revision clouds). Never promote a label, a slope arrow or a grid alone.
export function stairEvidence(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel {
  const {width:w,height:h,pixels}=sheet;
  if(!level.footprints?.length||level.purpose==='ceiling'||!lines?.length||lines.length>12000||
    !Number.isInteger(w)||!Number.isInteger(h)||w<900||w>2600||h<600||h>2600||pixels.length!==w*h)return level;
  const labels=lines.filter(t=>Array.isArray(t)&&typeof t[2]==='string'&&/^(BAJA|SUBE|DOWN|UP)$/i.test(t[2].trim())&&
    t[0]>0&&t[0]<100&&t[1]>0&&t[1]<100);
  const pct=(x:number,y:number)=>({x:x*100/w,y:y*100/h});
  const rect=(l:number,a:number,r:number,b:number)=>[pct(l,a),pct(r,a),pct(r,b),pct(l,b)];
  const inside=(p:Point)=>p.x>0&&p.x<100&&p.y>0&&p.y<100;
  const ink=(x:number,y:number)=>x>=0&&y>=0&&x<w&&y<h?255-(pixels[Math.floor(y)*w+Math.floor(x)]&255):0;
  // On a covered top sheet, a dashed continuation on one flight and
  // a closed guard on its opposed mate can survive at different JPEG
  // qualities. Require both witnesses before extending either end.
  if(level.cover&&level.purpose==='furniture'&&level.stairs?.length===2&&level.stairRuns?.length===2&&
    level.stairRuns.every(r=>!r.ascent&&!r.arrival&&r.steps>=15&&r.steps<=24)){
    const parts=level.stairs.map((q,i)=>{
      if(q.length!==4||q[0].y!==q[1].y||q[0].x!==q[3].x)return;
      const x=Math.round((q[0].x+q[1].x)*w/200),lo=Math.round(q[0].y*h/100),hi=Math.round(q[3].y*h/100);
      const n=level.stairRuns![i].steps,pitch=(hi-lo)/n;
      if(pitch<5||pitch>9||Math.abs(q[1].x-q[0].x)*w/100<19)return;
      const strength=(y:number)=>{
        let total=0;
        for(let j=x-8;j<=x+8;j++)total+=ink(j,y);
        return total/17;
      };
      const ends=[];
      for(const sign of [-1,1] as const){
        const edge=sign===1?hi:lo;
        const row=(k:number)=>Math.round(edge+k*pitch*sign);
        const line=(k:number)=>Math.max(...[-1,0,1].map(d=>strength(row(k)+d)));
        if([1,2,3].every(k=>line(k)>85&&strength(row(k-.5))<83)&&line(4)<80)ends.push({sign,extra:3});
        else if(line(1)>180&&line(2)<100&&strength(row(.5))<65)ends.push({sign,extra:1});
      }
      if(ends.length!==1)return;
      const {sign,extra}=ends[0],y=(sign===1?hi:lo)+sign*Math.round(extra*pitch);
      const poly=q.map((p,j)=>(j<2)===(sign<0)?{...p,y:y*100/h}:p);
      if(poly.every(inside))return {poly,pitch,extra,sign,steps:n+extra};
    });
    const [a,b]=parts;
    if(a&&b&&a.sign!==b.sign&&a.extra!==b.extra&&Math.abs(a.pitch-b.pitch)<.35&&Math.abs(a.steps-b.steps)<=1&&
      Math.abs(a.poly[0].x-b.poly[0].x)>5&&Math.abs(a.poly[0].y-b.poly[0].y)<4)
      return {...level,stairs:[a.poly,b.poly],stairRuns:[a,b].map(t=>({arrival:true,inferred:true,steps:t.steps,ascent:t.sign===1?-1:1}))};
  }
  if(level.stairs?.length||level.stairRuns?.length||!labels.length||labels.length>12)return level;
  const down=(s:string)=>/^(BAJA|DOWN)$/i.test(s.trim());
  if(labels.length===1){
    // Consecutive, opposite number columns share a half landing. The first
    // riser may be omitted on the upper drawing. Work in sheet pixels.
    const [x,y,text]=labels[0],arrival=down(text);
    const marks=lines.filter(t=>Array.isArray(t)&&/^\d{1,2}$/.test(t[2])&&
      Math.abs(t[0]-x)<5&&t[1]>y-1&&t[1]<y+16)
      .map(([u,v,s])=>({x:u*w/100,y:v*h/100,n:Number(s)}));
    const pick=(n:number)=>marks.filter(m=>m.n===n&&(n!==1||m.y<y*h/100+24));
    if(marks.length<17||marks.length>48)return level;
    for(const high of marks){
      if(high.n<18||high.n>32||high.n%2||Math.abs(high.y-y*h/100)>25)continue;
      const half=high.n/2,first=arrival?2:1,rows=[];
      for(let i=first;i<=high.n;i++)if(pick(i).length===1)rows.push(pick(i)[0]);
      if(rows.length!==high.n-first+1)continue;
      const right=rows[0],pitch=(rows[half-first].y-rows[2-first].y)/(half-2),gap=right.x-high.x;
      if(pitch<5||pitch>18||gap<pitch*4||gap>pitch*6.5||
        rows.some(m=>Math.abs(m.x-(m.n<=half?right:high).x)>.45*pitch||
          Math.abs(m.y-(m.n<=half?right.y+(m.n-first)*pitch:high.y+(high.n-m.n)*pitch))>.52*pitch))continue;
      const edge=high.y-pitch/2,turn=edge+half*pitch,mid=(right.x+high.x)/2;
      const side=gap*.56,clearance=gap*.065;
      const q=rect(mid-side-clearance,edge,mid-clearance,turn);
      const lower=rect(mid+clearance,turn,mid+side+clearance,edge);
      const landing=rect(q[0].x*w/100,turn,lower[1].x*w/100,turn+side);
      if(![...q,...lower,...landing].every(inside))continue;
      return {...level,stairs:[q],stairRuns:[{steps:high.n,ascent:-1,...(arrival?{arrival:true as const}:{}),
        inferred:true,fold:{lower,steps:half},landing}]};
    }
    return level;
  }
  if(!labels.every(t=>down(t[2])))return level;
  const stairs:Point[][]=[],stairRuns:StairRun[]=[];
  for(const [u,v] of labels){
    const x=Math.floor(u*w/100),y=Math.floor(v*h/100);
    const hits=[];
    for(const dir of [-1,1] as const){
      const flank=(sign:number)=>{
        for(let i=9;i<=26;i++){
          let dark=0;
          for(let j=12;j<104;j++)if(ink(x+sign*i,y+dir*j)>74)dark++;
          if(dark>=77)return i;
        }
        return 0;
      };
      const a=flank(-1),b=flank(1);
      if(!a||!b||Math.abs(a-b)>5)continue;
      const rows=Array.from({length:185},(_,j)=>{
        let total=0;
        for(let i=2-a;i<b-1;i++)total+=ink(x+i,y+j*dir);
        return total/(a+b-3);
      });
      const peaks=rows.flatMap((t,j)=>j>=3&&t>98&&t>=rows[j-1]&&t>rows[j+1]?[j]:[]);
      const start=peaks[0];
      if(!(start<=11))continue;
      let count=0,end=0;
      for(const finish of peaks){
        for(let n=15;n<=26;n++){
          const pitch=(finish-start)/n;
          if(n<=count||pitch<5.4||pitch>8.5||pitch<(a+b)*.15||pitch>(a+b)*.32)continue;
          let good=0;
          for(let i=0;i<n;i++)if(peaks.some(t=>Math.abs(t-start-i*pitch)<1.45)&&
            rows[Math.round(start+(i+.5)*pitch)]<102)good++;
          if(good>=n-1){count=n;end=finish;}
        }
      }
      if(!count)continue;
      const lo=y+dir*start,hi=y+dir*end;
      const poly=rect(x-a,Math.min(lo,hi),x+b,Math.max(lo,hi));
      if(poly.every(inside))hits.push({poly,steps:count,ascent:dir===1?-1 as const:1 as const});
    }
    if(hits.length!==1)return level;
    const {poly,steps,ascent}=hits[0];
    if(stairs.some(q=>Math.abs(q[0].x-poly[0].x)<2))return level;
    stairs.push(poly);stairRuns.push({steps,ascent,arrival:true,inferred:true});
  }
  if(!stairRuns.some(r=>r.ascent!==stairRuns[0].ascent)||
    Math.max(...stairRuns.map(r=>r.steps))-Math.min(...stairRuns.map(r=>r.steps))>2)return level;
  return {...level,stairs,stairRuns};
}
