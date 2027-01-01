import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';
import type {Point} from '../../../../lib/copilot/plan-intelligence';

// Shared, dimensionless architectural signatures. Coordinates, user votes
// and private page images are never part of these built-in models.
const wallSignatures={
  casement:{halfSpan:6.5,halfDepth:3.55,pane:2.05,stroke:.6},
  lining:{minWidth:5,maxWidth:14,minAspect:2.1}
} as const;
type Wall={a:Point;b:Point;widthPct?:number};
export function wallSignaturesFor(sheet:SheetPixels,base:VolumeLevel,lines:readonly [number,number,string][]=[]):VolumeLevel{
  const {pixels,width,height}=sheet,scale=Math.max(width,height)/2000;
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||Math.min(width,height)<100||lines.length>20000||
    !base.footprints?.length||base.purpose||!base.structuralWalls?.length||base.structuralWalls.length>900||
    scale<.7||scale>2||pixels.length!==width*height||base.openings?.some(w=>w.casement))return base;
  const px=(p:Point)=>({x:p.x*width/100/scale,y:p.y*height/100/scale});
  const point=({x,y}:Point)=>({x:x*scale*100/width,y:y*scale*100/height});
  const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const average=(n:number,sample:(i:number)=>number)=>{let value=0;for(let i=0;i<n;i++)value+=sample(i);return value/n;};
  const fixed=[...base.doors??[],...base.passages??[],...base.sliders??[],...base.slidingAccess??[],...base.openings??[]];
  const fixtures=[...(base.fittings??[]).flatMap(f=>f.ring.map(px)),...(base.baths??[]).flat().map(px)];
  const frame=(wall:Wall,flip=false,mirror=false)=>{
    const a=px(flip?wall.b:wall.a),b=px(flip?wall.a:wall.b);
    const length=dist(a,b),dx=(b.x-a.x)/length,dy=(b.y-a.y)/length;
    const nx=mirror?-dy:dy,ny=mirror?dx:-dx;
    const at=(u:number,v:number)=>({x:a.x+nx*u+dx*v,y:a.y+ny*u+dy*v});
    const p=(u:number,v:number)=>point(at(u,v));
    const local=(r:Point)=>{const t=px(r),x=t.x-a.x,y=t.y-a.y;return {x:x*nx+y*ny,y:x*dx+y*dy};};
    const tone=(u:number,v:number)=>{
      const x=Math.floor((a.x+nx*u+dx*v)*scale),y=Math.floor((a.y+ny*u+dy*v)*scale);
      if(x<0||x>=width||y<0||y>=height)return 255;
      const c=pixels[y*width+x];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const stroke=(x:number,y:number,r:number,s:number)=>average(15,i=>+(tone(x+(r-x)*i/14,y+(s-y)*i/14)<170));
    const box=(x:number,y:number,r:number,s:number)=>[p(x,y),p(x,s),p(r,s),p(r,y)];
    const line=(x:number,y:number,r:number,s:number,g=2):Wall=>({a:p(x,y),b:p(r,s),widthPct:g*scale*100/width});
    return {length,at,p,local,tone,stroke,box,line};
  };
  const walls:Wall[]=base.structuralWalls.slice(),openings=[...base.openings??[]],serviceVoids=[...base.serviceVoids??[]];
  const consoles=[...base.consoles??[]],beds=[...base.beds??[]],nightstands=[...base.nightstands??[]];
  const bedroomInsets=[...base.bedroomInsets??[]],kitchenInsets=[...base.kitchenInsets??[]];
  const headboardBackings=[...base.headboardBackings??[]],bedsideLights=[...base.bedsideLights??[]];
  const hits:{center:Point;score:number;window:Wall;wide:boolean;weak:boolean}[]=[];
  const residences=lines.some(l=>/RESIDENCIA|RESIDENTIAL/i.test(l[2]));
  const shape=wallSignatures.casement;
  for(const w of base.structuralWalls){
    const {length,at,p,tone}=frame(w);
    if(!(length>19&&length<2500))continue;
    const nearby=fixtures.filter(q=>dist(q,at(0,length/2))<length/2+57);
    if(!nearby.length&&!residences)continue;
    for(let i=-6;i<length+7;i++){
      const centre=at(0,i);
      const supported=nearby.some(q=>dist(q,centre)<55);
      if(!supported&&!residences)continue;
      for(let j=-4;j<=4;j+=.5){
        if(tone(j,i)>120||tone(j,i-3)>143||tone(j,i+3)>143)continue;
        if(Math.max(tone(j-2,i),tone(j+2,i),tone(j-2,i+2),tone(j+2,i+2),tone(j-2,i-2),tone(j+2,i-2))<36)continue;
        // A continuous dark line without transverse end stops is a seam.
        const cap=(t:number)=>Math.min(tone(j-1.6,t),tone(j-1.6,t+1))+Math.min(tone(j+1.6,t),tone(j+1.6,t+1));
        if(cap(i-7)>195||cap(i+6)>195)continue;
        {
          const read=(x:number,y:number)=>tone(j+x,i+y);
          const light=(s:number)=>average(9,k=>Math.max(read(s*shape.pane,k-4),read(s*2.35,k-4),read(s*1.6,k-4),read(s*2.7,k-4)));
          const left=light(1),right=light(-1),clear=Math.min(left,right);
          if(clear<40||Math.max(left,right)<95)continue;
          const bar=average(11,k=>read(0,k-5));
          if(bar>28)continue;
          const post=(s:number)=>average(9,k=>Math.min(read(s*shape.halfDepth,k-4),read(s*4,k-4),read(s*3.1,k-4)));
          const jamb=(s:number)=>average(11,k=>{
            const x=(k-5)*.57;
            return Math.min(...[-shape.stroke,0,shape.stroke].map(d=>read(x,s*(shape.halfSpan+d))));
          });
          const close=Math.max(jamb(-1),jamb(1));
          if(close>35)continue;
          const outer=(s:number)=>average(9,k=>Math.min(read(s*5,k-4),read(s*5.6,k-4),read(s*6,k-4)));
          const regular=Math.max(post(-1),post(1)),broad=Math.max(outer(-1),outer(1)),edge=Math.min(regular,broad);
          if(edge>131)continue;
          const score=clear-.55*edge-.67*close-.32*bar;
          const wide=broad<regular;
          const weak=!(supported&&!wide&&Math.max(left,right)>224&&bar<5&&edge<7&&close<5)&&!(supported&&score>193&&close<28&&bar<22&&(!wide||close<9))&&
            !(supported&&wide&&close<14&&bar<12&&score>130);
          if(weak&&!(close<11&&bar<12&&edge<125)&&!(close<29&&bar<15&&clear>172&&edge<24))continue;
          const center=at(j,i),half=shape.halfSpan;
          const window={a:p(j,i-half),b:p(j,i+half)};
          if([window.a,window.b].some(q=>q.x<0||q.y<0||q.x>100||q.y>100))continue;
          if(hits.length>1800)return base;
          hits.push({center,score,window,wide,weak});
        }
      }
    }
  }
  hits.sort((a,b)=>b.score-a.score);
  const selected:typeof hits=[];
  for(const hit of hits){
    if(selected.some(t=>dist(t.center,hit.center)<16))continue;
    const {local,length}=frame(hit.window);
    // When one pane is obscured by hatching or a fixture, require a
    // second matching aperture along the same facade.
    if(hit.weak&&!hits.some(other=>{
      const r=local(other.window.a),q=local(other.window.b),gap=Math.abs((r.y+q.y-length)/2);
      return Math.abs(r.x-q.x)<1.5&&Math.abs(r.x+q.x)<7&&gap>45&&gap<194&&
        (Math.max(other.score,hit.score)>180||Math.min(other.score,hit.score)>100);
    }))continue;
    const blocks=(w:Wall)=>{
      const a=local(w.a),b=local(w.b);
      return Math.min(a.x,b.x)<5&&Math.max(a.x,b.x)>-5&&Math.min(a.y,b.y)<length+1&&Math.max(a.y,b.y)>-1;
    };
    const clashes=fixed.filter(blocks);
    if(clashes.length){
      const old=openings.indexOf(clashes[0]);
      if(old<0||clashes.length!==1||hit.score<210||Math.abs(local(clashes[0].a).y-local(clashes[0].b).y)<8||
         dist(px(clashes[0].a),px(clashes[0].b))>length+2)continue;
      openings.splice(old,1);
    }
    if(openings.length+selected.length<100)selected.push(hit);
  }
  // Paired returns surrounding fitted joinery. Check the actual ink on
  // both caps and the rear leaf before assigning a service cavity.
  for(const w of base.structuralWalls)for(const flip of [false,true])for(const mirror of [false,true]){
    const {length:L,local,box,line,stroke,tone}=frame(w,flip,mirror);
    if(!(L>48&&L<102))continue;
    const adjacent=walls.find(v=>{
      const a=local(v.a),b=local(v.b);
      return a.x<-5&&a.x>-16&&Math.abs(a.x-b.x)<1.2&&Math.min(a.y,b.y)>.52*L&&
        Math.min(a.y,b.y)<.68*L&&Math.max(a.y,b.y)>1.3*L;
    });
    if(!adjacent)continue;
    const x=local(adjacent.a).x,t=Math.min(local(adjacent.a).y,local(adjacent.b).y);
    if(-x<wallSignatures.lining.minWidth||-x>wallSignatures.lining.maxWidth||(L-t)/-x<wallSignatures.lining.minAspect)continue;
    const door=(base.doors??[]).flatMap(d=>[local(d.a),local(d.b)]).find(a=>a.y<.6*x&&a.y>1.4*x&&a.x>0&&a.x<6);
    if(!door)continue;
    const cap=(y:number)=>Math.max(...[-1,0,1].map(s=>stroke(x,y+s,0,y+s)));
    if(Math.min(cap(door.y),cap(1),cap(t),cap(L-1))<.56||tone(x/2,L-8)<180)continue;
    walls.push(line(x,t,0,t),line(x,L-1,0,L-1),line(0,door.y,0,0),line(x,door.y,x,1),
      line(x,1,0,1),line(x,door.y,door.x,door.y));
    serviceVoids.push(box(x,door.y,0,1),box(x,t,0,L-1));
    consoles.push(box(-1,2,x-3,t-1));
  }
  // Where a short window separates an offset double leaf and a long
  // bed lining, close both returns without bridging the glass.
  for(const hit of selected){
    for(const w of base.structuralWalls)for(const flip of [false,true])for(const mirror of [false,true]){
      const {length:L,local,box,line,stroke}=frame(w,flip,mirror);
      if(!(L>128&&L<188))continue;
      const ends=[local(hit.window.a),local(hit.window.b)].sort((a,b)=>a.y-b.y);
      const [a,b]=ends;
      if(Math.abs(b.y)>2||b.x<2||b.x>4||Math.abs(a.x-b.x)>1)continue;
      const across=(u:number,v:number)=>walls.find(q=>{
        const r=local(q.a),s=local(q.b);
        return Math.abs(r.y-v)<3&&Math.abs(s.y-v)<3&&Math.abs(Math.min(r.x,s.x)-u)<2&&Math.max(r.x,s.x)>40;
      });
      const top=across(0,-46),mid=across(0,18),end=across(8,L-8);
      const leaf=walls.find(v=>{
        const r=local(v.a),s=local(v.b);
        return Math.abs(r.x-b.x)<1&&Math.abs(s.x-b.x)<1&&Math.min(r.y,s.y)<-38&&Math.max(r.y,s.y)>25;
      });
      if(!top||!mid||!end||!leaf)continue;
      const Y=local(top.a).y,T=local(mid.a).y,X=Math.min(local(end.a).x,local(end.b).x)+1;
      const behind=(r:Point[])=>{
        const pts=r.map(local),xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
        return Math.abs(Math.min(...xs)-X-4)<3&&Math.min(...ys)>T&&Math.max(...ys)<L-12;
      };
      const bed=beds.findIndex(behind),stands=nightstands.filter(behind);
      if(bed<0||stands.length!==2||Math.max(...[-1,0,1].map(d=>stroke(X+d,T,X+d,L-10)))<.75)continue;
      const narrow=2*b.x,terminal=L-11;
      walls.splice(walls.indexOf(leaf),1);
      walls.splice(walls.indexOf(w),1,line(0,b.y,0,L));
      walls.push(line(0,Y,0,a.y),line(narrow,Y,narrow,a.y),line(narrow,b.y,narrow,T),
        line(X,T,X,L),line(0,terminal,X,terminal),line(0,L,X,L));
      serviceVoids.push(box(0,Y,narrow,a.y),box(0,b.y,narrow,T),box(0,T,X,terminal),box(0,terminal,X,L));
      const back=X+2.5;
      const fit=(r:Point[])=>{
        const pts=r.map(local),xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
        return box(back,Math.max(...ys),back+Math.max(...xs)-Math.min(...xs),Math.min(...ys));
      };
      beds[bed]=fit(beds[bed]);
      bedroomInsets.push(box(X,local(across(8,36)?.a??mid.a).y,Math.max(local(end.a).x,local(end.b).x),local(end.a).y));
      // The leading dashed extension line on a hatched console may
      // survive tracing as an isolated wall. Require a solid rear leaf
      // plus interrupted ink across the full frontage before trimming.
      const rear=Math.max(local(end.a).x,local(end.b).x);
      const side=walls.find(v=>Math.abs(local(v.a).x-rear)<1&&Math.abs(local(v.b).x-rear)<1&&
        Math.max(local(v.a).y,local(v.b).y)>=L-10&&Math.min(local(v.a).y,local(v.b).y)<T);
      const cabinet=consoles.findIndex(q=>q.every(r=>{
        const pt=local(r);return pt.x>rear-18&&pt.x<rear-3&&pt.y>T+14&&pt.y<L-12;
      }));
      if(side&&cabinet>=0){
        const q=consoles[cabinet].map(local),face=Math.min(...q.map(r=>r.x)),y=Math.min(...q.map(r=>r.y)),bottom=Math.max(...q.map(r=>r.y));
        if(bottom-y>70&&[3,4].every(u=>stroke(rear-u,y,rear-u,bottom)>.85)){
          const front=face-4;
          const orphan=walls.find(v=>{
            const a=local(v.a),b=local(v.b);
            return Math.max(Math.abs(a.x-front),Math.abs(b.x-front))<1&&Math.min(a.y,b.y)>y+4&&Math.max(a.y,b.y)<bottom&&
              !fixed.some(d=>[v.a,v.b].some(p=>[d.a,d.b].some(t=>dist(px(p),px(t))<4)));
          });
          if(orphan&&stroke(front,y,front,bottom)<.87)walls.splice(walls.indexOf(orphan),1);
          consoles[cabinet]=box(face,bottom,rear-5,y);
          walls.push(line(rear-3,y-1,rear-3,L-8,4));
          if(stroke(front,y-2,rear,y-2)>.6){
            const existing=walls.findIndex(v=>{
              const a=local(v.a),b=local(v.b);
              return [a,b].every(q=>Math.abs(q.x-front)<1&&q.y>=0&&q.y<y)&&Math.abs(b.y-a.y)>12;
            });
            if(existing>=0)walls.splice(existing,1);
            walls.push(line(front,y-2,rear,y-2),line(front,0,front,y-2));
          }
        }
      }
      const ys=stands.flatMap(r=>r.map(p=>local(p).y));
      headboardBackings.push(box(X+1,Math.min(...ys)-1,back,Math.max(...ys)+1));
      for(const r of stands){
        const q=fit(r);nightstands[nightstands.indexOf(r)]=q;
        bedsideLights.push(q);
      }
    }
  }
  for(const hit of selected){
    const {local,length,line}=frame(hit.window);
    // Cut every parallel leaf, preserving original gauge and returns.
    for(let i=walls.length-1;i>=0;i--){
      const w=walls[i], [a,b]=[local(w.a),local(w.b)].sort((u,v)=>u.y-v.y);
      if(Math.max(Math.abs(a.x),Math.abs(b.x))>(hit.wide?5.9:4.3)||Math.abs(a.x-b.x)>.09*(b.y-a.y)||
         Math.min(length,b.y)-Math.max(0,a.y)<.1)continue;
      const x=(t:number)=>a.x+(b.x-a.x)*(t-a.y)/(b.y-a.y);
      const piece=(t:number,s:number)=>({...w,...line(x(t),t,x(s),s),widthPct:w.widthPct});
      walls.splice(i,1,...(a.y<-.6?[piece(a.y,0)]:[]),...(b.y>length+.6?[piece(length,b.y)]:[]));
    }
    openings.push({...hit.window,casement:true,...(hit.wide?{deepReveal:true}:{})});
  }
  // Dimension chains are useful only between their own witness axes.
  // Never apply them as a global calibration or as a clear room width.
  const sliders=[...base.sliders??[]],doors=[...base.doors??[]],bathInsets:Point[][]=[];
  let footprints=base.footprints;
  const fittings=[...base.fittings??[]],laundryInsets:Point[][]=[];
  const grid=lines.filter(l=>/^[\dA-Z]+-\d+$/i.test(l[2]));
  const annotations=lines.filter(l=>/^\d{1,2}[.,]\d{2}$/.test(l[2]));
  if(grid.length>=3&&grid.length<220&&annotations.length<1600)for(const w of base.structuralWalls){
    const {length:L,local,box,line,stroke,tone,p}=frame(w);
    if(L<175)continue;
    const loc=(l:readonly [number,number,string])=>local({x:l[0],y:l[1]});
    const axes=grid.map(g=>({...loc(g),key:g[2].split('-')[0]})).filter(a=>a.y<-40&&a.y>-220&&a.x>-10&&a.x<410).sort((a,b)=>a.x-b.x);
    const start=axes.find(a=>Math.abs(a.x)<9);
    if(!start)continue;
    const chain=axes.filter(a=>a.key===start.key&&Math.abs(a.y-start.y)<2);
    if(chain.length!==3||chain[0]!==start)continue;
    const [A,B,C]=chain;
    const dimension=(a:Point,b:Point)=>{
      const label=annotations.find(l=>{
        const q=loc(l);return Math.abs(q.x-(a.x+b.x)/2)<3&&q.y>A.y+9&&q.y<A.y+45;
      });
      return label?Number(label[2].replace(',','.')):0;
    };
    const left=dimension(A,B),right=dimension(B,C),all=dimension(A,C);
    if(!(left>0&&right>0&&all>0)||Math.abs(left+right-all)>.015)continue;
    const unit=(C.x-A.x)/all;
    if(unit<16||unit>29||Math.abs((B.x-A.x)/left-unit)>.02*unit)continue;
    const segments=walls.map(v=>({v,a:local(v.a),b:local(v.b)}));
    const jamb=segments.find(({a,b})=>Math.abs(a.x-b.x)<1&&a.x>B.x+3*unit&&a.x<C.x-unit&&
      Math.abs(Math.min(a.y,b.y))<4&&Math.max(a.y,b.y)>unit);
    if(!jamb)continue;
    const first=segments.find(({a,b})=>Math.abs(a.y-.5*unit)<2&&Math.abs(a.y-b.y)<1&&a.x>6&&a.x<unit&&b.x>B.x);
    const second=segments.find(({a,b})=>Math.abs(a.y-.82*unit)<2&&Math.abs(a.y-b.y)<1&&Math.abs(a.x-B.x)<5&&b.x>B.x+3*unit);
    if(!first||!second)continue;
    const X=jamb.a.x,H=first.a.y,D=second.a.y,J=Math.min(jamb.a.y,jamb.b.y);
    const cap=(u:number)=>Math.max(...[-1,0,1].map(d=>stroke(u+d,3,u+d,D-1)));
    let step=0;
    for(let i=Math.round(X-unit);i<X-.5*unit;i++)if(cap(i)>.78){step=i;break;}
    if(!step||cap(X)<.6||Math.max(...[-1,0,1].map(d=>stroke(first.a.x,H+d,step,H+d)))<.7)continue;
    const leftEnd=first.a.x,join=B.x;
    walls.splice(walls.indexOf(first.v),1);walls.splice(walls.indexOf(second.v),1);
    // A projecting cavity terminates at the square duct. Return its
    // side and both glazing tracks to the same drawing axes. A slanted
    // bridge across the two wall leaves is a tracing artefact.
    const discard=(v:Wall)=>{const index=walls.indexOf(v);if(index>=0)walls.splice(index,1);};
    const near=(a:number,b:number,d=1.5)=>Math.abs(a-b)<d;
    const tracks=H+2.5;
    const wall=segments.find(({a,b})=>near(a.x,join)&&near(a.x,b.x)&&near(a.y,H)&&b.y>D+unit);
    const liner=segments.find(({a,b,v})=>!!v.widthPct&&near(a.x,join-3,2)&&near(a.x,b.x)&&near(a.y,H)&&b.y>D+unit);
    const stop=segments.find(({a,b})=>near(a.x,leftEnd-2)&&near(a.y,0)&&near(b.x,leftEnd)&&near(b.y,H));
    const corner=segments.find(({a,b})=>near(a.x,leftEnd-2.5,1)&&near(a.x,b.x,.3)&&near(a.y,0)&&near(b.y,tracks));
    const startX=corner?.a.x??stop?.a.x??leftEnd;
    const nib=segments.find(({a,b})=>near(a.x,startX)&&near(a.y,H)&&near(b.x,leftEnd)&&near(b.y,H));
    if(nib)discard(nib.v);
    if(corner)discard(corner.v);
    if(stop)discard(stop.v);
    const split=wall&&liner?(wall.a.x+liner.a.x)/2:join-1;
    if(wall&&liner){
      discard(liner.v);discard(wall.v);
      walls.push(line(split,tracks-1,split,liner.b.y,wall.a.x-liner.a.x+2),
        line(wall.a.x,liner.b.y-1,wall.a.x,wall.b.y,2));
    }else walls.push(line(split,tracks-1,split,D,3));
    // D is evidence for the rear stop, not the finished room face.
    // Close the shaft on the exact glazing axis. The separator terminates
    // inside this joint and never projects past the kitchen face.
    const facing=2;
    const rearCap=line(step,0,X,0,2);
    walls.push(line(startX,0,step,0,1),line(step,0,step,tracks),line(step,tracks,X,tracks,facing),
      rearCap,line(startX,0,startX,tracks+facing/2));
    serviceVoids.push(box(startX,0,step,tracks),box(step,0,X,tracks));
    bedroomInsets.push(box(startX,tracks,split,H+17));
    kitchenInsets.push(box(split,tracks,X,D+15),box(join,D,join+10,D+72),
      box(step-2,tracks,X,D+2.65*unit));
    // A cached trace can already contain a partial track, including its
    // short stops. Retire only rails superseded by this measured pair.
    for(let i=sliders.length-1;i>=0;i--){
      const rail=sliders[i],[a,b]=[local(rail.a),local(rail.b)].sort((u,v)=>u.x-v.x);
      if(Math.abs(a.y-tracks)>3||Math.abs(b.y-a.y)>.9||a.x<startX-2||b.x>X||
        Math.min(step,b.x)-Math.max(startX,a.x)<.72*(b.x-a.x)||b.x-a.x<unit)continue;
      sliders.splice(i,1);
      for(const q of segments){
        if(!near(q.a.y,a.y,.8)||!near(q.b.y,b.y,.8)||Math.abs(q.a.x-q.b.x)>.45*unit)continue;
        if(![q.a,q.b].some(t=>near(t.x,a.x,.6)||near(t.x,b.x,.6)))continue;
        if(fixed.some(f=>f!==rail&&[f.a,f.b].some(r=>dist(px(r),px(q.v.a))<1||dist(px(r),px(q.v.b))<1)))continue;
        discard(q.v);
      }
    }
    sliders.push({...line(startX,tracks,split,tracks,facing),panels:3},{...line(split,tracks,step,tracks,facing),panels:4});

    // Outboard rectangle and entrance. Require the complete lintel
    // chain and side before consolidating overlapping traced leaves.
    const firstCap=segments.map(r=>r.a.x>r.b.x?{v:r.v,a:r.b,b:r.a}:r).find(({a,b})=>near(a.x,X)&&near(a.y,J)&&near(b.y,J)&&b.x>X+unit);
    const lastCap=firstCap&&segments.find(({a,b})=>near(a.x,firstCap.b.x)&&near(a.y,J)&&near(b.y,J)&&near(b.x,C.x,10));
    const sill=lastCap&&segments.find(({a,b})=>near(a.x,X)&&near(a.y,b.y)&&near(b.x,lastCap.b.x)&&near(a.y,1.6*unit,4));
    if(lastCap&&firstCap&&sill){
      const U=lastCap.b.x-2,Z=sill.a.y;
      const jambs=segments.filter(({a,b})=>near(a.x,U,3.5)&&near(b.x,U,3.5)&&a.y<Z+1&&b.y>J+unit);
      const full=jambs.find(({b})=>b.y>Z+3*unit);
      if(full&&jambs.length>=2&&Math.max(...[-2,-1,0,1,2].map(d=>stroke(U+d,J,U+d,Z)))>.75){
        for(const v of [firstCap,lastCap,sill,...jambs])discard(v.v);
        discard(rearCap);
        // Keep the new side by identity. A window cut further down
        // can leave an older segment with the same end coordinate.
        const side=line(U,-2,U,full.b.y,5),divider=line(X,Z,U,Z,4);
        walls.push(line(step-1,0,U+2.5,0,4),line(X,0,X,J),divider,side);
        const outer=U+2.5;
        // Suppress raster stair steps within the measured outer faces.
        footprints=footprints.map(ring=>ring.map(v=>{
          const {x,y}=local(v);
          if(x<step-1&&x>startX-10&&y<0&&y>-3)return p(x,0);
          if(x<step-1||x>outer+2||y>full.b.y||y< -4)return v;
          return p(near(x,outer,1.6)?outer:x,y<0?-1.95:y);
        }));
        const WC=segments.find(({a,b})=>near(a.y,Z)&&near(a.x,X+1.5*unit,4)&&near(a.x,b.x)&&near(b.y,Z+2*unit,4));
        const entry=segments.find(({a,b})=>near(a.x,U-unit,4)&&near(a.x,b.x)&&near(a.y,Z+1.7*unit,5)&&near(b.y,Z+4.25*unit,5));
        if(WC&&entry){
          const F=WC.b.y,P=entry.a.x,Q=entry.a.y;
          const sink=fittings.find(f=>f.kind==='vanitySingle'&&f.ring.every(r=>{
            const t=local(r);return t.x>X&&t.x<WC.a.x&&t.y>Z&&t.y<F;
          }));
          if(sink)bathInsets.push(box(X,Z,WC.a.x,F));
          // Recognise the adjoining WC / laundry pair on their own grid.
          // Require two doors, a pan, a hatched block and both legs of
          // its return. A neighbouring single washroom is not sufficient.
          const pan=fittings.find(f=>f.kind==='wcBowl'&&f.ring.every(r=>{
            const t=local(r);return t.x>X&&t.x<WC.a.x&&t.y>Z+.8*unit&&t.y<F;
          }));
          const left=segments.find(({a,b})=>near(a.x,X)&&near(b.x,X)&&near(a.y,Z)&&near(b.y,F));
          const stop=segments.find(({a,b})=>near(a.y,F)&&near(b.y,F)&&near(Math.min(a.x,b.x),X)&&near(Math.max(a.x,b.x),X+.55*unit,2));
          const doorAt=(x:number)=>doors.find(d=>{
            const a=local(d.a),b=local(d.b);
            return near(a.y,F,2)&&near(b.y,F,2)&&near(Math.min(a.x,b.x),x,2.5)&&near(Math.abs(a.x-b.x),.8*unit,2);
          });
          const front=X-.75*unit,back=X-.07*unit,top=Z-.5*unit,low=F-.19*unit;
          const ink=(x:number,y:number,r:number,s:number)=>Math.max(...[-1,-.5,0,.5,1].map(d=>
            x===r?stroke(x+d,y,r+d,s):stroke(x,y+d,r,s+d)));
          const hatching=average(36,k=>+(tone(front+.31*unit,top+2+k*(low-top-4)/35)<239));
          const wcDoor=doorAt(X+.55*unit),laundryDoor=doorAt(WC.a.x+.18*unit);
          const utility=!!(sink&&pan&&left&&stop&&wcDoor&&laundryDoor&&
            ink(front,low,front,F+.46*unit)>.71&&ink(front,low,X,low)>.68&&
            ink(back,top,back,low)>.71&&ink(front,top,front,low)>.45&&hatching>.055);
          if(sink&&!utility){
            fittings[fittings.indexOf(sink)]={...sink,ring:[p(X+.8,Z+1.9),p(WC.a.x-.8,Z+1.9),p(WC.a.x-.8,Z+12),p(X+.8,Z+12)]};
          }
          if(utility&&sink&&pan&&left&&stop&&wcDoor&&laundryDoor){
            const face=X+.18*unit,rim=WC.a.x-.075*unit,baseY=Z+.14*unit;
            const y=pan.ring.reduce((n,r)=>n+local(r).y,0)/4;
            const length=.655*unit,half=.195*unit;
            // The rounded tank starts 1.25% inside the bounding quad.
            // Account for that inset so the porcelain touches the face.
            const rear=face-length*.0125;
            fittings[fittings.indexOf(pan)]={...pan,ring:box(rear,y-half,rear+length,y+half)};
            fittings[fittings.indexOf(sink)]={...sink,kind:'vanityRight',basinSpan:[.44,.895],
              ring:[p(face,baseY),p(rim,baseY),p(rim,baseY+.455*unit),p(face,baseY+.455*unit)]};
            // Align both fixtures against the same measured backing.
            // Keep the door clear of the short L-shaped return.
            for(const v of [divider,left.v,WC.v,stop.v,jamb.v])discard(v);
            const toe=front+.215*unit,head=Math.max(local(stop.v.a).x,local(stop.v.b).x);
            walls.push(line(X,J,X,Z,2*(X-back)),line(X,Z,U,Z,2*(baseY-Z)),
              line((face+back)/2,Z,(face+back)/2,low,face-back),
              line(WC.a.x,Z,WC.a.x,F,.15*unit),
              line(front,(low+F)/2,head,(low+F)/2,F-low),
              line((front+toe)/2,F,(front+toe)/2,F+.49*unit,toe-front));
            // Register the adjacent thresholds on one baseline. Trace
            // noise often shifts the second jamb one sample outwards.
            const wcEnd=local(wcDoor.a).x,laundryStart=local(laundryDoor.a).x;
            const joint=(low+F)/2,depth=F-low;
            if(wcEnd>head&&laundryStart>wcEnd&&laundryStart<P){
              for(const seg of segments){
                if(near(seg.a.y,F,2)&&near(seg.b.y,F,2)&&Math.min(seg.a.x,seg.b.x)>=wcEnd-1&&
                   Math.max(seg.a.x,seg.b.x)<U+1&&Math.min(seg.a.x,seg.b.x)<P-3&&Math.max(seg.a.x,seg.b.x)<P+2)discard(seg.v);
              }
              const right=P-1.5;
              walls.push(line(wcEnd,joint,laundryStart,joint,depth));
              doors[doors.indexOf(wcDoor)]=line(wcEnd,joint,head,joint,depth);
              doors[doors.indexOf(laundryDoor)]=line(laundryStart,joint,right,joint,depth);
            }
            // The back is against the service wall, pulls face the aisle.
            consoles.push(box(back,top,front,low));
            laundryInsets.push(box(WC.a.x,Z,U,Q),box(WC.a.x,Q,P,F));
          }
          kitchenInsets.push(box(utility?front-3:X-12,utility?low:F,P,entry.b.y-5),box(utility?front-3:X-12,tracks,X,F));
          const tub=(base.fittings??[]).find(f=>f.kind==='bathTub'&&f.ring.every(r=>{
            const t=local(r);return t.x>X&&t.x<U&&t.y>entry.b.y-9&&t.y<entry.b.y+2*unit;
          }));
          const inner=segments.find(({a,b})=>near(a.x,b.x)&&near(a.y,entry.b.y-5,2)&&near(a.x,X+unit,3)&&b.y>a.y+2*unit);
          const partition=segments.find(({a,b})=>near(a.y,b.y)&&near(a.y,entry.b.y+2*unit,4)&&near(a.x,inner?.a.x??0,4));
          if(tub&&inner&&partition){
            bathInsets.push(box(inner.a.x,inner.a.y,U,partition.a.y));
            walls.push(line(inner.a.x,inner.b.y-1,inner.a.x,partition.a.y+1),line(inner.a.x,partition.a.y,partition.a.x,partition.a.y));
          }
          // Detect the entrance by its leaf AND the quarter-circle sweep.
          // A straight line on its own must never open the exterior.
          let best=0,hinge=0,radius=0;
          for(let y=Math.round(F+1.34*unit);y<F+1.69*unit;y+=.5)for(let r=.91*unit;r<1.17*unit;r+=.5){
            const arc=average(23,i=>{
              const a=(i+1)*Math.PI/48;
              return +(Math.min(...[-.55,0,.55].map(d=>tone(P-(r+d)*Math.cos(a),y-(r+d)*Math.sin(a))))<160);
            });
            const score=Math.min(arc,stroke(P-r,y,P,y));
            if(score>best){best=score;hinge=y;radius=r;}
          }
          const end=segments.find(({a,b})=>near(a.y,b.y)&&near(a.y,F,2)&&near(Math.min(a.x,b.x),P,2.5)&&near(Math.max(a.x,b.x),U));
          const cross=segments.find(({a,b})=>near(a.y,b.y)&&near(a.y,entry.b.y-5,3)&&near(Math.max(a.x,b.x),U));
          if(best>.72&&end&&cross&&!fixed.some(d=>[d.a,d.b].some(t=>{
            const q=local(t);return near(q.x,P,2)&&q.y>F+3&&q.y<entry.b.y-6;
          }))){
            discard(entry.v);
            const c=cross.a.y;
            walls.push(line(P,Q,P,hinge-radius,3),line(P,hinge,P,c,3));
            doors.push(line(P,hinge,P,hinge-radius,3));
            const shelf=Math.max(...[-1,0,1].map(d=>stroke(P,Q+d,U,Q+d)));
            if(shelf>.76){
              if(utility){
                // The raster slab follows a staircase around the recessed
                // entrance. Clip those teeth to the verified wall faces.
                footprints=footprints.map(ring=>ring.map(v=>{
                  const {x,y}=local(v);
                  if(x<P||x>outer+1||y<F-1||y>c)return v;
                  return p(near(x,P+1.5,1.3)?P+1.5:x,y<F+3?F:y>c-2?c-1:y);
                }).filter((v,j,arr)=>!j||dist(px(v),px(arr[j-1]))>.001));
                discard(end.v);
                walls.push(line(P-1.5,(F+low)/2,U,(F+low)/2,F-low));
              }
              walls.push(line(P-1.5,Q,U,Q));
              serviceVoids.push(box(P,Q,U,utility?(F+low)/2:end.a.y));
            }
            // The outside landing has an open edge at the entrance.
            const i=walls.indexOf(side);
            if(i>=0){
              // The paired jambs prove the clear span. In the verified
              // utility layout it is a door, without a documented swing.
              const top=J+.38*unit,baseY=Z-(utility?.14:.17)*unit;
              const clear=Math.max(...[-.6,.1,.7,1.3].map(d=>average(15,j=>+(tone(U+d,top+1+(baseY-top-2)*j/14)>170))));
              const glass=clear>.62&&Math.max(...[-1,0,1].map(d=>stroke(U-2+d,top,U-2+d,baseY)))>.82&&
                [top,baseY].every(y=>Math.max(...[-1.5,-1,0,1,1.5].map(d=>stroke(U-3,y+d,U+2,y+d)))>.6);
              walls.splice(i,1,line(U,c-1,U,full.b.y,5),...(glass?
                [line(U,-2,U,top,5),line(U,baseY,U,utility?F:end.a.y+1,5)]:[line(U,-2,U,end.a.y+1,5)]));
              if(glass){
                if(utility)doors.push(line(U,top,U,baseY,5));
                else openings.push({...line(U,top,U,baseY),casement:true});
              }
            }
          }
        }
      }
    }
    break;
  }
  const stairs=[...base.stairs??[]],stairRuns=[...base.stairRuns??[]];
  // A stair note is a search hint only. The drawing has to contain a
  // regular run, a matching return, and an enclosed common landing.
  if(stairs.length===stairRuns.length&&lines.length<20000){
    const notes=lines.filter(l=>typeof l[2]==='string'&&/\bESCALERA\s+TIPO\b/i.test(l[2])).map(l=>px({x:l[0],y:l[1]}));
    if(notes.length&&notes.length<16)for(const w of base.structuralWalls)for(const flip of [false,true]){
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
  if(!selected.length&&stairs.length===(base.stairs?.length??0)&&serviceVoids.length===(base.serviceVoids?.length??0))return base;
  return {...base,footprints,doors,fittings,bathInsets,...(laundryInsets.length?{laundryInsets}:{}),structuralWalls:walls,openings,serviceVoids,consoles,beds,nightstands,headboardBackings,bedsideLights,sliders,bedroomInsets,kitchenInsets,stairs,stairRuns};
}
