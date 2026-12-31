import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Slider=WallTrace & {panels:number};
function staggered(a:number,b:number,c:number,d:number,e:number){
  return b>a+.28&&c>b+.25&&d>e+.36&&Math.abs(c-d)<.65&&Math.abs(b-e)<.62;
}
const stack=(a:number,b:number,c:number,d:number,e:number)=>
  staggered(a,b,c,d,e)||staggered(e,d,c,b,a);


// Rotated plans can quantize a long track and its two jambs to different
// angles. A lounge supplies a local coordinate frame only. The rails, jambs,
// overlap depths and two independent travel marks must all be on the page.
export function loungeGlazing(sheet:SheetPixels,level:VolumeLevel,supported:(p:Point)=>boolean){
  const {width:w,height:h,pixels}=sheet,original=level.structuralWalls??[];
  const tables=level.lowTables??[],sofas=level.sofas??[];
  const blocked=[level.jambs,level.doors,level.passages,level.openings,level.sliders,level.thresholds,level.rails,level.posts,
    level.halls,level.slidingAccess,level.suiteAccess,level.sideAccess,level.panelTracks,level.swingPairs].flatMap(a=>a??[]);
  if(!tables.length||!sofas.length||tables.length>32||sofas.length>100||!original.length||original.length>512||
     blocked.length>512||!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<100||Math.max(w,h)>2400||
     w*h>4e6||pixels.length!==w*h)return;
  const valid=(p:Point)=>p&&p.x>=0&&p.x<100&&p.y>=0&&p.y<100;
  if([...original,...blocked].some(e=>!valid(e.a)||!valid(e.b))||
     [...sofas,...tables].some(q=>q.length!==4||!q.every(valid)))return;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const sliders:Slider[]=[];
  let walls=original,budget=40;
  for(const table of tables)for(const sign of [-1,1]){
    const [a,b,c]=table.map(px);
    const scale=Math.hypot(b.x-a.x,b.y-a.y);
    if(scale<20||scale>68)continue;
    const u=sign*(b.x-a.x)/scale,v=sign*(b.y-a.y)/scale,x=(a.x+c.x)/2,y=(a.y+c.y)/2;
    const along=(p:Point)=>u*(p.x-x)+v*(p.y-y);
    const across=(p:Point)=>u*(p.y-y)-v*(p.x-x);
    const at=(t:number,d:number)=>({x:(x+u*t-v*d)*100/w,y:(y+v*t+u*d)*100/h});
    const frame=(wall:WallTrace)=>{
      const p=px(wall.a),q=px(wall.b),i=along(p),j=along(q);
      return {wall,l:Math.min(i,j),r:Math.max(i,j),a:across(p),b:across(q)};
    };
    if(!sofas.some(q=>{
      const s=frame({a:q[0],b:q[1]});
      return s.l<0&&s.r>0&&s.r-s.l>scale*1.35&&Math.max(s.a,s.b)<-scale*.25&&
        Math.min(s.a,s.b)>-scale*2&&Math.abs(s.a-s.b)<scale*.2;
    }))continue;
    const ink=(t:number,n:number)=>{
      const i=Math.floor(x+u*t-v*n),j=Math.floor(y+v*t+u*n);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const p=pixels[j*w+i];
      return ((p&255)+(p>>>8&255)+(p>>>16&255))/3;
    };
    const lines=walls.map(frame);
    for(const run of lines){
      const size=run.r-run.l,d=(run.a+run.b)/2;
      if(size<100||size>260||size<scale*3||size>scale*5.5||Math.abs(run.a-run.b)>size*.055||
        Math.abs(run.l+run.r)>size*.25||d<size*.22||d>size*.59)continue;
      if(--budget<0)return;
      const radius=Math.ceil(size*.055);
      const light=(k:number,t:number,spread:number)=>{
        let total=0,n=0;
        for(let i=Math.ceil(t-spread);i<=t+spread;i++){total+=ink(i,k);n++;}
        return total/(255*n);
      };
      // Find the first continuous rail from the room side. Short strokes
      // from curtains and dimension strings cannot supply this support.
      let top=Math.round(d)-radius;
      const mid=(run.r+run.l)/2;
      while(top<d+3&&light(top,mid,size*.37)>.24)top++;
      if(top>=d+3)continue;
      const jamb=(dir:number)=>{
        for(let i=Math.ceil(size*.36);i<=size*.61;i++){
          const t=Math.round(mid)+dir*i;
          let above=0,below=0;
          for(let j=2;j<=11;j++){
            if(ink(t,top-j)<165)above++;
            if(ink(t,top+8+j)<165)below++;
          }
          if(above>=6&&below>=7)return t;
        }
      };
      const l=jamb(-1),r=jamb(1);
      if(l===undefined||r===undefined||r-l<size*.81||r-l>size*1.1)continue;
      const len=r-l;
      // The second rail can be antialiased on opposite sides in adjacent
      // columns. Require continuous ink across both tracks, including ends.
      const rail=(j:number)=>{
        let gap=0,miss=0;
        for(let i=l+2;i<r-2;i++){
          if(Math.min(ink(i,j),ink(i,j+1))<175)gap=0;
          else if(++gap>2||++miss>len*.045)return false;
        }
        return true;
      };
      if(!rail(top))continue;
      let bottom=top+8;
      while(bottom>=top+5&&!rail(bottom))bottom--;
      if(bottom<top+5)continue;
      const depth=(n:number,j:number)=>{
        let result=0;
        for(let k=top;k<=bottom+1;k++)result+=light(k,l+len*(j+.5)/n,len*.29/n);
        return result;
      };
      const motion=(n:number,j:number)=>{
        const pitch=len/n,t=l+pitch*(j+.5);
        for(let k=top-4;k<top;k++){
          const contrast=Math.min(light(k,t-pitch*.33,pitch*.065),light(k,t+pitch*.33,pitch*.065))-
            light(k,t,pitch*.135);
          if(contrast>.25)return true;
        }
        return false;
      };
      const [p,q,s,t]=[0,1,2,3].map(i=>depth(4,i));
      const graded=(a:number,b:number,c:number,d:number)=>b>a+.34&&c>b+.34&&d>c+.34&&d-a>2;
      let panels=0;
      if((graded(p,q,s,t)||graded(t,s,q,p))&&motion(4,1)&&motion(4,2))panels=4;
      else{
        const [a,b,c,d,e]=[0,1,2,3,4].map(i=>depth(5,i));
        if(stack(a,b,c,d,e)&&
           [1,2,3].filter(i=>motion(5,i)).length>=2)panels=5;
      }
      if(!panels)continue;
      const center=(top+bottom+1)/2;
      // Never cut a separate wall running beside the track.
      if(d<top-.5||d>bottom+1.25)continue;
      const overlap=(f:ReturnType<typeof frame>)=>Math.min(f.r,r)-Math.max(f.l,l);
      const acrossTrack=(f:ReturnType<typeof frame>)=>Math.min(f.a,f.b)<center+5&&Math.max(f.a,f.b)>center-5;
      if(![.025,.15,.35,.5,.65,.85,.975].every(f=>supported(at(l+len*f,center)))||
         [...blocked,...sliders].map(frame).some(f=>overlap(f)>=0&&acrossTrack(f)))continue;
      const cuts=lines.filter(f=>f===run||overlap(f)>10&&Math.abs(f.a-f.b)<2&&
        Math.min(f.a,f.b)>=top-1&&Math.max(f.a,f.b)<=bottom+1);
      // A parallel continuation may end on the inside face of a thick
      // jamb. Keep it intact and stop the glazing at the inner endpoint.
      let first=l,last=r;
      for(const f of lines){
        if(cuts.includes(f)||!acrossTrack(f)||f.r<=l+4||f.l>=r-4)continue;
        if(Math.abs(f.a-f.b)>.65||Math.min(f.a,f.b)<top-1||Math.max(f.a,f.b)>bottom+1||
          overlap(f)>Math.min(8,len*.045))continue;
        if(f.l<l-12)first=Math.max(first,f.r);
        if(f.r>r+12)last=Math.min(last,f.l);
      }
      if(lines.some(f=>!cuts.includes(f)&&f.r>Math.max(l+4,first)&&f.l<Math.min(r-4,last)&&acrossTrack(f)))continue;
      const result=walls.filter(w=>!cuts.some(f=>f.wall===w));
      const left=at(first,center),right=at(last,center);
      if(!valid(left)||!valid(right))continue;
      for(const f of cuts){
        const {a,b}=f.wall,forward=along(px(a))<along(px(b));
        if(f.l<l-1)result.push({a:forward?a:b,b:left});
        if(f.r>r+1)result.push({a:right,b:forward?b:a});
      }
      if(result.length>512||sliders.length>=12)return;
      walls=result;
      sliders.push({a:left,b:right,panels});
      // The opposite wall may contain a second track beyond the dining
      // table. Its own ink must prove every leaf and both stops, even
      // where the drawing on the near side is perfectly symmetrical.
      const dining=level.tables?.filter(q=>{
        if(q.length!==4||!q.every(valid))return false;
        const p=px(q[0]),r=px(q[2]);
        const t=(along(p)+along(r))/2,d=(across(p)+across(r))/2;
        return Math.abs(t-mid)<len*.24&&d< -len*.35&&d> -len;
      });
      if(dining?.length!==1)break;
      const farLines=walls.map(frame);
      const nearSpan=(f:ReturnType<typeof frame>)=>overlap(f)>len*.28&&
        Math.abs(f.a-f.b)<len*.04&&f.a<center-len*1.25&&f.a>center-len*2.7;
      const printed=farLines.filter(nearSpan);
      if(!printed.length||printed.length>6)break;
      const channel=(k:number,t:number)=>{
        let sum=0;
        for(let i=k-7;i<=k;i++)sum+=light(i,t,len*.29/panels);
        return sum;
      };
      const travel=(k:number,j:number)=>{
        const pitch=len/panels,t=l+(j+.5)*pitch;
        for(let y=k+1;y<=k+4;y++)
          if(Math.min(light(y,t-pitch*.34,pitch*.055),light(y,t+pitch*.34,pitch*.055))-light(y,t,pitch*.14)>.32)return true;
        return false;
      };
      // A coloured revision can cover one leaf while the travel marks
      // and the rails remain legible. Recheck the same five-leaf profile
      // in the darkest colour channel, excluding bright lettering.
      const annotatedStack=(k:number)=>{
        const depths:number[]=[];
        let overprint=0;
        for(let j=0;j<5;j++){
          const samples:number[]=[];
          let marked=0;
          for(let t=Math.ceil(l+len*(j+.16)/5);t<=l+len*(j+.84)/5;t++){
            let depth=0,colour=0;
            for(let d=k-7;d<=k;d++){
              const i=Math.floor(x+u*t-v*d),row=Math.floor(y+v*t+u*d);
              if(i<0||i>=w||row<0||row>=h)return false;
              const p=pixels[row*w+i],r=p&255,g=p>>>8&255,b=p>>>16&255;
              const darkest=Math.min(r,g,b);
              depth+=darkest/255;
              if(Math.max(r,g,b)-darkest>55)colour++;
            }
            if(colour>=4)marked++;
            samples.push(depth);
          }
          if(marked>samples.length*.5){
            if(j!==1&&j!==3)return false;
            overprint++;
          }
          samples.sort((a,b)=>a-b);
          depths.push(samples[Math.floor(samples.length*.2)]);
        }
        const [a,b,c,d,e]=depths;
        return overprint===1&&stack(a,b,c,d,e);
      };
      const end=(x:number,k:number)=>{
        let best=0,t;
        for(let i=x-6;i<=x+6;i++){
          let marks=0;
          for(let j=k-13;j<=k+12;j++)if(ink(i,j)<168)marks++;
          if(marks>=18&&marks>best){best=marks;t=i;}
        }
        return t;
      };
      const offsets=new Set<number>();
      for(const f of printed)for(let k=Math.floor(Math.min(f.a,f.b));k<Math.max(f.a,f.b)+9;k++)offsets.add(k);
      for(const k of offsets){
        if(!rail(k-1)||!rail(k-7))continue;
        const depths=Array.from({length:panels},(_,i)=>channel(k,l+len*(i+.5)/panels));
        const [a,b,c,d,e]=depths;
        const motionAcross=()=>{
          if(travel(k,1)&&travel(k,2))return true;
          // On some prints the arrows lie over the top rail. Require
          // very clear depth changes and curtains at both jambs instead.
          if(Math.abs(a-d)<2.7)return false;
          for(const dir of [-1,1]){
            let rises=0,prev=false;
            for(let t=3;t<len*.19;t++){
              const x=dir===1?l+t:r-t;
              const hit=ink(x,k+2)<145;
              if(hit&&!prev)rises++;
              prev=hit;
            }
            if(rises<4)return false;
          }
          return true;
        };
        let annotated=false;
        if(panels===4){
          // A subpixel change in the reference table can put a sample
          // column between two pixels. Keep the same strict test across
          // all four leaves and both travel marks at the measured stops.
          const shifted=(delta:number)=>{
            const [p,q,r,s]=Array.from({length:4},(_,i)=>channel(k,l+len*(i+.5)/4+delta));
            return graded(p,q,r,s)||graded(s,r,q,p);
          };
          if(!graded(a,b,c,d)&&!graded(d,c,b,a)&&!shifted(-.5)&&!shifted(.5))continue;
          if(!motionAcross())continue;
        }else{
          const moves=[1,2,3].filter(i=>travel(k,i)).length;
          if(moves<2)continue;
          if(!stack(a,b,c,d,e)){
            if(moves!==3||!annotatedStack(k))continue;
            annotated=true;
          }
        }
        const start=end(l,k),stop=end(r,k);
        if(start===undefined||stop===undefined||Math.abs(stop-start-len)>len*.065)continue;
        const axis=k-3.5;
        const spans=(f:ReturnType<typeof frame>)=>f.l<stop-4&&f.r>start+4&&
          Math.min(f.a,f.b)<axis+5&&Math.max(f.a,f.b)>axis-5;
        const cuts=printed.filter(f=>spans(f)&&Math.abs((f.a+f.b)/2-axis)<=4&&
          Math.max(Math.abs(f.a-axis),Math.abs(f.b-axis))<=6);
        // A coloured note can split the trace into two pieces. Require
        // the shorter piece to continue the longer one towards a jamb.
        // Never trim a separate, parallel trace beside the original.
        if(annotated&&cuts.length===1){
          const main=cuts[0];
          const fragments=farLines.filter(f=>spans(f)&&overlap(f)>len*.15&&Math.abs(f.a-f.b)<1&&
            Math.max(Math.abs(f.a-axis),Math.abs(f.b-axis))<2&&Math.abs(f.a+f.b-main.a-main.b)<3&&
            (f.r>stop&&f.l>=main.r&&f.l-main.r<len*.2||f.l<start&&f.r<=main.l&&main.l-f.r<len*.2));
          if(fragments.length===1)cuts.push(fragments[0]);
        }
        // A broad, dark stack can generate one short diagonal vote
        // inside the rails. Only trim a vote buried in the dark half,
        // ending at its own jamb, with no free-standing stroke.
        const buried=(f:ReturnType<typeof frame>)=>{
          if(cuts.length!==1||overlap(cuts[0])<len*.9||!travel(k,1)||!travel(k,2))return false;
          const sign=a>d?1:-1;
          const outside=sign>0?f.r-stop:start-f.l;
          const extent=f.r-f.l;
          if(outside<0||outside>len*.075||extent<len*.38||extent>len*.6||
             Math.abs(f.a-f.b)>extent*.23||Math.abs(f.a-f.b)<extent*.1)return false;
          const forward=sign*along(px(f.wall.a))<sign*along(px(f.wall.b));
          const first=forward?f.a:f.b,last=forward?f.b:f.a;
          if(first<axis||first>axis+6||last>axis-5||last<axis-11)return false;
          let dense=0;
          const origin=sign>0?f.l:f.r;
          if((origin-mid)*sign<0)return false;
          // A real junction at either end takes priority over the pattern.
          const near=(p:Point,q:Point)=>Math.hypot((p.x-q.x)*w/100,(p.y-q.y)*h/100)<3;
          if(farLines.some(other=>other!==f&&[other.wall.a,other.wall.b].some(p=>
            near(p,f.wall.a)||near(p,f.wall.b))))return false;
          for(let j=1;j<=16;j++){
            const t=origin+sign*extent*j/20,n=first+(last-first)*j/20;
            if(ink(t,n)<165&&ink(t,n-2)<165&&ink(t,n+2)<165)dense++;
          }
          return dense>=12;
        };
        if(panels===4)for(const f of farLines){
          if(spans(f)&&!cuts.includes(f)&&buried(f))cuts.push(f);
        }
        if(!cuts.length||farLines.some(f=>spans(f)&&!cuts.includes(f))||
           [...blocked,...sliders].map(frame).some(spans))continue;
        // Never bridge a missing piece of the slab or jump across a
        // courtyard to another dwelling with a matching parallel facade.
        const support=(f:number,t:number)=>supported(at(start+f*(stop-start),axis+(center-axis)*t));
        if(![.03,.15,.38,.5,.75,.9,.97].every(f=>[0,.25,.5,.75].every(t=>{
          if(support(f,t))return true;
          // A deep jamb may narrow the room behind the rail. Permit
          // only an outside edge within two percent of the sample.
          if(!annotated||!t||f>.1&&f<.9)return false;
          return !support(f<.5?0:1,t)&&support(f<.5?.05:.95,t);
        })))continue;
        if(annotated){
          // Keep the entire opening on the slab even when one rail
          // overlaps a small notch in the mask beneath the annotation.
          let solid=true;
          for(let i=start+3;i<stop-3;i+=.5)if(!supported(at(i,axis))){solid=false;break;}
          if(!solid)continue;
        }
        const p=at(start,axis),q=at(stop,axis);
        if(!valid(p)||!valid(q))continue;
        const next=walls.filter(w=>!cuts.some(f=>f.wall===w));
        for(const f of cuts){
          const {a,b}=f.wall,forward=along(px(a))<along(px(b));
          const clip=(s:number,edge:Point)=>{
            if(printed.includes(f))return edge;
            const y=forward?f.a:f.b,z=forward?f.b:f.a;
            return at(s,y+(z-y)*(s-f.l)/(f.r-f.l));
          };
          if(f.l<start-1)next.push({a:forward?a:b,b:clip(start,p)});
          if(f.r>stop+1)next.push({a:clip(stop,q),b:forward?b:a});
        }
        if(next.length>512||sliders.length>=12)return;
        walls=next;
        sliders.push({a:p,b:q,panels});
        break;
      }
      break;
    }
  }
  if(sliders.length)return {walls,sliders};
}
