import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Ink=(x:number,y:number)=>number;
const probes=Array.from({length:16},(_,i)=>(i+.5)/16);
const count=(f:(t:number)=>boolean)=>probes.filter(f).length;
const arc=Array.from({length:32},(_,i)=>{
  const a=.075+1.42*i/31;
  return {x:Math.cos(a),y:Math.sin(a)};
});

// A leaf parked close to the party wall can merge with a dashed annotation.
// Check the threshold, the leaf and all four sectors of the swept arc. One
// interrupted arc is allowed only with a separate, complete partner below.
function swing(ink:Ink,width:number,row:number){
  let best:{hinge:number;latch:number;y:number;hits:number;score:number}|undefined;
  for(let hinge=width-15;hinge<=width-5;hinge++){
    for(let y=row-1;y<=row+2;y++){
      if(count(t=>ink(hinge,y-3-12*t)>135)<15)continue;
      for(let radius=16;radius<=27;radius++){
        const latch=hinge-radius;
        if(latch<width*.44||count(t=>ink(hinge,y-3-(radius-4)*t)>115)<15)continue;
        const sill=count(t=>Math.max(ink(latch+t*radius,y-1),ink(latch+t*radius,y),ink(latch+t*radius,y+1))>165);
        const clear=count(t=>ink(latch+radius*(.18+t*.65),y+5)<70&&ink(latch+radius*(.18+t*.65),y-5)<70);
        if(sill<15||clear<14)continue;
        const bins=[0,0,0,0];
        let hits=0,strong=0,center=0,thin=0;
        for(const [i,p] of arc.entries()){
          const at=(d:number)=>ink(hinge-(radius+d)*p.x,y-(radius+d)*p.y);
          const mark=Math.max(at(-.72),at(0),at(.72));
          if(at(-2)<70&&at(2)<70)thin++;
          if(mark<78)continue;
          hits++;bins[i>>3]++;
          if(mark>124)strong++;
          if(at(0)>80)center++;
        }
        if(hits<17||strong<11||center<10||thin<21||Math.min(...bins)<2)continue;
        const score=hits+strong+center+thin*.4-Math.abs(row-y);
        if(!best||score>best.score)best={hinge,latch,y,hits,score};
      }
    }
  }
  return best;
}

// An isolated pair of furniture strokes may form an L in the wall graph.
// Require the two other sides of the symbol, inset rails at both ends and
// a clear middle. Connected or solid partitions are never removed here.
function furniture(ink:Ink,x:number,y:number,width:number,depth:number){
  if(depth<14||depth>32||width<depth*1.35||width>depth*2.7)return false;
  const rail=(u:number)=>count(t=>ink(u,y+depth*(.18+t*.64))>105)>=14;
  const long=(v:number)=>count(t=>ink(x+width*(.12+t*.76),v)>133)>=14;
  if(!rail(x)||!long(y+depth)||![0,1,2].some(d=>long(y+d))||
     ![-1,0,1,2].some(d=>rail(x+width+d)))return false;
  for(const end of [0,1]){
    let inset=false;
    for(let d=5;d<=10;d++){
      const u=x+width*end+(end?-d:d);
      if(rail(u)&&!rail(u-3)&&!rail(u+3))inset=true;
    }
    if(!inset)return false;
  }
  return count(t=>[.3,.5,.7].every(v=>ink(x+width*(.35+.3*t),y+depth*v)<61))>=15;
}

// A grey square interrupts the hatched band outside some facades. Find
// all four dark sides and the lighter, filled core before separating the
// post from the partition. A crossing of two strokes is insufficient.
function squarePost(ink:Ink,left:number,right:number,row:number){
  if(right-left<8||right-left>15)return;
  for(const x of [left,left-1,left+1]){
    const length=right-x;
    for(let d=-Math.ceil(length);d<=0;d++){
      const top=row+d,bottom=top+length;
      const border=count(t=>{
        const u=x+t*length,v=top+t*length;
        return Math.min(ink(u,top),ink(u,bottom),ink(x,v),ink(right,v))>155;
      });
      if(border<14)continue;
      let grey=0;
      for(const i of [.22,.32,.68,.78])for(const j of [.22,.32,.68,.78]){
        const mark=ink(x+i*length,top+j*length);
        if(mark>94&&mark<176)grey++;
      }
      if(grey>=11)return {x,y:(top+bottom)/2};
    }
  }
}

// Work in the local frame of an observed break in a long outer wall.
// Never derive a room solely from its aspect ratio or mirror a neighbour.
export function endBay(sheet:SheetPixels,level:VolumeLevel,gate:(gap:WallTrace)=>boolean){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],openings=level.openings??[],doors=level.doors??[];
  if(scale<.75||scale>1.2||w*h!==pixels.length||!openings.length||openings.length>100||
    walls.length<6||walls.length>500||doors.length>62)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  let budget=8;
  for(const opening of openings){
    const start=px(opening.a),end=px(opening.b),span=Math.hypot(start.x-end.x,start.y-end.y);
    if(!(span>=32&&span<=76))continue;
    for(const reverse of [false,true])for(const side of [-1,1]){
      const a=reverse?end:start,b=reverse?start:end;
      const u=(b.x-a.x)/span,v=(b.y-a.y)/span;
      const point=(x:number,y:number)=>({x:100*scale*(a.x+u*y+v*x*side)/w,y:100*scale*(a.y+v*y-u*x*side)/h});
      const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
      const ink:Ink=(x,y)=>{
        const i=Math.floor((a.x+u*y+v*x*side)*scale),j=Math.floor((a.y+v*y-u*x*side)*scale);
        if(i<0||i>=w||j<0||j>=h)return 0;
        const c=pixels[j*w+i];
        return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const local=(source:WallTrace)=>{
        const p=px(source.a),q=px(source.b);
        const x=((p.x-a.x)*v-(p.y-a.y)*u)*side,X=((q.x-a.x)*v-(q.y-a.y)*u)*side;
        const y=(p.x-a.x)*u+(p.y-a.y)*v,Y=(q.x-a.x)*u+(q.y-a.y)*v;
        return {source,x:Math.min(x,X),y:Math.min(y,Y),X:Math.max(x,X),Y:Math.max(y,Y)};
      };
      const all=walls.map(local),vertical=all.filter(l=>l.X-l.x<1.6),horizontal=all.filter(l=>l.Y-l.y<1.6);
      const outer=vertical.filter(l=>Math.max(Math.abs(l.x),Math.abs(l.X))<1.6);
      const above=outer.find(l=>Math.abs(l.Y)<2&&l.y<-1.5*span);
      const below=outer.find(l=>Math.abs(l.y-span)<2&&l.Y>span*3);
      if(!above||!below)continue;
      const common=vertical.filter(l=>l.x>span*1.15&&l.x<span*2.35&&l.y<above.y+4&&l.Y>below.Y-4);
      if(common.length!==1)continue;
      const width=common[0].x;
      const transverse=horizontal.filter(l=>l.x<=2&&l.x>-.35*span&&l.X>width*.5&&l.X<=width+2);
      const first=transverse.filter(l=>Math.abs(l.y-span)<9);
      const last=transverse.filter(l=>l.y>span+width*.8&&l.y<below.Y-16);
      if(first.length!==1||last.length!==1)continue;
      if(--budget<0)return;
      const one=swing(ink,width,first[0].y),two=swing(ink,width,last[0].y);
      if(!one||!two||Math.max(one.hits,two.hits)<28||
        Math.abs(one.hinge-two.hinge)>4||Math.abs(one.latch-two.latch)>4)continue;
      const gaps=[one,two].map(s=>line(s.latch,s.y,s.hinge,s.y));
      const protectedLines=[...doors,...level.passages??[],...level.slidingAccess??[],...level.halls??[],
        ...level.suiteAccess??[],...level.sideAccess??[],...level.sliders??[],...level.thresholds??[],
        ...openings.filter(o=>o!==opening)].map(local);
      if(!gaps.every(gate)||[one,two].some(s=>protectedLines.some(l=>
        l.X>s.latch-1&&l.x<s.hinge+1&&l.Y>s.y-3&&l.y<s.y+3)))continue;
      const changes=new Map<WallTrace,WallTrace[]>();
      for(const [wall,mark] of [[first[0],one],[last[0],two]] as const){
        const {hinge,latch,y}=mark;
        // Verify both returns separately, including the short end that
        // the general line detector may have rejected for its length.
        const supported=(lo:number,hi:number)=>count(t=>{
          const x=lo+t*(hi-lo);
          return Math.max(ink(x,y-1),ink(x,y),ink(x,y+1))>142;
        })>=14;
        if(!supported(4,latch)||!supported(hinge,width)||wall.X<latch-3)break;
        changes.set(wall.source,[line(wall.x,y,latch,y),line(hinge,y,width,y)]);
        for(const l of vertical)if(Math.abs(l.x-hinge)<2.1&&Math.abs(l.Y-y)<4&&
           Math.abs(l.y-y+hinge-latch)<4&&count(t=>[-2.5,2.5].every(d=>ink(l.x+d,l.y+t*(l.Y-l.y))<78))>=11&&
           !protectedLines.some(p=>p.x<l.x+2&&p.X>l.x-2&&p.y<l.Y&&p.Y>l.y))changes.set(l.source,[]);
      }
      if(!changes.has(last[0].source))continue;
      // Do not cut a passage across a second, independent partition.
      if([one,two].some(s=>all.some(l=>!changes.has(l.source)&&l.X>s.latch+1&&l.x<s.hinge-1&&
        l.Y>s.y-2&&l.y<s.y+2)))continue;

      for(const l of horizontal){
        if(l.y<=0||l.y>=span||l.x<6||l.X>width-4)continue;
        const leg=vertical.find(p=>Math.abs(p.x-l.x)<1&&Math.abs(p.Y-l.y)<1&&p.y>=0);
        if(!leg||!furniture(ink,l.x,leg.y,l.X-l.x,l.y-leg.y))continue;
        if([...all,...protectedLines].some(p=>p!==l&&p!==leg&&p.x<=l.X+1&&p.X>=l.x-1&&p.y<=l.y+1&&p.Y>=leg.y-1))continue;
        changes.set(l.source,[]);changes.set(leg.source,[]);
      }
      // A thin shelf directly behind a washroom can take the place of
      // its heavy partition. Follow the measured jamb, not the shelf.
      const entries=doors.map(local);
      for(const jamb of vertical){
        if(jamb.x<width*.35||jamb.x>width*.8||jamb.y>=0||jamb.Y-jamb.y<6)continue;
        if(!entries.some(d=>Math.abs(d.x-jamb.x)<2&&Math.abs(d.y-jamb.Y)<2&&d.X-d.x<2)||
           !entries.some(d=>Math.abs(d.x-jamb.x)<4&&Math.abs(d.y-jamb.Y)<2&&d.Y-d.y<2))continue;
        const shelf=horizontal.find(l=>Math.abs(l.x)<2&&Math.abs(l.X-jamb.x)<4&&jamb.y-l.y>3&&jamb.y-l.y<9);
        if(!shelf)continue;
        const thick=count(t=>{
          const x=5+t*(jamb.x-8);
          return Math.min(ink(x,jamb.y),ink(x,jamb.y+1),ink(x,jamb.y+2))>139&&ink(x,shelf.y+2)<80;
        });
        const aligned=line(0,jamb.y,jamb.x,jamb.y);
        if(thick>=15&&gate(aligned))changes.set(shelf.source,[aligned]);
      }
      // Carry the foot of the bay into the existing party wall. Keep
      // any adjoining terrace edge, sliding doors and shared wall intact.
      const foot=transverse.find(l=>l.y>two.y+15&&l.y<=below.Y&&width-l.X>2&&width-l.X<10);
      if(foot&&count(t=>Math.max(ink(foot.X+(width-foot.X)*t,foot.y),ink(foot.X+(width-foot.X)*t,foot.y-1))>140)>=14)
        changes.set(foot.source,[line(foot.x,foot.y,width,foot.y)]);
      const extra:WallTrace[]=[];
      const posts=[...level.posts??[]];
      for(const l of horizontal){
        // A short remnant at the far corner may trace the base of a
        // post where the balcony rail starts. Keep that rail unchanged.
        const corner=l.y>two.y+15&&Math.abs(l.y-common[0].Y)<2&&l.X<width&&l.X>width-8;
        if(!corner&&(l.x>=0||l.X<width*.3||l.X>width+1||l.y<above.y||l.y>below.Y))continue;
        const right=corner?width:0;
        const post=squarePost(ink,l.x,right,l.y);
        if(!post||posts.length>=100||posts.some(p=>{
          const other=local(p);
          return other.X>post.x&&other.x<right&&Math.abs(other.y-post.y)<5;
        }))continue;
        posts.push({...line(post.x,post.y,right,post.y),square:true});
        if(corner)changes.set(l.source,[]);
        else{
          const [head,...rest]=changes.get(l.source)??[l.source];
          const part=local(head);
          changes.set(l.source,[line(0,part.y,part.X,part.y),...rest]);
        }
      }
      // The short jamb beside a slider sometimes includes the full
      // thickness of the shared wall. Trim only the filled intersection.
      for(const pane of (level.sliders??[]).map(local)){
        if(pane.x<width||pane.x>width+9||pane.Y-pane.y>1)continue;
        const jamb=horizontal.find(l=>Math.abs(l.y-pane.y)<1&&Math.abs(l.X-pane.x)<1&&
          l.x<width-2&&l.x>width-10&&l.X>width+1);
        if(jamb&&count(t=>[-4,0,4].every(d=>ink(jamb.x+(width-jamb.x)*t,jamb.y+d)>111))>=14)
          changes.set(jamb.source,[line(width,jamb.y,jamb.X,jamb.y)]);
      }
      for(const passage of (level.passages??[]).map(local)){
        if(passage.x<2||passage.X>width-3||passage.Y-passage.y>1.5)continue;
        const stub=horizontal.find(l=>Math.abs(l.x-passage.X)<1&&l.X>=width&&l.y<above.y+3&&
          passage.y-l.y>3&&passage.y-l.y<10);
        if(stub&&count(t=>ink(stub.x,stub.y+t*(passage.y-stub.y))>162)>=15&&
          !vertical.some(l=>Math.abs(l.x-stub.x)<2&&l.y<passage.y&&l.Y>stub.y))
          extra.push(line(stub.x,stub.y,stub.x,passage.y));
      }
      // A lone outline plus a broken construction axis is not glazing.
      const parallel=[-9,-8,-7,-6,-5,-4,4,5,6,7,8,9].some(x=>count(t=>ink(x,4+t*(span-8))>75)>=15);
      const bare=!parallel&&count(t=>{
        const y=4+t*(span-8);
        return ink(0,y)>130&&[-3,-2,-1,1,2,3].every(x=>ink(x,y)<76);
      })===16;
      const updated={...level,posts,structuralWalls:[...walls.flatMap(l=>changes.get(l)??[l]),...extra],
        doors:[...doors,...gaps],openings:bare?openings.filter(o=>o!==opening):openings};
      return {updated,gaps,repairs:[...changes.keys(),...extra],bare:bare?opening:undefined};
    }
  }
}
