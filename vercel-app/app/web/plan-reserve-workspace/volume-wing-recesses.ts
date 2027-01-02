import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {FixtureFinish} from './volume-fixture-finishes';

type Frame={P:(x:number,y:number)=>Point;local:(p:Point)=>Point;inside:(p:Point)=>boolean;
  ink:(x:number,y:number)=>boolean;scale:number};
type Wall={a:Point;b:Point;widthPct?:number};
const {abs,min,max}=Math;
const near=(x:number,y:number,d=1)=>abs(x-y)<d;

// Refine finish rectangles only in their original wing basis. Keep the
// slab continuous under closed linings and retain the shared texture grid.
export function wingRecesses(n:VolumeLevel,{P,local,inside,ink,scale}:Frame):VolumeLevel{
  if(!n.wingFloors||!n.guestWallView||!(scale>0&&scale<1)||n.rooms.some(r=>r.confirmed))return n;
  const box=(q:Point[])=>{
    const a=q.map(local),l=min(...a.map(p=>p.x)),r=max(...a.map(p=>p.x)),t=min(...a.map(p=>p.y)),b=max(...a.map(p=>p.y));
    return {q,l,t,r,b,w:r-l,h:b-t,x:(l+r)/2,y:(t+b)/2};
  };
  const rect=(l:number,t:number,r:number,b:number)=>[P(l,t),P(r,t),P(r,b),P(l,b)];
  const wing=n.wingFloors.find(w=>inside(box(w.outline)));
  if(!wing||!near(box(wing.outline).l,0,2)||!near(box(wing.outline).b,400,2))return n;
  const trace=(s:Wall)=>({...box([s.a,s.b]),s});
  const walls=n.guestWallView.map(trace).filter(inside),v=walls.filter(z=>z.w<.4),h=walls.filter(z=>z.h<.4);
  const doors=(n.doors??[]).map(trace).filter(inside),posts=(n.posts??[]).map(trace).filter(inside);
  const tracks=(n.panelTracks??[]).map(trace).filter(inside);
  const cuts=[...doors,...tracks,...[...n.passages??[],...n.openings??[],...n.suiteAccess??[],
    ...n.slidingAccess??[],...n.sliders??[]].map(trace)];
  const clear=(l:number,t:number,r:number,b:number)=>!cuts.some(z=>
    z.r>l+.5&&z.l<r-.5&&z.b>t+.5&&z.t<b-.5);
  const added:Wall[]=[],trim=new Map<Wall,Wall>(),backs=new Map<Point[],Point[]>();
  const span=(l:number,t:number,r:number,b:number,width=2.5)=>({a:P(l,t),b:P(r,b),widthPct:width*scale});
  const insert=(...lines:Wall[])=>{
    for(const s of lines){
      const a=trace(s),g=s.widthPct!/(2*scale);
      if(!inside(a)||!clear(a.l-g,a.t-g,a.r+g,a.b+g)||
        (a.w<.4?v:h).some(z=>a.w<.4?near(z.x,a.x,2)&&min(z.b,a.b)-max(z.t,a.t)>2:
          near(z.y,a.y,2)&&min(z.r,a.r)-max(z.l,a.l)>2))return false;
    }
    added.push(...lines);
    return true;
  };
  const coverage=(vertical:boolean,k:number,start:number,end:number)=>{
    let hits=0;
    for(let i=0;i<32;i++){
      const s=start+(end-start)*(i+.5)/32;
      if(vertical?ink(k,s):ink(s,k))hits++;
    }
    return hits;
  };
  // Search from the clear side toward the enclosing wall. Require a
  // continuous face and empty space in front of it, even on a dense scan.
  const face=(vertical:boolean,edge:number,dir:number,start:number,end:number,far=11,close=4)=>{
    if(coverage(vertical,edge+dir*(far+2),start,end)>13)return;
    for(let d=far;d>=close;d-=.25){
      const p=edge+dir*d;
      if(coverage(vertical,p,start,end)>=27)return p-dir;
    }
  };
  const patches:FixtureFinish[]=[];
  for(const f of wing.patches){
    const a=box(f.points),{l,t,r,b,w,h:depth}=a;
    const add=(left:number,top:number,right:number,bottom:number,finish=f.finish)=>{
      if(right-left>.05&&bottom-top>.05)patches.push({...f,finish,points:rect(left,top,right,bottom)});
    };
    if(!f.printed||!f.localGrid||f.points.length!==4||!inside(a)||f.points.some(p=>{
      const q=local(p);return !near(q.x,l,.1)&&!near(q.x,r,.1)||!near(q.y,t,.1)&&!near(q.y,b,.1);
    })){patches.push(f);continue;}

    // A transverse wall behind a glazed bay isolates a pier and a short
    // projecting pocket. Neither should inherit the adjacent finish.
    if(f.finish==='living'){
      const cross=h.find(z=>near(z.l,l)&&near(z.r,r)&&z.y>t+30&&z.y<b-10&&z.y>b-25);
      if(cross&&tracks.some(z=>near(z.y,t)&&z.l<l+1&&near(z.r,r))&&
        posts.some(z=>z.x>l&&z.x<r&&z.y>cross.y&&z.y<b)&&clear(l,cross.y,r,b)&&
        [l,r].every(x=>v.some(z=>near(z.x,x)&&z.t<t+1&&near(z.b,b)))&&
        h.some(z=>near(z.y,b)&&z.l>l&&z.l<r&&z.r>=r-1)){
        add(l,t,r,cross.y);continue;
      }
      const toe=h.find(z=>near(z.l,l)&&near(z.y,b)&&z.w>7&&z.w<20&&z.r<r-10);
      if(toe&&depth<16&&[l,toe.r].every(x=>v.some(z=>near(z.x,x)&&near(z.t,t)&&z.b>b-.5))&&
        h.some(z=>z.l<l&&z.r>toe.r&&z.y<t-10&&z.y>t-25&&posts.some(p=>p.x>toe.r&&p.x<z.r&&p.y>z.y&&p.y<t))&&
        clear(l,t,toe.r,b)){add(toe.r,t,r,b);continue;}
      // Closed pocket adjoining a wardrobe, with four uninterrupted sides.
      if(w>20&&w<50&&depth>12&&depth<30&&clear(l-1,t-1,r+1,b+1)&&
        [l,r].every(x=>v.some(z=>near(z.x,x,1.5)&&z.t<t+1&&z.b>b-1))&&
        [t,b].every(y=>h.some(z=>near(z.y,y)&&z.l<l+1.5&&z.r>r-1))&&
        n.wardrobes?.some(q=>{const c=box(q);return near(c.l,r,3)&&near(c.b,b,3);}))continue;

      // Inset landing between a flight and the bath. Follow both printed
      // returns, never the oblique edges of the flight itself.
      const side=v.find(z=>near(z.x,r,3)&&z.t<t+.5&&z.b>b);
      if(side&&w>48&&w<85&&depth>35&&depth<65&&doors.some(z=>near(z.y,t)&&z.l>l+5&&z.r<r-10)&&
        n.stairs?.some(q=>{const s=box(q);return s.l>l&&s.r<r&&s.b<t&&s.b>t-65;})&&
        v.some(z=>near(z.x,l)&&near(z.b,b))&&h.some(z=>near(z.y,b)&&z.l<l&&z.r>r-22&&z.r<r-8)){
        const x=face(true,side.x,-1,t+3,b-10),y=face(false,b,-1,l+6,r-12);
        if(x&&y&&insert(span(x+1,t,x+1,y+1,4.5),span(l,y+1,x+1,y+1,4.5))){add(l,t,x+1,y+1);continue;}
      }

      // Recess opening sideways off a hall. Trace the stepped lining
      // around the pier without extending across the clear door width.
      const door=doors.find(z=>z.w<.4&&z.x>l+25&&z.x<r-50&&z.x>r-85&&z.t>t+14&&z.t<t+23&&near(z.b,b,7));
      const pier=door&&posts.find(z=>z.x>door.x&&z.x<door.x+13&&z.y>t&&z.y<door.t);
      if(door&&pier&&side&&t<4&&near(side.t,t)&&h.some(z=>near(z.y,b)&&near(z.l,door.x)&&near(z.r,r))&&
        h.some(z=>near(z.y,t)&&z.l<door.x&&z.r>=r-1)){
        const x=face(true,side.x,-1,t+12,b-6),y=face(false,t,1,pier.r+8,r-12);
        const j=face(true,pier.r,1,t+9,door.t-2,8,2),k=face(false,door.t-8,1,pier.x,pier.r,12,5);
        if(x&&y&&j&&k&&k<=door.t&&k-y>5&&insert(span(j,y-1.8,x+1,y-1.8,6),span(x+1,y-1.8,x+1,b,4.5),span(j,y-1.8,j,k),span(door.x,k,j,k))){
          add(l,t,door.x,b);add(j,y,x,k);add(door.x,k,x,b);continue;
        }
      }
    }

    // A small residual finish outside a stepped bath jamb ends behind
    // the slider frame. Do not paint over the service strip.
    if(f.finish==='living'&&w<12&&depth<14&&v.some(z=>near(z.x,l)&&near(z.t,t,3)&&near(z.b,b))&&
      h.some(z=>near(z.y,t,3)&&near(z.r,l))&&n.sliders?.some(s=>{
        const z=trace(s);return near(z.r,l,2)&&near(z.y,b,4);
      })&&wing.patches.some(q=>q.finish==='bath'&&near(box(q.points).r,l)&&near(box(q.points).t,t)))continue;

    // Locate the backing between two wardrobe cheeks. Retain the
    // cabinet front and move only the back to the printed inner face.
    if(f.finish==='bedroom'&&depth>15&&depth<27){
      const c=(n.wardrobes??[]).map(box).find(z=>z.w>28&&z.w<45&&z.l>l-1&&z.r<r+1&&near(z.b,b,3)&&near(z.t,t,4));
      const left=c&&v.find(z=>near(z.x,c.l,2)&&near(z.t,t)&&near(z.b,b,2));
      const right=c&&v.find(z=>near(z.x,c.r,2)&&near(z.t,t)&&near(z.b,b,2));
      if(c&&left&&right&&h.some(z=>near(z.y,t)&&z.l<left.x+1&&z.r>right.x-1)&&
        ![left,right].some(z=>z.x<l-.2||z.x>r+.2)){
        const y=face(false,t,1,c.l+2,c.r-2,9,5);
        if(y&&c.b-y>12&&y>c.t+1&&insert(span(left.x,y-2,right.x,y-2,4))){
          backs.set(c.q,rect(c.l,y,c.r,c.b));
          add(l,t,left.x,b);add(left.x,y-2,right.x,b);add(right.x,t,r,b);continue;
        }
      }
    }

    // One shallow cabinet beside a through entrance does not turn the
    // entrance into a walk-in closet. A pair of facing wardrobes does.
    if(f.finish==='closet'&&w>60&&depth<60&&doors.some(z=>near(z.x,r)&&z.t>t&&z.b<b)&&
      tracks.some(z=>near(z.y,b)&&z.l>l&&z.r<r)&&n.suiteAccess?.some(s=>{
        const z=trace(s);return z.l>r&&z.l<r+35&&near(z.t,t)&&near(z.b,b);
      })){
      const storage=(n.wardrobes??[]).map(box).filter(z=>z.x>l&&z.x<r&&z.y>t&&z.y<b);
      if(storage.length===1&&storage[0].r<l+w*.4){
        // Clip the two stub ends on the opposite side of the partition.
        // Leave the door ends and the measured wall traces untouched.
        const west=v.find(z=>near(z.x,l)&&z.t<t&&near(z.b,b));
        const lintel=h.find(z=>near(z.y,t)&&z.l<l-3&&z.l>l-7&&z.r>l&&z.r<r);
        const stub=v.find(z=>near(z.x,r)&&z.t<t-3&&z.t>t-7&&doors.some(d=>near(d.x,r)&&near(d.t,z.b)));
        if(west&&lintel&&stub&&h.some(z=>near(z.y,t)&&z.l<r&&z.r>r)&&
          coverage(false,t,west.x,lintel.r)>26&&coverage(true,stub.x,t,stub.b)>24){
          trim.set(lintel.s,{...lintel.s,a:P(west.x,t),b:P(lintel.r,t)});
          trim.set(stub.s,{...stub.s,a:P(stub.x,t),b:P(stub.x,stub.b)});
        }
        add(l,t,r,b,'living');continue;
      }
    }
    // Return at the end of built-in casework below an enclosed pier.
    if(f.finish==='bedroom'&&w>100&&depth>40&&depth<65){
      const c=(n.bayCabinets??[]).map(box).find(z=>near(z.l,l,4)&&z.t>t+12&&z.t<t+24&&near(z.b,b,7));
      const cap=c&&h.find(z=>near(z.l,c.l)&&near(z.r,c.r)&&near(z.y,c.t,3));
      const jamb=c&&v.find(z=>near(z.x,c.l)&&near(z.t,t,3)&&z.b>b);
      if(c&&cap&&jamb&&posts.some(z=>z.x>l&&z.x<c.r&&z.y>t&&z.y<cap.y)&&
        v.some(z=>near(z.x,c.r,2)&&near(z.t,t,2)&&near(z.b,cap.y,2))&&clear(l,t,c.r,cap.y)){
        add(c.r,t,r,cap.y);add(l,cap.y,r,b);
        const y=face(false,c.b,1,c.l+5,c.r-2,5.5,2);
        if(y&&y<b+2)insert(span(jamb.x,y-1,c.r,y-1,5));
        continue;
      }
    }
    patches.push(f);
  }
  if(!patches.length||patches.length>120||!added.length&&patches.length===wing.patches.length&&
    patches.every((p,i)=>p===wing.patches[i]))return n;
  return {...n,guestWallView:[...n.guestWallView.map(s=>trim.get(s)??s),...added],
    ...(backs.size?{wardrobes:n.wardrobes?.map(q=>backs.get(q)??q)}:{}),
    wingFloors:n.wingFloors.map(z=>z===wing?{...z,patches}:z)};
}
