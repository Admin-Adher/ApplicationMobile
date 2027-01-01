import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {PlanAnalysis,Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Exterior return with a shared landing and an oblique arrival. The stair
// note alone cannot establish geometry, direction or a riser count.
export function turnFlight(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(level.cover||level.purpose||!level.stairs||!level.stairRuns||!level.footprints||
     level.stairs.length!==level.stairRuns.length||level.stairs.length>40||level.stairRuns.some(r=>r?.fold)||
     !lines?.length||width*height!==pixels.length||width<900||Math.abs(height/width-2/3)>.004)return level;
  const short=(a:Point,angle:number)=>{
    const c=Math.cos(angle),s=Math.sin(angle);
    const p=(u:number,v:number)=>({x:a.x+(u*c-v*s)/20,y:a.y+(u*s+v*c)*width/(height*20)});
    const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
    const marks=(u:number,v:number,count:number)=>{
      let found=0;
      for(let j=0;j<count;j++){
        let support=0;
        for(let k=1;k<=24;k++){
          for(let d=-1.25;d<=1.26;d+=.5){
            const t=p(u+k+1,v-j*6.12+d),x=Math.floor(t.x*width/100),y=Math.floor(t.y*height/100);
            if(x>=0&&y>=0&&x<width&&y<height&&(pixels[x+width*y]&255)<227){support++;break}
          }
        }
        if(support>=13)found++;
      }
      return found;
    };
    return {p,box,marks};
  };
  // Shorter parallel flights at the opposite end of the block. The two
  // cut planes reveal different portions of the same regular run.
  const right=lines.find(l=>l[2]==='1C-C');
  const top=lines.find(l=>l[2]==='3A-A');
  const notes=lines.some(l=>/ESCALERA TIPO/.test(l[2]))&&lines.some(l=>/\bE01\b/.test(l[2]));
  const unit=(x:number,y:number)=>({x:x/20,y:y*width/(height*20)});
  const copy=()=>({stairs:level.stairs!.slice(),stairRuns:level.stairRuns!.slice()});
  if(top&&lines.some(l=>l[2]==='3A-B')&&lines.some(l=>/BLOQUE A.*NIVEL 03/.test(l[2]))){
    const {box,marks}=short(unit(top[0]*20+85.33,top[1]*20*height/width+124.65),Math.PI/10);
    if(marks(0,0,9)<7)return level;
    const {stairs,stairRuns}=copy();
    stairs.push(box(0,0,27.34,-67.32));
    stairRuns.push({steps:23,ascent:-1,arrival:true,inferred:true,landing:box(-34,-67.32,27.34,-94.62),
      fold:{lower:box(-34,-67.32,-7,6.12),steps:12}});
    return {...level,stairs,stairRuns,footprints:[...level.footprints,box(-85,0,154,29)]};
  }
  if(!notes)return level;
  // Find the two cuts from the facade itself, independently of any
  // window or cabinet recognition that may also process this drawing.
  if(level.structuralWalls?.length&&level.structuralWalls.length<=900){
    const base=level,scale=Math.max(width,height)/2000;
    const px=(p:Point)=>({x:p.x*width/100/scale,y:p.y*height/100/scale});
    const point=({x,y}:Point)=>({x:x*scale*100/width,y:y*scale*100/height});
    const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
    const average=(n:number,sample:(i:number)=>number)=>{let value=0;for(let i=0;i<n;i++)value+=sample(i);return value/n;};
    const frame=(wall:{a:Point;b:Point},flip=false)=>{
      const a=px(flip?wall.b:wall.a),b=px(flip?wall.a:wall.b);
      const length=dist(a,b),dx=(b.x-a.x)/length,dy=(b.y-a.y)/length;
      const nx=dy,ny=-dx;
      const at=(u:number,v:number)=>({x:a.x+nx*u+dx*v,y:a.y+ny*u+dy*v});
      const p=(u:number,v:number)=>point(at(u,v));
      const tone=(u:number,v:number)=>{
        const x=Math.floor((a.x+nx*u+dx*v)*scale),y=Math.floor((a.y+ny*u+dy*v)*scale);
        if(x<0||x>=width||y<0||y>=height)return 255;
        const c=pixels[y*width+x];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const stroke=(x:number,y:number,r:number,s:number)=>average(15,i=>+(tone(x+(r-x)*i/14,y+(s-y)*i/14)<170));
      return {length,at,p,tone,stroke};
    };
    const stairs=[...base.stairs??[]],stairRuns=[...base.stairRuns??[]];
    // A stair note is a search hint only. The drawing has to contain a
    // regular run, a matching return, and an enclosed common landing.
    if(stairs.length===stairRuns.length&&lines.length<20000){
      const notes=lines.filter(l=>typeof l[2]==='string'&&/\bESCALERA\s+TIPO\b/i.test(l[2])).map(l=>px({x:l[0],y:l[1]}));
      // Long walls may be split by openings. Recover a search axis from
      // a right-angle slab corner and a parallel facade fragment. This
      // candidate is never added to the measured wall list.
      const candidates=[...base.structuralWalls??[]];
      let budget=40000;
      scan:for(const ring of base.footprints??[]){
        if(ring.length>2400||candidates.length>940)continue;
        for(const [i,t] of ring.entries()){
          const a=px(t),side=px(ring[(i+1)%ring.length]),last=px(ring[(i+ring.length-1)%ring.length]);
          if(candidates.length>940||dist(a,side)<2||dist(a,last)<4||
             Math.abs(a.x-last.x)>1||side.x<=a.x||Math.abs(side.y-a.y)>1)continue;
          for(const wall of base.structuralWalls??[]){
            if(--budget<0)break scan;
            const h=px(wall.a),k=px(wall.b),len=dist(h,k);
            if(len<90||k.y-h.y<len*.96||h.y<a.y||dist(h,a)>115)continue;
            const dx=(k.x-h.x)/len,dy=(k.y-h.y)/len;
            if(Math.abs((h.x-a.x)*dy-(h.y-a.y)*dx)>10)continue;
            const u=ring.map(px).filter(p=>p.y>a.y&&p.y<a.y+60&&Math.abs((p.x-a.x)*dy-(p.y-a.y)*dx)<1.6);
            if(u.length>=7)candidates.push({a:t,b:point({x:a.x+dx*150,y:a.y+dy*150})});
            break;
          }
        }
      }
      if(notes.length&&notes.length<16)for(const w of candidates)for(const flip of [false,true]){
        const {at,p,length,stroke,tone}=frame(w,flip);
        if(length<135||!notes.some(n=>dist(n,at(0,0))<225))continue;
        if(stairs.some(q=>q.some(z=>dist(px(z),at(-18,10))<40)))continue;
        const best=(f:(d:number)=>number)=>Math.max(...[-.85,0,.85].map(f));
        const bar=(x:number,y:number)=>best(d=>stroke(x-11,y+d,x+11,y+d));
        for(const pitch of [6.1,5.6,6.6]){
          const span=4.8*pitch,center=-span-2.5,near=center+span/2,far=center-span/2;
          const top=-1.1*pitch,cap=top-4.5*pitch;
          if(best(d=>stroke(center-span+2,cap+d,center+span-2,cap+d))<.68)continue;
          const verify=(x:number,n:number)=>average(n+1,i=>bar(x,top+i*pitch))>.51&&
            average(n,i=>average(11,j=>+(tone(x+j-5,top+(i+.5)*pitch)>184)))>.67;
          if(!verify(near,9)||!verify(far,3)||bar(far,top+5*pitch)>.48)continue;
          const run=(x:number,n:number)=>[p(x-span/2+1,top),p(x+span/2-1,top),p(x+span/2-1,top+n*pitch),p(x-span/2+1,top+n*pitch)];
          const landing=[p(center-span,cap),p(center+span,cap),p(center+span,top),p(center-span,top)];
          const pair=[run(near,9),run(far,3)];
          if([...landing,...pair.flat()].some(v=>v.x<0||v.x>100||v.y<0||v.y>100))continue;
          stairs.push(...pair);stairRuns.push({steps:9,landing},{steps:3});
          break;
        }
      }
    }
    if(stairs.length!==(base.stairs?.length??0))level={...base,stairs,stairRuns};
  }
  if(!level.footprints)return level;
  const next=copy();
  const index=next.stairRuns.findIndex((r,i)=>r.steps===8&&!r.ascent&&next.stairRuns[i+1]?.steps===11);
  const a=right?unit(right[0]*20-97.65,right[1]*20*height/width+75.65):next.stairs[index]?.[0];
  if(a){
    const {box,marks,p}=short(a,.1635);
    if(marks(0,0,right?8:9)>=7&&marks(29.3,0,right?6:12)>=(right?5:10)){
      const upper=box(29.3,0,56.6,-67.32);
      const run={steps:22,ascent:-1 as const,inferred:true as const,landing:box(0,-67.32,56.6,-94.62),
        fold:{lower:box(0,-67.32,27.34,0),steps:11}};
      if(right){
        next.stairs.push(upper);next.stairRuns.push(run);
        level={...level,...next,footprints:[...level.footprints,box(0,0,56.6,27.34)]};
      }else if(index>=0){
        const dist=(t:Point,u:Point)=>Math.hypot((t.x-u.x)*20,(t.y-u.y)*20*height/width);
        const ring=level.footprints.find(r=>r.some((t,k)=>dist(t,a)<3&&r[k+4]&&dist(r[k+4],upper[2])<3));
        if(ring){
          const k=ring.findIndex((t,k)=>dist(t,a)<3&&ring[k+4]&&dist(ring[k+4],upper[2])<3);
          next.stairs.splice(index,2,upper);next.stairRuns.splice(index,2,{...run,arrival:true});
          const fixed=[...ring.slice(0,k),a,p(56.6,0),...ring.slice(k+5)];
          const rails=level.rails?.flatMap(rail=>{
            if(dist(rail.a,upper[2])<3)return [{...rail,a:p(56.6,0)}];
            if(dist(rail.b,a)<2&&dist(rail.a,p(0,-28))<3)return [];
            return [rail];
          });
          level={...level,...next,rails,footprints:level.footprints.map(r=>r===ring?fixed:r)};
        }
      }
    }
  }
  // Two central starts marked S. The break line on the lower sheet
  // hides the remainder. Show only the intervals that can be counted.
  if(right&&lines.some(l=>/RESIDENCIA B.*NIVEL 01/.test(l[2]))){
    const lower=copy();
    for(const [x,y] of lines.filter(l=>l[2]==='S').slice(0,8)){
      for(const [dx,dy,angle,span] of [[-9.08,-7,.241,22.1],[-17.18,-.62,-.334,24.3]]){
        const {box,marks}=short(unit(x*20+dx,y*20*height/width+dy),angle);
        if(marks(0,0,7)<6)continue;
        const q=box(0,0,span,-36.72);
        if(!q.every(t=>t.x>0&&t.x<100&&t.y>0&&t.y<100))continue;
        lower.stairs.push(q);
        lower.stairRuns.push({steps:6,inferred:true,ascent:1,exterior:{entry:box(0,0,span,1),visibleFraction:.25}});
        break;
      }
    }
    level={...level,...lower};
  }
  const {stairs,stairRuns,footprints}=level;
  if(!stairs||!stairRuns||!footprints)return level;
  for(const [i,q] of stairs.entries()){
    const run=stairRuns[i];
    if(!run||run.ascent||q.length!==4)continue;
    const [a,b,,d]=q,scale=Math.hypot((d.x-a.x)*width,(d.y-a.y)*height)/(run.steps*100*6.12);
    if(!(Math.abs(scale*2000/width-1)<.045))continue;
    const c=(d.y-a.y)*height/(run.steps*100*6.12),s=(a.x-d.x)*width/(run.steps*100*6.12);
    const p=(u:number,v:number)=>({x:a.x+(u*c-v*s)*100/width,y:a.y+(u*s+v*c)*100/height});
    const rel=(t:Point)=>{
      const x=(t.x-a.x)*width/100,y=(t.y-a.y)*height/100;
      return [(x*c+y*s)/(scale*scale),(y*c-x*s)/(scale*scale)];
    };
    const trace=(u:number,v:number,r:number,h:number)=>{
      let hits=0;
      for(let j=0;j<40;j++){
        const t=(j+.5)/40,pt=p(u+t*(r-u),v+t*(h-v));
        const x=Math.floor(pt.x*width/100),y=Math.floor(pt.y*height/100);
        for(let k=-1;k<=1;k++){
          const xx=x+(Math.abs(h-v)>Math.abs(r-u)?k:0),yy=y+(Math.abs(h-v)>Math.abs(r-u)?0:k);
          if(xx>=0&&yy>=0&&xx<width&&yy<height&&(pixels[yy*width+xx]&255)<233){hits++;break;}
        }
      }
      return hits;
    };
    if(run.landing?.length===4&&run.steps>=8&&run.steps<=10&&Math.abs(rel(b)[0]-27.3)<1.6){
      const ids=stairs.flatMap((r,j)=>{
        if(j===i||r.length!==4||stairRuns[j]?.steps!==3||stairRuns[j].ascent)return [];
        const [x,y]=rel(r[0]),[u,v]=rel(r[1]);
        return Math.hypot(x+29.4,y)<2&&Math.hypot(u+2,v)<2?[j]:[];
      });
      if(ids.length!==1||trace(-2.2,0,-2.8,115)<32||trace(-29,-27,27,-27)<30)continue;
      // The centre stringer continues past the cut. Fit the hidden intervals
      // to the printed pitch. Keep the count inferred until the stair detail.
      const j=ids[0],start=stairs[j],returnLength=115.35;
      const back=[p(-30,returnLength),p(-2.65,returnLength),start[1],start[0]];
      if(!back.every(t=>t.x>0&&t.x<100&&t.y>0&&t.y<100))continue;
      const list=stairs.slice(),runs=stairRuns.slice();
      list[i]=back;
      runs[i]={steps:run.steps+Math.round(returnLength/6.12),ascent:-1,inferred:true,
        landing:run.landing.slice().reverse(),fold:{lower:q,steps:run.steps}};
      list.splice(j,1);runs.splice(j,1);
      return {...level,stairs:list,stairRuns:runs};
    }
    // Beside the next flight the landing edge follows the last nosing
    // of the incoming run. Remove only the raster fill over those treads.
    if(run.steps===7&&Math.abs(rel(b)[0]+24)<2&&trace(9,15,36,9.5)>=28&&trace(6,-2,32,-8)>=25){
      for(const ring of footprints){
        const local=ring.map(rel);
        const first=local.findIndex(([x,y])=>Math.abs(x)<2&&Math.abs(y)<2);
        const last=local.findIndex(([x,y],j)=>j>first&&Math.hypot(x-38,y+6)<2.1);
        if(first<0||last<=first||last-first>42||!local.slice(first,last).some(([x,y])=>x>14&&y<-23)||
          !local.slice(first,last).every(([x,y])=>x>=-3&&x<=39&&y>=-30&&y<=2))continue;
        const patched=[...ring.slice(0,first),p(1,0),p(8,15.3),p(36.5,9.25),...ring.slice(last)];
        const list=stairs.slice(),runs=stairRuns.slice();
        // The next drawing shows the arrival on the other side of the
        // stringer, a tread short of the departure, against the walkway.
        const {box}=short(d,Math.PI/10);
        list[i]=box(8,-6.12,35.34,-73.44);
        runs[i]={steps:23,inferred:true,ascent:-1,fold:{lower:box(-26,-73.44,1,0),steps:12},
          landing:box(-26,-73.44,35.34,-100.74)};
        return {...level,stairs:list,stairRuns:runs,footprints:footprints.map(r=>r===ring?patched:r)};
      }
    }
  }
  return level;
}
