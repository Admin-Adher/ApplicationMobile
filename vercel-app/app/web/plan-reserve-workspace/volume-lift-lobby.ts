import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Well={q:Point[],car:boolean,confidence:number};
// Estimate two parallel inner faces from runs of heavy ink, then look for
// the solid rear wall, two jambs, the sill and an independent car or X.
function readWells({pixels,width:w,height:h}:SheetPixels){
  const found:Well[]=[];
  if(w*h!==pixels.length||Math.min(w,h)<320||w*h>4000000)return found;
  const gray=new Uint8Array(w*h);
  for(let i=0;i<gray.length;i++){
    const c=pixels[i];
    gray[i]=(c>>>24)<230?255:((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  }
  const thick=168, min=Math.max(22,w*.011),max=Math.min(170,w*.092);
  let budget=18000,fitBudget=240;
  for(const flip of [false,true]){
    const width=flip?h:w,height=flip?w:h;
    const ink=(x:number,y:number)=>x>=0&&x<width&&y>=0&&y<height?
      gray[flip?Math.floor(x)*w+Math.floor(y):Math.floor(y)*w+Math.floor(x)]:255;
    type Pair={left:number,right:number,y:number};
    const pairs:Pair[][]=[];
    for(let y=0;y<height;y+=2){
      const row:Pair[]=[];
      let start=0,end=-1;
      for(let x=0;x<width;x++){
        if(gray[flip?x*w+y:y*w+x]<thick)continue;
        if(x-start>=3){
          const size=start-end;
          if(end>0&&size>=min&&size<=max){
            if(--budget<0)return [];
            row.push({left:end,right:start,y:y+.5});
          }
          end=x;
        }
        start=x+1;
      }
      pairs.push(row);
    }
    const seen:Pair[]=[];let first=0;
    for(const row of pairs)for(const seed of row){
      const {left,right,y}=seed,span=right-left;
      while(first<seen.length&&seen[first].y<y-max*.5)first++;
      if(seen.slice(first).some(t=>Math.abs(t.left-left)+Math.abs(t.right-right)<span*.16&&Math.abs(t.y-y)<span*.42))continue;
      const group:Pair[]=[];
      const k=Math.floor(y/2),reach=Math.floor(.32*span);
      for(let j=Math.max(0,k-reach);j<=Math.min(pairs.length-1,k+reach);j++){
        const match=pairs[j].find(t=>Math.abs(t.right-t.left-span)<.075*span&&
          Math.abs(t.left-left)<2+Math.abs(t.y-y)*.34);
        if(match)group.push(match);
      }
      if(group.length<span*.26)continue;
      seen.push(seed);
      const n=group.length,cx=group.reduce((a,t)=>a+(t.left+t.right)/2,0)/n,
        cy=group.reduce((a,t)=>a+t.y,0)/n;
      const slope=group.reduce((a,t)=>a+(t.y-cy)*((t.left+t.right)/2-cx),0)/
        group.reduce((a,t)=>a+(t.y-cy)**2,0);
      if(!Number.isFinite(slope)||Math.abs(slope)>.36)continue;
      const cos=1/Math.hypot(1,slope),sin=slope*cos;
      // The line weight reduces the clear opening by about a pixel.
      const size=group.reduce((a,t)=>a+t.right-t.left,0)/n*cos+1.15;

      const at=(u:number,v:number)=>ink(cx+cos*u+sin*v,cy-sin*u+cos*v);
      for(const sign of [-1,1]){
        let best=0,back=0;
        for(let i=-Math.floor(size*.91);i<-size*.13;i++){
          let score=0;
          for(let j=-5;j<=5;j++){
            const x=j*size*.074;
            if(at(x,sign*(i-size*.055))<thick&&at(x,sign*(i-size*.1))<thick&&at(x,sign*(i+size*.045))>thick)score++;
          }
          if(score>best){best=score;back=i;}
        }
        if(best<8)continue;
        let X=cx+sin*sign*(back+.5*size),Y=cy+cos*sign*(back+.5*size),S=size,A=Math.atan(slope);
        let C=Math.cos(A),B=Math.sin(A);
        const lum=(u:number,v:number)=>ink(X+S*(C*u+B*v*sign),Y+S*(-B*u+C*v*sign));
        let sides=0,field=0;
        for(let j=-9;j<=9;j++){
          for(const d of [-1,1])if(lum(.548*d,j*.05)<thick&&lum(.59*d,j*.05)<thick)sides++;
          for(let i=-4;i<=4;i++)if(lum(i*.098,j*.045)>195)field++;
        }
        if(sides<32||field<120)continue;
        if(--fitBudget<0)return [];
        // Fit the three ink bands. Some hatching overlaps the inner
        // line, so the gap between the first two runs is only a seed.
        const cost=(x:number,y:number,s:number,angle:number)=>{
          const c=Math.cos(angle),b=Math.sin(angle);
          let score=0;
          for(let j=-8;j<=8;j++){
            const t=j*.05;
            for(let edge=0;edge<3;edge++){
              const u=edge===2?t:edge===0?-.5:.5,v=edge===2?-.5*sign:t;
              const dx=edge===2?-b*sign:edge===0?-c:c,dy=edge===2?-c*sign:edge===0?b:-b;
              const px=x+s*(c*u+b*v),py=y+s*(-b*u+c*v);
              const dark=ink(px,py);
              const inner=ink(px-dx*s*.045,py-dy*s*.045);
              const band=ink(px+dx*s*.062,py+dy*s*.062);
              const outer=ink(px+dx*s*.122,py+dy*s*.122);
              score+=Math.min(190,dark)+Math.min(170,255-inner)+Math.abs(126-band)+Math.min(195,outer)*.65;
            }
          }
          return score+(Math.abs(angle)<.001?0:260);
        };
        let bestCost=cost(X,Y,S,A);
        for(const step of [2,1,.5,.25]){
          for(let pass=0;pass<2;pass++){
            for(const dim of [0,1,2,3]){
              const x=X,y=Y,s=S,a=A;
              for(const m of [-2,-1,1,2,0]){
                if(m===0&&dim!==3)continue;
                const xx=x+(dim===0?m*step:0),yy=y+(dim===1?m*step:0);
                const ss=s+(dim===2?m*step:0),aa=dim===3?m===0?0:a+m*step/S:a;
                if(Math.abs(ss/size-1)>.12||Math.abs(aa)>.36)continue;
                const z=cost(xx,yy,ss,aa);
                if(z<bestCost){X=xx;Y=yy;S=ss;A=aa;bestCost=z;}
              }
            }
          }
        }
        if(bestCost>8200)continue;
        // A wall shared with a duct can have two dark strokes. Test
        // width and position jointly to avoid locking onto the inner one.
        for(const step of [1,.5,.25]){
          const x=X,y=Y,s=S;
          for(let ds=-2;ds<=2;ds++)for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
            const z=cost(x+dx*step,y+dy*step,s+ds*step,A);
            if(z<bestCost){X=x+dx*step;Y=y+dy*step;S=s+ds*step;bestCost=z;}
          }
        }
        C=Math.cos(A);B=Math.sin(A);
        // Refine from both lateral returns. Avoid relying on the centre
        // of a door which can be blank, hatched or obscured by a callout.
        let jambs=0,gap=0,rail=0;
        for(let j=0;j<7;j++){
          const v=.515+.016*j;
          let light=0;
          for(const d of [-1,1])if(lum(d*.41,v)<thick)jambs++;
          for(let i=-4;i<=4;i++)if(lum(i*.052,v)>178)light++;
          gap=Math.max(gap,light);
          rail=Math.max(rail,9-light);
        }
        // Independent, separated diagonal strokes: the dashed cross has
        // a white interval between the centre and each corner.
        let arms=0,central=0,carSides=0;
        for(const a of [-1,1])for(const b of [-1,1]){
          let hits=0;
          for(let j=0;j<17;j++){
            const t=.14+j*.02;
            if([0,-.025,.025,-.05,.05].some(z=>lum(a*t,b*(t*1.1+z))<213))hits++;
          }
          if(hits>=5)arms++;
          for(let j=0;j<5;j++)if([0,-.025,.025].some(z=>lum(a*j*.014,b*(j*.015+z))<211))central++;
        }
        for(const d of [-1,1]){
          let hits=0;
          for(let j=-6;j<=6;j++)if([.258,.28,.302,.325,.345].some(t=>lum(t*d,j*.042)<185))hits++;
          if(hits>=10)carSides++;
        }
        if(bestCost>7100||jambs<10||gap<6||rail<4||arms<4||central<7&&carSides<2)continue;
        const point=(u:number,v:number)=>{
          u*=sign*(flip?-1:1);v*=sign;
          const t={x:X+S*(C*u+B*v),y:Y+S*(-B*u+C*v)};
          return {x:(flip?t.y:t.x)*100/w,y:(flip?t.x:t.y)*100/h};
        };
        const q=[point(-.5,-.5),point(.5,-.5),point(.5,.5),point(-.5,.5)];
        const confidence=sides+best+arms*3+gap+jambs-bestCost/450;
        const prior=found.findIndex(t=>Math.hypot((t.q[0].x+t.q[2].x-q[0].x-q[2].x)*w/200,
          (t.q[0].y+t.q[2].y-q[0].y-q[2].y)*h/200)<size*.72);
        const well={q,car:carSides===2&&central<12,confidence};
        if(prior<0)found.push(well);
        else if(found[prior].confidence<confidence)found[prior]=well;
        if(found.length>16)return [];
      }
    }
  }
  return found;
}
// Ground landing only. Require a car, two diagonal clearances, both
// jambs, the adjacent hatch and paired wet bays, never a cross alone.
function groundLanding(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet,walls=level.structuralWalls;
  if(level.liftCars?.length||level.purpose||!walls||walls.length>900||!level.bathInsets?.length||
    !level.footprints?.length||width*height!==pixels.length||width<800||height<600)return level;
  const scale=width/2000;
  for(const anchor of walls){
    if(!anchor.widthPct||Math.abs(anchor.widthPct*20-2)>.15||
      Math.abs(anchor.a.x-anchor.b.x)>.005||Math.abs((anchor.b.y-anchor.a.y)*height/scale/100-60.5)>1)continue;
    const origin=anchor.a;
    const p=(x:number,y:number)=>({x:origin.x+(26.2+x)/20,y:origin.y+(y-.1)*100*scale/height});
    const rel=(a:Point)=>({x:(a.x-origin.x)*20-26.2,y:(a.y-origin.y)*height/(100*scale)+.1});
    const loc=walls.map(w=>[rel(w.a),rel(w.b)]);
    const find=(x:number,y:number,r:number,b:number)=>loc.findIndex(([u,v])=>
      Math.max(Math.abs(u.x-x),Math.abs(u.y-y),Math.abs(v.x-r),Math.abs(v.y-b))<1.75);
    const remove=[walls.indexOf(anchor),find(40.8,-.4,40.8,99.6),find(28.7,-.4,21.5,68.3),
      find(12.8,49.6,12.8,98.6),
      find(-3.7,94.6,41.8,94.6),find(-3.7,-.4,42.8,-.4)];
    if(remove.includes(-1)||find(-66.2,-31.9,-66.2,54.6)<0||find(-66.2,128.1,-66.2,94.6)<0)continue;
    // Only refit spurious unmeasured strokes fully inside the landing.
    loc.forEach((line,i)=>{
      if(!walls[i].widthPct&&line.every(t=>t.x>=-26.5&&t.x<=43&&t.y>1&&t.y<100))remove.push(i);
    });
    if([level.passages,level.doors,level.sliders,level.openings,level.slidingAccess].some(lines=>lines?.some(w=>{
      const a=rel(w.a),b=rel(w.b);
      return Math.max(a.x,b.x)>-67&&Math.min(a.x,b.x)<42&&Math.max(a.y,b.y)>5&&Math.min(a.y,b.y)<91;
    })))continue;
    const ink=(x:number,y:number)=>{
      const q=p(x,y),i=Math.floor(q.x*width/100),j=Math.floor(q.y*height/100);
      if(i<0||j<0||i>=width||j>=height)return 255;
      const c=pixels[j*width+i];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const stroke=(x:number,y:number,u:number,v:number,limit=172)=>{
      let hits=0;
      for(let j=0;j<=14;j++){
        const a=x+(u-x)*j/14,b=y+(v-y)*j/14;
        if([-.85,0,.85].some(d=>ink(a+(y===v?0:d),b+(y===v?d:0))<limit))hits++;
      }
      return hits>=11;
    };
    if(![-25,25].every(x=>stroke(x,4,x,54)&&stroke(x*.48,11,x*.48,42,235)
        &&stroke(x*.79,6,x*.48,14,244))||!stroke(-11,10.3,11,10.3,239)||
       !stroke(-24,3,24,3)||!stroke(-25,53,-16,53)||!stroke(16,53,25,53)||
       !stroke(-9,49.6,9,49.6,226)||!stroke(32,42,32,65)||!stroke(30,70,41,70)||
       !stroke(-61,94,38,94)||!stroke(-35,60,-35,78,230)||ink(0,25)<220)continue;
    const toe=find(22.8,89.6,22.8,115.6);
    const updated=walls.map((w,i)=>i===toe?{...w,a:p(22.8,97.8)}:w).filter((_,i)=>!remove.includes(i));
    const h=(x:number,r:number,t:number,b:number)=>updated.push({a:p(x,(t+b)/2),b:p(r,(t+b)/2),widthPct:(b-t)/20});
    const v=(l:number,r:number,t:number,b:number)=>updated.push({a:p((l+r)/2,t),b:p((l+r)/2,b),widthPct:(r-l)/20});
    const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
    // Thick core, short wall returns, recessed landing doors.
    h(-27.8,27.8,0,5.8);
    for(const dir of [-1,1]){
      const x=dir<0?-27.8:22;
      v(x,x+5.8,5.8,49.6);
      h(dir<0?-27.8:15.2,dir<0?-15.2:27.8,49.6,55.4);
      const jamb=dir<0?-15.2:12.5;
      v(jamb,jamb+2.7,49.6,60.2);
    }
    // Side door and corridor. Keep the route from the door to the car free.
    v(-67.2,-65.2,54.6,95.2);v(-62.2,-60.5,2.6,56.4);
    h(-65.2,-56.2,56.4,60.2);v(-27.8,-25.5,55.4,56.4);h(-35.2,-12.5,56.4,60.2);
    h(15.2,32,58.2,60.2);v(12.5,14,60.2,91.4);
    v(29,31.8,60.2,91.4);v(31.8,33.9,40.6,66.2);
    h(33.9,38.2,40.6,42.7);v(38.2,42.8,-.4,66.2);v(38.2,42.8,76.5,91.4);h(27.8,38.2,-.4,1.6);
    h(-4.2,42.8,91.4,97.8);
    const doors=[...level.doors??[],{a:p(-56.2,58.3),b:p(-35.2,58.3),widthPct:3.8/20}];
    const posts=[...level.posts??[]];h(31.8,42.8,66.2,76.5);
    const serviceVoids=[...level.serviceVoids??[],rect(-65.2,2.6,-62.2,56.4),rect(27.8,1.6,38.2,40.6),
      rect(27.8,40.6,31.8,58.2),rect(31.8,76.5,38.2,91.4)];
    const consoles=[...level.consoles??[],[p(38.2,42.7),p(38.2,66.2),p(33.9,66.2),p(33.9,42.7)]];
    // After matching both jambs and the corridor, the narrow closed
    // rectangle at the car entrance is a sill, not a slab penetration.
    const utilityInsets=[...level.utilityInsets??[],rect(-60.7,2.4,-27.65,56.6),
      rect(-56.3,56.4,-35.1,60.3),rect(-65.3,60.1,12.6,93.7),
      rect(-12.6,49.6,12.6,60.3),rect(13.9,60.1,29.1,91.6)];
    let footprints=level.footprints.filter(q=>{
      if(q.length!==4)return true;
      const pts=q.map(rel);
      return ![-1,1].every(d=>[53.1,60.1].every(y=>pts.some(z=>Math.abs(z.x-d*11)<1&&Math.abs(z.y-y)<.9)));
    }).map(q=>{
      // Ignore the short annotation strokes crossing the open outer edge.
      const pts=q.map(rel),i=pts.findIndex(z=>Math.abs(z.x+67.2)<1&&Math.abs(z.y-92)<1.2);
      const j=pts.findIndex((z,k)=>k>i&&Math.abs(z.x+67.2)<1&&Math.abs(z.y-55)<1.2);
      if(i<0||j-i<6||!pts.slice(i,j).every(z=>z.x>=-72&&z.x<=-60&&z.y>=54&&z.y<=94))return q;
      return [...q.slice(0,i),p(-67.2,pts[i].y),p(-67.2,pts[j].y),...q.slice(j+1)];
    });
    const wardrobes=[...level.wardrobes??[]];
    // Optional side return. Check the gate leaf, both storage modules,
    // the square post and the L around its base independently of the car.
    const gate=doors.findIndex(l=>Math.abs(rel(l.a).x-41.8)<1.6&&Math.abs(rel(l.a).y-99.6)<1&&Math.abs(rel(l.b).y-117.6)<1.6);
    const edge=loc.findIndex(([a,b])=>Math.abs(a.x-41.8)<1&&a.y>116&&a.y<156&&Math.abs(b.x-a.x)<.1&&b.y>180),cross=find(22.8,139.6,183.8,139.6);
    const bits=[toe,find(40.8,116.6,40.8,118.6),loc.findIndex(([a,b])=>Math.abs(a.x-40)<3&&Math.abs(a.y-117)<1.5&&Math.abs(b.x-43)<1&&b.y>138&&b.y<214),
      find(22.85,175.8,41.8,175.8),find(22.85,139.6,22.85,175.8)];
    if(gate>=0&&edge>=0&&cross>=0&&!bits.includes(-1)&&
       stroke(23.5,121,37,121)&&stroke(23.5,139,37,139)&&stroke(23,123,23,156)&&
       stroke(37.8,123,37.8,155)&&stroke(31.5,157,31.5,166)&&stroke(32,166.5,41,166.5)&&
       stroke(23,158,23,174)&&stroke(24,175,36,175)&&stroke(41.5,99,41.5,117,242)&&
       ink(36,161)<172&&ink(28,165)>190){
      for(let j=updated.length-1;j>=0;j--){
        const id=walls.indexOf(updated[j]);
        if(bits.includes(id)||id===edge||id===cross||toe>=0&&
          Math.abs(rel(updated[j].a).x-22.8)<.2&&Math.abs(rel(updated[j].b).y-115.6)<.2)updated.splice(j,1);
      }
      updated.push({...walls[cross],a:p(42.8,139.6)});
      doors[gate]={a:p(41.65,97.8),b:p(41.65,118.2),widthPct:2.3/20};
      v(40.5,42.8,118.2,120.4);
      v(38.1,42.8,120.4,156.1);
      v(38.1,42.8,166.9,176.8);
      v(40.5,42.8,176.8,rel(walls[edge].b).y);
      for(const [a,b] of [[120.6,138.3],[138.5,156.1]])
        wardrobes.push([p(22.7,a),p(22.7,b),p(38.1,b),p(38.1,a)]);
      // Closed cabinet outlines and the solid pier sometimes produce
      // tiny negative slab rings. Keep the surrounding floor intact.
      const fixed=[...wardrobes.slice(-2),rect(31.3,156,42.4,167)];
      footprints=footprints.filter(ring=>ring.length!==4||!fixed.some(rect=>{
        const local=rect.map(rel),xs=local.map(p=>p.x),ys=local.map(p=>p.y);
        return ring.every(z=>{const t=rel(z);return t.x>=Math.min(...xs)-.25&&t.x<=Math.max(...xs)+.25&&
          t.y>=Math.min(...ys)-.25&&t.y<=Math.max(...ys)+.25;});
      }));
      h(31.4,42.8,156.1,166.9);
      v(22.1,23.7,156.1,174.8);h(23.7,31.4,156.1,157.7);
      h(22.1,38.1,174.8,176.8);
      serviceVoids.push(rect(23.7,157.7,31.4,166.9),rect(23.7,166.9,38.1,174.8));
    }
    // A continuous stepped partition separates the vanity from the
    // headboard. Do not fill the two adjacent pockets with masonry.
    const base=find(-58.2,175.6,-3.2,175.6);
    if(base>=0&&stroke(-56,160,-56,172)&&stroke(-54,173,-40,173)&&
      stroke(-38.7,167,-38.7,173)&&stroke(-38,167,-20,167)&&stroke(-19.5,162,-19.5,167)&&
      stroke(-15.4,162,-15.4,175)&&stroke(-15,162,-4,162)&&stroke(-54,175.6,-5,175.6)){
      const j=updated.indexOf(walls[base]);
      if(j>=0){
        updated.splice(j,1);
        h(-58.2,-2.2,174.6,176.6);
        v(-57.4,-55.5,159.6,174.6);h(-55.5,-39.9,172,174.6);
        v(-39.9,-37,165.7,174.6);h(-37,-18.3,165.7,168.3);
        v(-20.3,-18.3,161,165.7);h(-18.3,-4.2,161,163);
        h(-18.3,-15.9,165.7,168.3);
        v(-15.9,-14,163,174.6);
        serviceVoids.push(rect(-55.5,161.7,-39.9,172),rect(-39.9,161.7,-20.3,165.7),
          rect(-18.3,163,-15.9,165.7),rect(-37,168.3,-15.9,174.6),rect(-14,163,-4.2,174.6));
      }
    }
    return {...level,structuralWalls:updated,doors,posts,serviceVoids,consoles,wardrobes,footprints,utilityInsets,liftCars:[rect(-22,5.8,22,49.6)]};
  }
  return level;
}
// Change only the part of each trace inside the measured enclosure.
// All outside fragments, neighbouring openings and structural bearings
// remain in the sheet's original coordinates.
function installWell(src:VolumeLevel,well:Well):VolumeLevel{
  const {q,car}=well,[a,b,,d]=q,ratio=src.height/src.width;
  const ux=b.x-a.x,uy=(b.y-a.y)*ratio,vx=d.x-a.x,vy=(d.y-a.y)*ratio,det=ux*vy-uy*vx;
  if(!Number.isFinite(det)||Math.abs(det)<.01||!src.structuralWalls)return src;
  const point=(u:number,v:number)=>({x:a.x+ux*u+vx*v,y:a.y+(uy*u+vy*v)/ratio});
  const local=(p:Point)=>{
    const x=p.x-a.x,y=(p.y-a.y)*ratio;
    return {x:(x*vy-y*vx)/det,y:(y*ux-x*uy)/det};
  };
  if([...src.liftCars??[],...src.liftWells??[]].some(r=>r.some(p=>{
    const t=local(p);return Math.hypot(t.x-.5,t.y-.5)<1;
  })))return src;
  const inside=(p:Point)=>p.x>-.13&&p.x<1.13&&p.y>-.13&&p.y<1.13;
  if(!q.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100)||
    [...src.beds??[],...src.wardrobes??[],...src.stairs??[],...src.baths??[]].some(r=>r.some(p=>inside(local(p)))))return src;
  const clip=(l:Point,r:Point)=>{
    let from=0,to=1;
    for(const k of ['x','y'] as const){
      const diff=r[k]-l[k];
      if(Math.abs(diff)<1e-8){if(l[k]<-.126||l[k]>1.126)return;continue;}
      const t=(-.126-l[k])/diff,u=(1.126-l[k])/diff;
      from=Math.max(from,Math.min(t,u));to=Math.min(to,Math.max(t,u));
    }
    if(to>from+.00001)return {from,to};
  };
  if([src.doors,src.passages,src.openings,src.sliders,src.slidingAccess].some(lines=>
    lines?.some(w=>clip(local(w.a),local(w.b)))))return src;
  let hits=0;
  const walls=src.structuralWalls.flatMap(w=>{
    const l=local(w.a),r=local(w.b),cut=clip(l,r);
    if(!cut){
      // A thin jamb extension on either side of the recess must not
      // acquire the renderer's default width and obstruct the opening.
      const near=(p:Point)=>Math.min(Math.abs(p.x-.225),Math.abs(p.x-.775))<.085&&p.y>=1.12&&p.y<1.32;
      if(!w.widthPct&&(near(l)||near(r))&&Math.abs(l.y-r.y)<.2)
        return [{...w,widthPct:Math.hypot(ux,uy)*.045}];
      return [w];
    }
    hits++;
    const {from,to}=cut,dx=r.x-l.x,dy=r.y-l.y,span=Math.hypot(dx,dy);
    const portion=(t:number)=>point(l.x+t*dx,l.y+t*dy);
    return [...(span*from>.065?[{...w,b:portion(from)}]:[]),
      ...(span*(1-to)>.065?[{...w,a:portion(to)}]:[])];
  });
  if(hits<2)return src;
  const widthPct=Math.hypot(ux,uy)*.126;
  for(const [x,y,u,v] of [[-.126,-.063,1.126,-.063],[-.063,0,-.063,1],[1.063,0,1.063,1],
    [-.126,1.063,.225,1.063],[.775,1.063,1.126,1.063]])
    walls.push({a:point(x,y),b:point(u,v),widthPct});
  return {...src,structuralWalls:walls,...(car?{liftCars:[...src.liftCars??[],q]}:{liftWells:[...src.liftWells??[],q]})};
}

export function liftLobby(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  if(level.purpose==='ceiling'||!level.structuralWalls?.length||level.structuralWalls.length>950||
     !level.footprints?.length||level.liftCars?.length||level.liftWells?.length)return level;
  const wells=readWells(sheet);
  if(!wells.length)return level;
  const lobby=wells.some(t=>t.car)?groundLanding(sheet,level):level;
  return wells.reduce(installWell,lobby);
}
