import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// A pair of adjacent shower / WC doors with a window in the wash area.
// Work in a local frame (13 samples per clear window span). A return,
// two distinct shaft leaves, cabinet hatch and rear stops must be on paper.
export function wetBays(sheet:SheetPixels,base:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(base.purpose||!base.footprints?.length||!base.structuralWalls?.length||
    !base.doors?.length||!base.openings?.some(o=>o.casement)||pixels.length!==width*height||
    base.structuralWalls.length>1000||base.openings.length>100||base.doors.length>300)return base;
  const slidingAccess=[...base.slidingAccess??[]];
  let walls=base.structuralWalls.slice();
  const fittings=[...base.fittings??[]],serviceVoids=[...base.serviceVoids??[]],bathInsets:Point[][]=[...base.bathInsets??[]];
  const toPx=(p:Point)=>({x:p.x*width/100,y:p.y*height/100});
  for(const win of base.openings.filter(o=>o.casement)){
    const a=toPx(win.a),b=toPx(win.b),cx=(a.x+b.x)/2,cy=(a.y+b.y)/2;
    const dx=(b.x-a.x)/13,dy=(b.y-a.y)/13,k=dx*dx+dy*dy;
    if(!(k>.35&&k<6))continue;
    for(const sign of [1,-1])for(const side of [1,-1]){
      const local=(r:Point)=>{
        const t=toPx(r),x=t.x-cx,y=t.y-cy;
        return {x:side*(dy*x-dx*y)/k,y:sign*(dx*x+dy*y)/k};
      };
      const p=(x:number,y:number)=>({x:100*(cx+side*dy*x+sign*dx*y)/width,y:100*(cy-side*dx*x+sign*dy*y)/height});
      const line=(x:number,y:number,u:number,v:number,g=2)=>({a:p(x,y),b:p(u,v),widthPct:100*g*Math.sqrt(k)/width});
      const rect=(x:number,y:number,u:number,v:number)=>[p(x,y),p(u,y),p(u,v),p(x,v)];
      const limits=(w:{a:Point;b:Point})=>{
        const a=local(w.a),b=local(w.b);
        return {l:Math.min(a.x,b.x),r:Math.max(a.x,b.x),t:Math.min(a.y,b.y),b:Math.max(a.y,b.y)};
      };
      if(bathInsets.some(q=>q.every(r=>Math.abs(local(r).y)<33)&&q.some(r=>Math.abs(local(r).x)<4)))continue;
      const doors=base.doors.map(limits).filter(q=>q.t>7&&q.b<15&&q.b-q.t<1&&q.l>2&&q.r<58&&q.r-q.l>10&&q.r-q.l<19).sort((a,b)=>a.l-b.l);
      if(doors.length!==2)continue;
      const [d,e]=doors,Y=(d.t+e.t)/2;
      if(Math.abs(d.t-e.t)>.6||d.r>24||d.r<18||e.l<34||e.r<49)continue;
      const spans=walls.map(limits);
      const back=spans.find(q=>q.t>-34&&q.b<-19&&q.b-q.t<1&&q.l<4&&q.r>e.r);
      const cross=spans.find(q=>q.l>d.r-2&&q.l<e.l&&q.r<e.l+2&&Math.abs(q.t-Y)<1&&q.b-q.t<1);
      const straight=spans.find(q=>q.t>33&&q.b<51&&q.b-q.t<1&&q.l<e.l&&q.r>e.r);
      // A sloping false rear can carry the whole fixture group into
      // the lobby. Require the same skew on both stalls and the vanity.
      const tilted=straight?[]:spans.filter(q=>q.t>36&&q.t<45&&q.b-q.t>4&&q.b-q.t<10&&q.l<0&&q.l>-6&&q.r>e.r&&q.r<65);
      const rear=straight??(tilted.length===1?tilted[0]:undefined);
      if(!back||!cross||!rear)continue;
      const ink=(x:number,y:number)=>{
        const q=p(x,y),i=Math.floor(q.x*width/100),j=Math.floor(q.y*height/100);
        if(i<0||j<0||i>=width||j>=height)return 255;
        const c=pixels[j*width+i];return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
      };
      const count=(f:(i:number)=>boolean,n=20)=>{let hits=0;for(let i=0;i<n;i++)if(f(i))hits++;return hits/n;};
      const upright=(x:number)=>count(i=>ink(x,Y+3+i)<160);
      const h=(y:number,l:number,r:number)=>count(i=>ink(l+i*(r-l)/20,y)<165);
      const find=(l:number,r:number,f:(t:number)=>boolean)=>{
        for(let i=l;i<=r;i+=.5)if(f(i))return i;
        return NaN;
      };
      const left=find(d.r+1,27,x=>upright(x)>.78);
      const shaft=find(left+1,29,x=>upright(x)<.46);
      const face=find(e.r+1,61,x=>upright(x)>.76);
      const top=-find(18,30,y=>h(-y,5,55)>.82);
      const end=find(34,46,y=>h(y,5,23)>.78),toilet=find(34,46,y=>h(y,34,55)>.8);
      if(!Number.isFinite(left+shaft+face+top+end+toilet)||Math.abs(top-back.t)>10||
        Math.abs(toilet-rear.t)>9||Math.abs(end-toilet)>5||upright(2.5)<.65)continue;
      // Read the two strokes bounding the blank core, independently of
      // the thicker shower controls and the toilet symbol.
      const far=find(shaft+1,33,x=>upright(x)>.73);
      if(!(far>shaft&&far-left>=3&&far-left<=8&&face>54&&face<60))continue;
      const hatch=Math.max(...[8,9,10,11,12,13].map(t=>count(i=>ink(6+i*2.4,top+t)<238)));
      const wash=count(i=>ink(6+i*2.4,-3)<190);
      if(hatch<.28||wash>.45)continue;
      const L=left+1,T=far+1.5;
      const R=face+3,leaf=2.5;
      const last=Math.max(rear.t,end+1,toilet+1);
      const thickness=2*(R-face);
      const bottom=Math.max(end+2,toilet+2,rear.t+1);
      const returnLine=(x:number,r:number,y:number)=>line(x,(y+bottom)/2,r,(y+bottom)/2,bottom-y);
      const accesses=[...base.passages??[],...base.slidingAccess??[],...base.openings??[],...base.sliders??[],...base.doors];
      if(accesses.map(limits).some(q=>q.t<toilet-1&&q.b>Y+2&&q.l<R+3&&q.r>L-1))continue;
      const match=(kind:string,x:number,y:number)=>fittings.findIndex(f=>{
        if(f.kind!==kind||f.ring.length!==4)return false;
        const [a,,b]=f.ring.map(local);
        return Math.abs((a.x+b.x)/2-x)<9&&Math.abs((a.y+b.y)/2-y)<8;
      });
      const wc=match('wcBowl',40,Y+16),shower=match('shower',21,Y+16);
      let sink=match('vanitySingle',30,top+6);
      if(!straight){
        if(wc<0||shower<0||sink>=0||Math.abs(end-toilet)>1||Math.abs(toilet-rear.t)>3||
           Math.max(...[3,4,5,6,7,8,9].map(y=>count(i=>ink(24+i,top+y)<213,12)))<.6)continue;
        const skew=(rear.b-rear.t)/(rear.r-rear.l);
        const follows=(i:number,horizontal=false)=>{
          const q=fittings[i].ring.map(local),a=q[0],b=q[1];
          const dx=b.x-a.x,dy=b.y-a.y;
          return Math.abs((horizontal?dy/dx:-dx/dy)-skew)<.015;
        };
        if(!follows(wc)||!follows(shower))continue;
        const displaced=fittings.flatMap((f,i)=>{
          if(f.room||f.kind!=='vanitySingle'||f.ring.length!==4||!follows(i,true))return [];
          const q=f.ring.map(local);
          if(q[1].x-q[0].x<40||!q.every(p=>p.x>1&&p.x<60&&p.y>bottom+14&&p.y<bottom+45))return [];
          const support=(a:Point,b:Point)=>count(j=>ink(a.x+(b.x-a.x)*j/20,a.y+(b.y-a.y)*j/20)<190);
          return Math.max(support(q[0],q[1]),support(q[2],q[3]))<.6?[i]:[];
        });
        if(displaced.length!==1)continue;
        sink=displaced[0];
      }
      if([wc,shower,sink].some(i=>i<0)){
        // On unlabelled sheets also require the bowl outline, the head
        // symbol and a basin in the hatch before recovering any furniture.
        if(![wc,shower,sink].every(i=>i<0)||Math.max(...[10,11,12,13,14,15,16].map(t=>h(Y+t,33,43)))<.48||
          count(i=>ink(13+i%6,Y+15+Math.floor(i/6))<193,36)<.12||
          count(i=>ink(24+i%12,top+3+Math.floor(i/12))<213,84)<.1)continue;
      }
      const baseRear=walls[spans.indexOf(rear)];
      const add:typeof walls=[];
      // Clip only the traced stubs within this compartment. Keep long
      // shared walls beyond the joint and all four original door stops.
      walls=walls.filter(w=>{
        const q=limits(w);
        if(!straight){
          if(w===baseRear)return false;
          if(q.l>55&&q.r<65&&Math.abs(q.t-Y)<1&&q.b>bottom&&q.b<bottom+15&&
             Math.abs((q.r-q.l)/(q.b-q.t)-(rear.b-rear.t)/(rear.r-rear.l))<.015)return false;
        }
        if(q.l>20&&q.r<36&&Math.abs(q.t-Y)<2&&Math.abs(q.b-rear.t)<9)return false;
        if(q.l>-7&&q.r<10&&q.r-q.l>6&&q.t>Y+12&&q.t<last&&q.b>last+20&&
           spans.some(v=>v.l<0&&v.r-v.l<1&&v.t<q.t&&v.b>q.b-5)&&upright(-2.5)>.7)return false;
        // Do not retain both a diagonal Hough trace and the orthogonal
        // rear wall when the crossing strip below the shower is blank.
        if(q.l<0&&q.r>R+10&&q.t>=last-1&&q.b<last+9&&q.b-q.t>3&&
          spans.some(v=>v.r>R+10&&Math.abs(v.t-rear.t)<1&&v.b-v.t<1)&&
          Math.min(...[2,3,4].map(t=>h(end+t,5,23)))<.34)return false;
        if(q.l<20&&q.r>35&&q.r<R&&q.t>bottom+1&&q.t<bottom+7&&q.b-q.t<1&&
          Math.min(...[-1,-1.5,-2].map(d=>h(q.t+d,5,23)))<.34&&spans.some(v=>v.l>32&&v.l<q.r&&v.t<bottom&&v.b>q.t+15))return false;
        if(q.l<1&&q.r>20&&q.r<T&&Math.abs(q.t-end)<1&&q.b-q.t<1)return false;
        if(q.l>54&&q.r<65&&q.r-q.l<1&&q.t<last&&q.b>back.t){
          if(q.t<back.t-4)add.push(line(q.l,q.t,q.l,back.t));
          if(q.b>last+2)add.push(line(q.l,last,q.l,q.b));
          return false;
        }
        if(q.l>-4&&q.r<0&&q.r-q.l<1&&q.t<last&&q.b>back.t)
          {add.push(line(q.l,q.t,q.l,q.b));return false;}
        if(q.l>-1&&q.r<5&&q.r-q.l<1&&q.t<last&&q.b>back.t&&q.t>=back.t-1&&q.b<=last+1)return false;
        if(Math.abs(q.t-back.t)<.4&&q.b-q.t<1&&q.l<4&&q.r>e.r&&q.r<66)return false;
        if(Math.abs(q.t-rear.t)<.4&&q.b-q.t<1&&q.l<e.l&&q.r>e.r){
          if(q.r>R+4)add.push(line(R,rear.t,q.r,rear.t));
          return false;
        }
        if(q.l>33&&q.r<R-2&&q.t>toilet-3&&q.t<bottom&&q.b>bottom+14){
          add.push(line(q.l,(toilet+bottom)/2,q.l,q.b));return false;
        }
        if(q.t>Y-1&&q.b<Y+1&&q.l<d.l+.5&&q.r<d.l+.8)return false;
        if(q.t>Y-1&&q.b<Y+1&&q.l>e.r-.8&&q.r<66)return false;
        return true;
      });
      for(const [a,b] of [[back.t,-6.5],[6.5,bottom]]){
        add.push(line(leaf,a,leaf,b));
        if(!serviceVoids.some(q=>q.every(r=>Math.abs(local(r).x)<4)&&
          q.some(r=>Math.abs(local(r).y-(a<0?b:a))<.5)))serviceVoids.push(rect(-leaf,a,leaf,b));
      }
      const topFace=Math.max(top,back.t+1),topEdge=back.t-Math.min(4,topFace-back.t);
      // An interruption of the inner finish beside the wash counter
      // between two dark stops is an access. Leave swing unspecified.
      const recess=Math.max(...[-.55,0,.55].map(d=>count(i=>ink(face+d,-6+i*.7)>196)));
      const stop=Math.max(...[-.55,0,.55].map(d=>count(i=>ink(face+d,-17+i*.35)<182)));
      const gap=topFace+13;
      const access=recess>.64&&stop>.55&&Y-gap>14&&Y-gap<24;
      if(access){
        slidingAccess.push(line(R,gap,R,Y));
        add.push(line(R,back.t,R,gap,thickness),line(R,Y-1,R,bottom,thickness));
      }else add.push(line(R,back.t,R,bottom,thickness));
      add.push(line(-leaf-1,(topEdge+topFace)/2,R+thickness/2,(topEdge+topFace)/2,topFace-topEdge),
        line(leaf,Y,d.l,Y),line(e.r,Y,R,Y),
        line(L,Y,L,end+1),line(T,Y,T,Math.max(end,toilet)+1,2.5),
        returnLine(-leaf-1,T-1,end),returnLine(T-1,R,toilet));
      walls.push(...add);
      serviceVoids.push(rect(L,Y,T,end));
      bathInsets.push(rect(leaf,back.t,access?R+thickness/2:R,Y+.5),rect(leaf,Y-.5,L,end+1),rect(T,Y-.5,R,toilet+1));
      const set=(i:number,kind:'vanitySingle'|'shower'|'wcBowl',ring:Point[],floor?:Point[])=>{
        fittings[i<0?fittings.length:i]={kind,room:i<0?'':fittings[i].room,ring,...(floor?{showerFloor:floor}:{})};
      };
      const depth=Math.min(13,-top-7.5);
      set(sink,'vanitySingle',rect(leaf,topFace-.5,face,top+depth));
      const y=Y+15.5;
      set(wc,'wcBowl',[p(T+1.2,y-4.4),p(T+1.2,y+4.4),p(T+14,y+4.4),p(T+14,y-4.4)]);
      set(shower,'shower',[p(L-1,y+5),p(L-1,y-5),p(L-12,y-5),p(L-12,y+5)],
        [p(L,end+1),p(L,Y),p(leaf,Y),p(leaf,end+1)]);
    }
  }
  return bathInsets.length>(base.bathInsets?.length??0)?{...base,structuralWalls:walls,fittings,bathInsets,serviceVoids,slidingAccess}:base;
}
