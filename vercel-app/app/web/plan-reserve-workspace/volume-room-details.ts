import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Model=VolumeLevel & {fittedBacks?:{body:Point[];panel:Point[]}[]};
type Line={a:Point;b:Point;widthPct?:number};

// Revisit the original pixels in a bed-local frame. Furniture is an
// anchor only. It cannot itself establish a window or a floor outline.
export function roomDetails(sheet:SheetPixels,input:Model):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  if(input.purpose||!input.beds?.length||input.beds.length>80||!input.structuralWalls?.length||
    input.structuralWalls.length>900||!input.footprints?.length||!input.nightstands?.length||
    pixels.length!==w*h||Math.min(w,h)<200||Math.max(w,h)>4200)return input;
  let result=input;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const mid=(p:Point,q:Point)=>({x:(p.x+q.x)/2,y:(p.y+q.y)/2});
  const {min,max,abs,hypot}=Math;
  for(const bed of input.beds){
    if(bed.length!==4)continue;
    const [a,b,c,d]=bed.map(px),o=mid(a,b),foot=mid(c,d);
    const length=hypot(foot.x-o.x,foot.y-o.y),width=hypot(b.x-a.x,b.y-a.y);
    if(!(length>=30&&length<=135&&width>.86*length&&width<1.14*length))continue;
    const scale=length/43,cos=(foot.x-o.x)/length,sin=(foot.y-o.y)/length;
    const local=(r:Point)=>{
      const t=px(r),x=(t.x-o.x)/scale,y=(t.y-o.y)/scale;
      return {x:x*cos+y*sin,y:y*cos-x*sin};
    };
    const point=(x:number,y:number)=>({x:100*(o.x+scale*(cos*x-sin*y))/w,y:100*(o.y+scale*(sin*x+cos*y))/h});
    const box=(x:number,y:number,r:number,s:number)=>[point(x,y),point(x,s),point(r,s),point(r,y)];
    const within=(x:number,y:number,r:number,s:number)=>(q:Point[])=>{
      if(q.length!==4)return false;
      const p=local(mid(q[0],q[2]));return p.x>x&&p.x<r&&p.y>y&&p.y<s;
    };
    if(!result.nightstands?.some(within(-3,-48,14,-20))||!result.nightstands.some(within(-3,20,14,48)))continue;
    const ink=(x:number,y:number)=>{
      const i=Math.floor(o.x+scale*(cos*x-sin*y)),j=Math.floor(o.y+scale*(sin*x+cos*y));
      if(i<0||i>=w||j<0||j>=h)return 0;
      const color=pixels[i+j*w],r=color&255,g=color>>>8&255,b=color>>>16&255;
      return max(r,g,b)-min(r,g,b)>36?0:1-max(r,g,b)/255;
    };
    // Two separately closed fine rectangles, aligned with the foot of
    // the mattress. Flat floor pieces are an interpretation, never walls.
    const edge=(x:number,y:number,r:number,s:number)=>{
      let hits=0;
      for(let i=1;i<20;i++){
        const f=i/20,t=ink(x+(r-x)*f,y+(s-y)*f);
        if(t>.047&&t<.39)hits++;
      }
      return hits;
    };
    const find=(lo:number,hi:number,test:(v:number)=>number)=>{
      let score=0,at=0;
      for(let t=lo;t<=hi;t+=.25){
        const value=test(t);if(value>score){score=value;at=t;}
      }
      return {score,at};
    };
    const half=width/scale/2;
    const floorPiece=(side:number)=>{
      const near=find(half+1,half+5,y=>edge(13,side*y,41,side*y));
      const far=find(half+12,half+33,y=>edge(13,side*y,41,side*y));
      if(min(near.score,far.score)<15||far.at-near.at<10)return;
      const vertical=(x:number)=>edge(x,side*(near.at+1),x,side*(far.at-1));
      const front=find(9,14,vertical),end=find(41,49,vertical);
      if(min(front.score,end.score)<14||end.at-front.at<29)return;
      let clear=0;
      for(let i=1;i<=5;i++)for(let j=1;j<=4;j++){
        if(ink(front.at+(end.at-front.at)*i/6,side*(near.at+(far.at-near.at)*j/5))<.055)clear++;
      }
      if(clear<15)return;
      return {x:front.at,r:end.at,y:side*near.at,s:side*far.at};
    };
    const previous=result.rugs??[];
    if(!previous.some(within(1,-56,54,56))){
      const up=floorPiece(-1),down=floorPiece(1);
      if(up&&down&&abs(up.x-down.x)<2.5&&abs(up.r-down.r)<2.5){
        const x=(up.x+down.x)/2+.5/scale,r=(up.r+down.r)/2+.5/scale;
        result={...result,rugs:[...previous,box(x,up.s,r,up.y),box(x,down.y,r,down.s)]};
        // Read the short stand independently of the lamp centre. Only
        // extend to the neighbouring mat if the top edge continues in
        // the hatching and the intervening space is clear.
        const stand=result.nightstands?.find(within(-3,-48,14,-20));
        if(stand&&result.bedsideLights?.some(within(-3,-48,14,-20))){
          const q=stand.map(local),l=min(...q.map(t=>t.x)),e=max(...q.map(t=>t.x)),y=min(...q.map(t=>t.y));
          const print=find(up.s-.7,up.s+.7,t=>edge(l+1,t,e-.7,t));
          const overlaps=(q:Point[])=>{
            const a=q.map(local);
            return a.some(t=>t.y<y-.3)&&a.some(t=>t.y>up.s+.3)&&a.some(t=>t.x>l)&&a.some(t=>t.x<e);
          };
          const blocked=[...result.structuralWalls??[],...result.openings??[],...result.doors??[],...result.sliders??[]]
            .some(t=>overlaps([t.a,t.b]))||[...result.wardrobes??[],...result.consoles??[],...result.beds??[],
              ...result.bedsideShelves??[],...result.serviceVoids??[]].some(overlaps);
          if(!blocked&&y-up.s>2&&y-up.s<8&&e-l>6&&e-l<12&&print.score>=15&&
              edge(l+1,up.s-2,e-.7,up.s-2)<10){
            const body=stand.map((p,i)=>q[i].y<y+.5?point(q[i].x,up.s):p);
            result={...result,nightstands:result.nightstands?.map(p=>p===stand?body:p),
              ...(result.fittedBacks?{fittedBacks:result.fittedBacks.map(t=>t.body===stand?{...t,body}:t)}:{})};
          }
        }
      }
    }
    const bounds=(t:Line)=>{
      const a=local(t.a),b=local(t.b);
      return {t,x:min(a.x,b.x),r:max(a.x,b.x),y:min(a.y,b.y),s:max(a.y,b.y)};
    };
    const face=result.sliders?.map(bounds).find(t=>t.x> -9&&t.x<2&&t.r>80&&t.r<100&&t.y>57&&t.s<71&&t.s-t.y<2);
    const desk=result.consoles?.find(within(72,-16,95,19));
    if(!face||!desk||!result.structuralWalls||!result.deskLights?.some(within(71,20,96,44)))continue;
    const lines=result.structuralWalls.map(bounds),base=face.y;
    const trace=(x:number,y:number,r:number,s:number,g:number)=>({a:point(x,y),b:point(r,s),widthPct:100*g*scale/w});
    const add:Line[]=[],omit=new Set<Line>(),openings=[...result.openings??[]];
    const glass=(x:number,y:number,s:number,depth:number)=>{
      openings.push({a:point(x,y),b:point(x,s),glassPct:depth*scale*100/w});
    };
    const conflict=(x:number,r:number,y:number,s:number)=>[...openings,...result.doors??[],...result.passages??[],...result.sliders??[]]
      .map(bounds).some(t=>t.r>x&&t.x<r&&t.s>y+1&&t.y<s-1);
    const coverage=(x:number,lo:number,hi:number,dark=true)=>{
      let hits=0;
      for(let j=0;j<24;j++){
        const y=lo+(hi-lo)*(j+.5)/24;
        if(dark?ink(x,y)>.52:ink(x,y)<.36)hits++;
      }
      return hits;
    };
    const jamb=lines.find(t=>t.x> -6&&t.r<1&&t.r-t.x<1&&t.y< -37&&abs(t.s-base)<2);
    const rear=lines.find(t=>t.x> -19&&t.r< -9&&t.r-t.x<1&&t.y< -50&&t.s>base+5);
    let fittedBacks=result.fittedBacks;
    if(jamb&&rear&&!conflict(rear.x-2,1,jamb.y,base)){
      const lo=jamb.y+2,hi=base-2;
      const outside=find(rear.x-2,rear.x+1,x=>coverage(x,lo+1,hi-1));
      const inside=find(-7,-3,x=>coverage(x,lo+1,hi-1));
      const channel=find(outside.at+3,inside.at-2,x=>coverage(x,lo+1,hi-1,false));
      const span=inside.at-outside.at;
      // A paired crossbar interrupts the two sides of the clear track.
      const bar=(y:number)=>{
        let count=0;
        for(let i=1;i<12;i++)if(ink(outside.at+span*i/12,y)>.54)count++;
        return count;
      };
      const first=find(-15,-6,bar),second=find(-5,3,bar);
      if(min(outside.score,inside.score)>=18&&channel.score>=16&&span>6&&span<14&&
         first.score>=8&&second.score>=8&&second.at-first.at>4&&bar((first.at+second.at)/2)<8){
        const inner=inside.at+1.5,outer=outside.at-.5,center=(inner+outer)/2,g=inner-outer;
        const end=max(inner,face.x);
        omit.add(rear.t);omit.add(jamb.t);
        for(const t of lines)if(t.x>=rear.x&&t.r<1&&t.y>base-17&&t.y<base&&t.s>base){
          omit.add(t.t);add.push(trace(t.x,base,t.x,t.s,2));
        }
        add.push(trace(rear.x,rear.y,rear.x,lo,2),trace(rear.x,hi,rear.x,rear.s,2),
          trace(center,first.at,center,second.at,g),trace((outer+end)/2,hi,(outer+end)/2,base,end-outer));
        glass(center,lo,first.at,g);glass(center,second.at,hi,g);
        fittedBacks=fittedBacks?.map(t=>{
          if(!within(-3,-49,30,51)(t.body)||!t.panel.some(p=>local(p).x<inner))return t;
          return {...t,panel:t.panel.map(p=>{const a=local(p);return point(max(a.x,inner),a.y)})};
        });
      }
    }
    const innerWall=lines.find(t=>t.x>85&&t.r<92&&t.r-t.x<1&&t.y< -100&&abs(t.s-base)<2);
    const outsideWall=lines.find(t=>t.x>92&&t.r<101&&t.r-t.x<1&&t.y< -100&&t.s>=base);
    if(innerWall&&outsideWall&&!conflict(innerWall.x-1,outsideWall.r+1,-42,base)){
      const left=innerWall.x,right=outsideWall.r;
      const stile=find(right-1,right+1,x=>coverage(x,4,base-8));
      const channel=find(left+1,right-1,x=>coverage(x,5,base-9,false)+coverage(x,-34,-6));
      const clear=coverage(channel.at,5,base-9,false),solid=coverage(channel.at,-34,-6);
      if(stile.score>=19&&clear>=16&&solid>=18&&right-left>=5&&right-left<10){
        const change=find(-8,8,y=>{
          let n=0;
          for(let j=1;j<=6;j++)if(ink(channel.at,y-j)>.5&&ink(channel.at,y+j)<.4)n++;
          return n;
        });
        if(change.score>=4){
          const inner=left+.45,outer=stile.at+1,depth=outer-inner,center=(inner+outer)/2;
          const start=max(innerWall.y,outsideWall.y);
          omit.add(innerWall.t);omit.add(outsideWall.t);
          add.push(trace(center,start,center,change.at,depth),trace(center,base-2,center,base,depth));
          if(outsideWall.s>base+.1)add.push(trace(right,base,right,outsideWall.s,2));
          glass(center,change.at,base-2,depth);
        }
      }
    }
    // Read the hatch inside the short return beside the entrance.
    // A continuous outer leaf and two solid caps indicate an enclosed lining.
    let wardrobes=result.wardrobes,bayCabinets=result.bayCabinets,liningInserts=result.liningInserts;
    const niche=wardrobes?.find(within(84,-146,95,-130));
    if(niche&&wardrobes&&wardrobes.filter(within(72,-124,89,-45)).length===3){
      const ext=niche.map(local),x=min(...ext.map(t=>t.x)),r=max(...ext.map(t=>t.x)),y=min(...ext.map(t=>t.y)),s=max(...ext.map(t=>t.y));
      const back=lines.find(t=>abs(t.x-x+1)<1.6&&t.y<y&&t.s>s&&t.r-t.x<1);
      const lip=lines.find(t=>abs(t.x-r-1)<1.6&&t.y<y&&t.s>s&&t.r-t.x<1);
      if(back&&lip&&s-y>18&&s-y<29&&r-x>5&&r-x<10){
        const inside=find(x-2,x+1,v=>coverage(v,y+2,s-2));
        const outside=find(r-2,r+1,v=>coverage(v,y+2,s-2));
        let hatch=0,white=0;
        for(let j=y+2;j<s-2;j++)for(let i=x+1;i<r-1;i++){
          const a=ink(i,j);if(a<.055)white++;else if(a>.08&&a<.39&&max(ink(i+1/scale,j-1/scale),ink(i+.8,j-.8))>.07)hatch++;
        }
        if(min(inside.score,outside.score)>17&&hatch>=5&&white>=25){
          const low=y+1,high=s-.5,front=lip.x,rear=back.x+1.2;
          // Terminate an overlong corridor trace at the outside cheek.
          for(const t of lines)if(t.x>rear&&t.r<front&&t.r-t.x<.6&&t.y<low-10&&t.s>low-.7&&t.s<low+5){
            omit.add(t.t);
            add.push(trace(t.x,t.y,t.x,low-.7,t.t.widthPct?t.t.widthPct*w/(100*scale):2));
          }
          const cap=(t:number)=>find(t-1.6,t+1.6,v=>{
            let count=0;
            for(let i=1;i<20;i++)if(ink(rear+(front-rear)*i/20,v)>.45)count++;
            return count;
          }).score;
          const closed=cap(low-.7)>=15&&cap(high+.7)>=15&&
            find(front-2,front+1,v=>coverage(v,low+1,high-1)).score>=21&&
            !conflict(rear-1,front+1,low,high);
          if(!closed)omit.add(lip.t);
          add.push(trace(back.x,low-.7,lip.x,low-.7,1.4),trace(back.x,high+.7,lip.x,high+.7,1.4));
          // Neither a recess nor an inset should seed a dressing finish.
          wardrobes=wardrobes.filter(q=>q!==niche);
          if(closed){
            liningInserts=[...liningInserts??[],box(front-1.2,low,rear,high)];
          }else bayCabinets=[...bayCabinets??[],box(front,low,rear,high)];
        }
      }
    }
    if(omit.size)result={...result,openings,wardrobes,...(liningInserts?{liningInserts}:{}),...(bayCabinets?{bayCabinets}:{}),structuralWalls:[...result.structuralWalls.filter(t=>!omit.has(t)),...add],
      ...(fittedBacks?{fittedBacks}:{})};
  }
  return result;
}
