import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// A WC with a window on the cistern axis and a double vanity next door.
// Register the assembly in the window frame. One clear light is 13 samples.
// Both jambs, the two partition openings and the side returns must agree.
export function wcReturns(sheet:SheetPixels,base:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(base.purpose||!base.footprints?.length||!base.structuralWalls?.length||!base.doors?.length||
    !base.openings?.length||!base.fittings?.some(f=>f.kind==='vanityDouble')||
    base.openings.length>100||base.structuralWalls.length>1000||base.fittings.length>320||
    base.doors.length>200||width<100||height<100||pixels.length!==width*height)return base;
  const px=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  const openings=base.openings.slice(),doors=base.doors.slice(),fittings=base.fittings.slice();
  const posts=[...base.posts??[]],serviceVoids=[...base.serviceVoids??[]],bathInsets=[...base.bathInsets??[]];
  const bedroomInsets=[...base.bedroomInsets??[]],slidingAccess=[...base.slidingAccess??[]],thresholds=[...base.thresholds??[]];
  let walls=base.structuralWalls.slice(),footprints=base.footprints,changed=false;
  for(const [index,window] of base.openings.entries()){
    if(!window.casement)continue;
    const a=px(window.a),b=px(window.b),dx=(b.x-a.x)/13,dy=(b.y-a.y)/13,k=dx*dx+dy*dy;
    if(!(k>.35&&k<6))continue;
    const cx=(a.x+b.x)/2,cy=(a.y+b.y)/2;
    for(const inward of [1,-1])for(const direction of [1,-1]){
      const local=(r:Point)=>{
        const t=px(r),x=t.x-cx,y=t.y-cy;
        return {x:inward*(dx*y-dy*x)/k,y:direction*(dx*x+dy*y)/k};
      };
      const p=(x:number,y:number)=>({x:(cx-inward*dy*x+direction*dx*y)*100/width,y:(cy+inward*dx*x+direction*dy*y)*100/height});
      const line=(x:number,y:number,r:number,s:number,g:number)=>({a:p(x,y),b:p(r,s),widthPct:g*Math.sqrt(k)*100/width});
      const rect=(x:number,y:number,u:number,v:number)=>[p(x,y),p(u,y),p(u,v),p(x,v)];
      const limits=(w:{a:Point;b:Point})=>{
        const a=local(w.a),b=local(w.b);
        return {l:Math.min(a.x,b.x),r:Math.max(a.x,b.x),t:Math.min(a.y,b.y),b:Math.max(a.y,b.y)};
      };
      const fitting=(kind:string,x:number,y:number)=>fittings.findIndex(f=>{
        if(f.kind!==kind||f.ring.length!==4)return false;
        const [a,b,c]=f.ring.map(local);
        return Math.abs(a.x-b.x)<1.2&&a.x<c.x&&Math.abs((a.x+c.x)/2-x)<4&&Math.abs((a.y+c.y)/2-y)<5;
      });
      const wc=fitting('wcBowl',12,0),vanity=fitting('vanityDouble',8,-34);
      if(wc<0||vanity<0)continue;
      const ds=doors.map(limits);
      const door=(y:number)=>ds.findIndex(q=>q.b-q.t<1&&Math.abs(q.t-y)<3&&q.l>21&&q.l<28&&q.r>36&&q.r<42&&q.r-q.l>12&&q.r-q.l<17);
      const d=door(-11),s=door(-57);
      if(d<0||s<0||Math.abs(ds[d].r-ds[s].r)>1||Math.abs(ds[d].t-ds[s].t-46)>1.5)continue;
      const spans=walls.map(limits);
      const bottom=spans.find(q=>q.t>11&&q.b<17&&q.b-q.t<1&&q.l<1&&q.r>43);
      const cheek=spans.find(q=>q.l>39&&q.r<47&&q.r-q.l<1&&((q.t<0.2&&q.t>-15&&q.b>8)||(q.t>-28&&q.t<-21&&Math.abs(q.b)<2)));
      const next=openings.find(o=>{
        const q=limits(o);return o.casement&&q.l>-5&&q.r<2&&q.t>-103&&q.b<-82;
      });
      if(!bottom||!cheek||!next)continue;
      const ink=(x:number,y:number)=>{
        const q=p(x,y),i=Math.floor(q.x*width/100),j=Math.floor(q.y*height/100);
        if(i<0||j<0||i>=width||j>=height)return 255;
        const c=pixels[j*width+i];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const trace=(x:number,y:number,u:number,v:number)=>{
        let n=0;
        for(let i=0;i<20;i++)if(ink(x+(u-x)*i/19,y+(v-y)*i/19)<165)n++;
        return n/20;
      };
      const near=[-1,-.5,0,.5,1];
      const upright=(x:number,y:number,b:number)=>Math.max(...near.map(d=>trace(x+d,y,x+d,b)));
      const across=(y:number,x:number,r:number)=>Math.max(...near.map(d=>trace(x,y+d,r,y+d)));
      // A detached return is only a casing when a second leaf, the
      // enclosure and the unfilled part of the cavity also exist.
      const shaft=cheek.l<44&&bottom.r<58&&spans.some(q=>q.l>49&&q.r<54&&q.t<-37&&q.b>0);
      if(!shaft&&!(cheek.l>44&&bottom.r>65))continue;
      const Y=ds[d].t+(shaft?11.6:11),U=ds[s].t,K=ds[d].t;
      const face=shaft?5.6:3.2,out=shaft?-5.6:-4.4,back=shaft?.8:.7;
      const inner=shaft?40.2:44.7,outer=shaft?53.3:49.7,side=outer-5;
      const end=Y+9.85,baseY=Y+14.85,entry=K+1.4,partition=K-1.4;
      const first=Y-6.5,last=Y+6.5;
      if(upright(back-.6,U+3,K-3)<.7||upright(out+.5,U+3,K-3)<.65||
         across(K,7,21)<.72||across(end+.6,10,inner-1)<.7||
         upright(inner+1,entry+1,end-1)<.72||upright(.1,first+1,last-1)<.76)continue;
      if(shaft&&(upright(outer-1,entry+1,end)<.65||across(K,41,49)<.65||
         ink(47,Y+8)<173||ink(47,Y+10)<173))continue;
      const topStop=shaft?U+11.4:K-6,bottomStop=shaft?K-14:U+11;
      const start=Math.min(topStop,bottomStop),stop=Math.max(topStop,bottomStop),mid=(outer+side)/2;
      if(upright(mid-2,start-7,start-1)<.55||upright(mid-2,stop+1,stop+6)<.55||
        Math.min(...[-2.65,-2,-1,1,2,2.65].map(d=>trace(mid+d,start+2,mid+d,stop-2)))>.78)continue;
      const occupied=[...slidingAccess,...base.passages??[],...base.sliders??[],...base.panelTracks??[],
        ...doors.filter((_,i)=>i!==d&&i!==s),...openings.filter((_,i)=>i!==index)].map(limits);
      if(occupied.some(q=>q.r>out&&q.l<outer&&q.t<baseY-.2&&q.b>U+1))continue;
      if(serviceVoids.some(q=>q.length===4&&q.every(r=>Math.abs(local(r).x)<7&&local(r).y<K+1&&local(r).y>U-1)))continue;
      const newWalls:typeof walls=[];
      const vertical=(l:number,r:number,t:number,b:number)=>newWalls.push(line((l+r)/2,t,(l+r)/2,b,r-l));
      const horizontal=(l:number,r:number,t:number,b:number)=>newWalls.push(line(l,(t+b)/2,r,(t+b)/2,b-t));
      const edge=limits(next).b;
      // Retire only the parallel traces in this stack. Preserve the
      // exterior beyond the measured breaks, including the next light.
      walls=walls.filter((w,i)=>{
        const q=spans[i];
        if(q.l>-7&&q.r<3&&q.r-q.l<1&&q.b>edge+.2&&q.t<baseY-.1){
          if(q.b>baseY+2){
            if(shaft)vertical(out,1.8,baseY,q.b);
            else newWalls.push({...w,a:p(q.l,baseY),b:p(q.l,q.b)});
          }
          return false;
        }
        if(q.l>39&&q.r<55&&q.r-q.l<5&&q.t>U-2&&q.b<baseY+2&&q.b>U)return false;
        if(!shaft&&q.l>42&&q.r<50&&q.t<U&&q.t>edge-8&&q.b>K-6&&q.b<K+1)return false;
        if(q.b-q.t<1.6&&q.l>-7&&q.r<56&&(Math.abs(q.t-K)<2||Math.abs(q.t-U)<2||Math.abs(q.t-bottom.t)<1.2))return false;
        if(!shaft&&q.b-q.t<2&&Math.abs(q.b-U)<3&&q.l>38&&q.l<42&&q.r>outer){
          newWalls.push(line(outer,U,q.r,U,2.7));return false;
        }
        if(!shaft&&Math.abs(q.t-bottom.t)<.5&&q.b-q.t<1&&q.r>65&&q.l<1){
          newWalls.push(line(outer,bottom.t,q.r,bottom.t,2));return false;
        }
        return true;
      });
      // Behind the vanity two slim leaves enclose the service strip.
      // The deep WC reveal occupies the complete wall thickness. Nothing
      // spans the glazing and both jambs end on the same pair of faces.
      vertical(out,out+1.55,edge,partition);
      vertical(back-1.55,back,edge,partition);
      horizontal(out,back,edge,edge+1.3);
      serviceVoids.push(rect(out+.7,edge+.6,back-.7,partition));
      vertical(out,face,partition,first);
      vertical(out,face,last,baseY);
      openings[index]={casement:true,deepReveal:true,a:p((out+face)/2,first),b:p((out+face)/2,last)};
      horizontal(face,outer,end,baseY);
      // The two aligned door openings use one jamb grid, even when the
      // line detector shortens one of the leaves.
      const left=ds[d].r,right=left-15.15;
      const doorPair=(i:number,y:number,x:number,r:number)=>{
        horizontal(x,right,y-1.4,y+1.4);
        horizontal(left,r,y-1.4,y+1.4);
        doors[i]=line(left,y,right,y,2.8);
      };
      doorPair(d,K,face,outer);
      doorPair(s,U,back,outer);
      if(shaft){
        vertical(inner,inner+2.8,entry,end);
        vertical(outer-2,outer,entry,end);
        serviceVoids.push(rect(inner+1.4,entry,outer-1,end));
        // A filled, rotated square within the unlabelled box is
        // structural evidence. Do not copy it to a mirrored plain wall.
        const center=(inner+outer)/2,axis=Y-2;
        if([-2,0,2].every(x=>[-2,0,2].every(y=>ink(center+x,axis+y)<171))){
          const dx=1.03,dy=4.81;
          posts.push({a:p(center+dx,axis-dy),b:p(center-dx,axis+dy),square:true});
        }
      }else vertical(inner,outer,entry,end);
      vertical(side,outer,U+1.4,start);
      vertical(side,outer,stop,partition);
      const gap={a:p(mid,start),b:p(mid,stop)};
      slidingAccess.push(gap);thresholds.push(gap);
      // Both fixtures touch the same measured faces in plan and orbit.
      const rear=face-.0125*14.5;
      fittings[wc]={...fittings[wc],ring:[p(rear,Y+4.05),p(rear,Y-4.05),p(rear+14.5,Y-4.05),p(rear+14.5,Y+4.05)]};
      fittings[vanity]={...fittings[vanity],ring:[p(back,partition),p(back,U+1.4),p(back+13.2,U+1.4),p(back+13.2,partition)]};
      bathInsets.push(rect(back,U,mid,K),rect(face,K,inner+1,end+1));
      if(shaft){
        // Extend the hall finish up to the two door jambs only if the
        // opposing wall confirms the width and length of this corridor.
        const hall=spans.find(q=>q.l>75&&q.r<79&&q.t<U-36&&q.b>K-18&&q.b<K-8);
        const limit=hall&&spans.find(q=>Math.abs(q.l-hall.l)<.6&&q.r-q.l<.5&&Math.abs(q.b-hall.t)<1&&q.t>U-53&&q.t<U-45);
        bedroomInsets.push(rect(mid,limit?limit.t:U,hall?hall.l:76,baseY+3),rect(0,baseY-1,mid,baseY+5));
      }
      if(!shaft){
        vertical(side,outer,edge,U-1.35);
        bathInsets.push(rect(back,edge,mid,U));
      }
      walls.push(...newWalls);
      // A raster boundary can turn inwards at the glazed opening. Lock
      // only that run to the printed outer edge, leaving the cut intact.
      footprints=footprints.map(ring=>{
        const matches=ring.map(local).map(q=>q.x>=out-3&&q.x<1.5&&q.y>=edge&&q.y<=baseY);
        const first=matches.indexOf(true),last=matches.lastIndexOf(true);
        if(first<=0||last>=ring.length-1||last-first<3||!matches.slice(first,last+1).every(Boolean))return ring;
        const start=local(ring[first]),stop=local(ring[last]);
        if(Math.abs(stop.y-start.y)<baseY-edge-10)return ring;
        return [...ring.slice(0,first),p(out,start.y),p(out,stop.y),...ring.slice(last+1)];
      });
      changed=true;
    }
  }
  return changed?{...base,structuralWalls:walls,openings,doors,posts,footprints,serviceVoids,slidingAccess,thresholds,bathInsets,bedroomInsets,fittings}:base;
}
