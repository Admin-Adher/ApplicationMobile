import type {GuestMark,VolumeLevel} from './volume-geometry';
import type {Bay,RowSpace} from './volume-guest-row';

const {min,max,abs,round,cos,sin,PI}=Math;

// Require both the surrounding architecture and local line evidence.
// Unlabelled outlines stay graphic, with no assigned product or function.
export function guestSymbols(space:RowSpace,n:VolumeLevel,bays:Bay[],sanitary:boolean,out:VolumeLevel){
  const {P,X,Y,box,rect,span,ink}=space;
  const marks:GuestMark[]=[],fittings=[...n.fittings??[]];
  const walls=n.structuralWalls!.map(span),doors=[...n.doors??[],...n.passages??[]].map(span);
  const mark=(kind:GuestMark['kind'],l:number,t:number,r:number,b:number)=>{
    if(r>l&&b>t&&marks.length<120&&[P(l,t),P(r,b)].every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))
      marks.push({kind,ring:rect(l,t,r,b)});
  };
  function line(x:number,y:number,u:number,v:number,limit=220){
    let count=0;
    for(let i=0;i<12;i++){
      const a=x+(u-x)*(i+.5)/12,b=y+(v-y)*(i+.5)/12;
      if(ink(a,b,limit))count++;
    }
    return count;
  }
  const twin=(bay:Bay)=>{
    if(bay.beds.length!==2)return;
    const [a,b]=bay.beds.slice().sort((u,v)=>u.y-v.y);
    const gap=b.t-a.b;
    if(gap<18||gap>32||abs(a.l-b.l)>3||abs(a.r-b.r)>3)return;
    const stand=n.nightstands?.map(box).find(q=>q.y>a.b&&q.y<b.t&&q.x>a.l&&q.x<a.r);
    if(!stand)return;
    const sign=stand.x<a.x?1:-1,start=sign>0?stand.r:stand.l;
    const x=(d:number)=>start+sign*d;
    // The thin rectangle has two long strokes AND a closed far end.
    // The edges of either mattress alone cannot complete it.
    const ys:number[]=[];
    for(let y=round(a.b)+3;y<b.t-2;y++)if(line(x(2),y+.5,x(a.w*.51),y+.5,237)>=10)ys.push(y+.5);
    const t=ys[0],end=ys.find(y=>y-t>gap*.48)??0;
    if(!(end-t>gap*.43&&end-t<gap*.8))return;
    for(let i=round(a.w*.48);i<a.w*.86;i++){
      const u=Math.floor(x(i))+.5;
      if(line(u,t,u,end,239)<9||line(x(i/2),t+2,x(i/2),end-2,220)>3)continue;
      mark('outline',min(start,u),t,max(start,u),end);break;
    }
  };
  function shower(wall:number,y:number,sign:number,width:number,room:string){
    if(fittings.length>=320||fittings.some(f=>f.kind==='shower'&&abs(box(f.ring).x-wall)<width&&abs(box(f.ring).y-y)<width))return;
    const x=wall+sign*3.1,d=width*.21;
    const ring=[P(x,y-d),P(x,y+d),P(x+sign*d*2,y+d),P(x+sign*d*2,y-d)];
    if(ring.every(p=>p.x>0&&p.x<100&&p.y>0&&p.y<100))fittings.push({kind:'shower',room,ring});
  }
  for(const bay of bays){
    twin(bay);
    const {side,hall,glass}=bay;
    const wardrobe=n.wardrobes?.map(box).find(q=>q.x>glass.l-3&&q.x<glass.r+3&&abs(q.b-hall.y)<glass.w*.3&&q.h>glass.w*.8);
    if(wardrobe&&wardrobe.w>10&&wardrobe.w<22){
      const a=wardrobe;
      const front=doors.find(s=>s.h<.5&&abs(s.x-hall.x)<5&&s.y<a.t);
      if(front&&a.t-front.y>16&&a.t-front.y<30){
        const d=a.w*.78;
        if(line(a.x-d/2,a.t-2,a.x+d/2,a.t-2)>=9&&line(a.x,a.t-2,a.x,a.t-d)>=8)
          mark('block',a.x-d/2,a.t-d-1,a.x+d/2,a.t-1);
      }
    }
    if(!sanitary)continue;
    const sign=side.x<hall.x?-1:1;
    const wc=n.toilets?.map(box).find(a=>a.x>glass.l&&a.x<glass.r&&a.y<hall.y&&a.y>hall.y-1.6*glass.w);
    const tub=n.baths?.map(box).find(a=>a.x>glass.l&&a.x<glass.r&&a.y<hall.y&&a.y>hall.y-1.6*glass.w);
    if(!wc||!tub)continue;
    const room=n.rooms.find(a=>X(a)>glass.l&&X(a)<glass.r&&Y(a)>hall.y&&Y(a)<glass.y)?.id??'';
    const entry=doors.filter(s=>s.h<.5&&s.w>10&&s.w<20&&s.x>glass.l&&s.x<glass.r&&
      s.y<hall.y&&s.y>side.b&&sign*(s.x-side.x)>0).sort((a,b)=>abs(a.x-side.x)-abs(b.x-side.x));
    if(entry.length===2&&wc.y>entry[1].y&&abs(entry[0].y-entry[1].y)<2&&abs(entry[1].x-wc.x)<14){
      const edge=entry[0];
      const divider=walls.find(s=>s.w<.4&&abs(s.t-edge.y)<2&&s.h>18&&s.h<40&&
        sign*(s.x-edge.x)>4&&sign*(s.x-entry[1].x)<0);
      if(!divider)continue;
      const w=abs(divider.x-side.x);
      if(w<21||w>40)continue;
      // Look for a short wall fitting protruding into the compartment,
      // separated from the door swing and the back of the stall.
      const depth=(j:number)=>{
        let score=0;
        for(let i=2;i<8;i++)if(ink(side.x+sign*i,edge.y+j,180))score++;
        return score;
      };
      const back=walls.filter(s=>s.h<.4&&s.y>edge.y+17&&s.y<=divider.b+1&&s.l<=edge.l&&s.r>=edge.r).sort((a,b)=>a.y-b.y)[0];
      const mid=round(((back?.y??divider.b)-edge.y)/2);
      let peak=0,at=0;
      for(let j=mid-3;j<=mid+3;j++){
        const score=min(depth(j),depth(j+1))-max(depth(j-5),depth(j+6));
        if(score>peak){peak=score;at=edge.y+j+.5;}
      }
      if(peak>0)shower(side.x,at,sign,w,room);
    }else if(wc.y<side.t&&tub.h>tub.w*1.6&&tub.t>side.b){
      const slide=n.slidingAccess?.map(span).find(s=>s.h<1&&abs(s.y-tub.t)<7&&s.x>glass.l&&s.x<glass.r);
      const far=bay.walls.find(s=>sign*(s.x-side.x)>glass.w*.4);
      if(!slide||!far||sign*(slide.x-tub.x)<tub.w/2)continue;
      const near=side.x+sign*3.6,back=far.x-sign*6;
      const bar=(x:number,y:number,u:number,v:number)=>{
        if(line(x,y,u,v,225)<7)return;
        mark('support',min(x,u)-.7,min(y,v)-.7,max(x,u)+.7,max(y,v)+.7);
      };
      bar(near,wc.t+2,near,min(side.t-3,wc.b+7));
      bar(wc.x-sign*9,wc.t+1,wc.x+sign*9,wc.t+1);
      bar(near,tub.t+5,near,tub.b-4);
      bar(back,tub.t+4,back,tub.b-4);
      if(line(back,tub.t+5,back,tub.b-5,226)>6)shower(far.x-sign*3,tub.y,-sign,tub.w*1.35,room);
    }
  }
  // An enclosed service bay next to a stair has cabinetry opposite a
  // small crossed square. Search for both diagonals inside the frame.
  for(const q of n.serviceCabinets??[]){
    const a=box(q);
    const window=n.openings?.map(span).find(s=>s.h<1&&s.l<a.l&&s.r>a.x&&a.t-s.y>3&&a.t-s.y<12);
    if(!window||!n.serviceSinks?.some(s=>abs(box(s).x-a.x)<6&&box(s).y>a.b))continue;
    const x=window.l,y=round(a.t)-.5,d=round(a.h*.76);
    if(d>8&&d<18&&line(x,y,x+d,y+d,237)>7&&line(x,y+d,x+d,y,237)>7)
      mark('cross',x,y,x+d,y+d);
  }
  const extras:NonNullable<VolumeLevel['structuralWalls']>=[];
  for(const stair of n.stairs??[]){
    const a=box(stair);
    const edge=walls.find(s=>s.w<.5&&s.x<a.l-5&&s.x>a.l-16&&s.t>a.t&&s.b>a.b&&s.b<a.b+32);
    if(!edge)continue;
    const end=walls.find(s=>s.h<.5&&abs(s.y-edge.b)<1&&abs(s.l-edge.x)<1&&s.r>a.l-5&&s.r<a.l);
    if(!end||!doors.some(s=>abs(s.x-edge.x)<2&&abs(s.b-edge.t)<1)||
      !n.thresholds?.some(s=>abs(X(s.a)-edge.x)<1&&min(Y(s.a),Y(s.b))>=edge.b-.1))continue;
    if(!walls.some(s=>s.w<.5&&abs(s.x-end.r)<2&&s.y>edge.t&&s.y<edge.b)&&
      [-1,0,1].some(dx=>line(end.r+dx,edge.t,end.r+dx,end.y,200)>9))
      extras.push({a:P(end.r,edge.t),b:P(end.r,end.y),widthPct:.075});
    const closet=n.wardrobes?.map(box).find(u=>u.l>a.r&&u.l<a.r+15&&u.b<a.t&&u.b>a.t-22);
    const head=walls.find(s=>s.h<1&&abs(s.y-a.t)<4&&s.l<a.l&&s.r>a.r);
    if(closet&&head&&abs(head.r-closet.r)<4&&line(closet.l+3,head.y+3,closet.l+3,head.y+19,244)>3)
      mark('block',closet.l,head.y+3,closet.r,head.y+23);
  }
  // Opposite the open side of a service annex, use the compartment
  // with a side door as the scale and origin for the paired circles.
  for(const d of doors.filter(s=>s.w<.5&&s.h>15&&s.h<26)){
    const pair=walls.filter(s=>s.h<.4&&s.w>1.8*d.h&&s.w<2.8*d.h&&abs(s.r-d.x)<2&&abs(s.y-d.y)<d.h*1.2);
    if(pair.length!==2||abs(pair[0].l-pair[1].l)>1)continue;
    const l=pair[0].l,t=min(...pair.map(a=>a.y)),b=max(...pair.map(a=>a.y)),r=(b-t)/5.2,x=l+r*1.68;
    const centers=[b-r*1.38,b-r*3.65];
    if(!centers.every(y=>{
      let count=0;
      for(let i=0;i<24;i++)if(ink(x+cos(i*PI/12)*r,y+sin(i*PI/12)*r,211))count++;
      return count>14&&!ink(x+r*.48,y);
    }))continue;
    for(const y of centers)mark('round',x-r,y-r,x+r,y+r);
    const door=doors.find(s=>s.h<.5&&s.l>l&&s.r>d.x&&s.y<t-2*d.h&&s.y>t-4*d.h);
    if(door){
      let last=0;
      for(let y=round(door.y+6);y<t-2.5*r;y++){
        if(y-last<5||line(x-r,y+.5,x+r,y+.5,225)<10||line(x-r,y+2.5,x+r,y+2.5,210)>4)continue;
        last=y;mark('shelf',x-r,y-.2,x+r,y+1);
      }
      const low=t-r*.7;
      if(line(x-r,low,d.x-3,low,239)>7)mark('outline',x-r,low-r*1.5,d.x-3,low);
    }
    const cut=walls.find(s=>s.h<1&&abs(s.l-l)<1&&s.r>d.x&&s.y>b+2*d.h&&s.y<b+3.3*d.h);
    if(!cut)continue;
    const left=l+(d.x-l)*.34,right=d.x+d.h*.9;
    for(let y=round(b+2);y<b+10;y++){
      if(line(left,y+.5,right,y+.5,243)<9)continue;
      const bottom=y+d.h*1.12;
      if([0,1,-1,2,-2].some(dy=>line(left,bottom+dy,right,bottom+dy,243)>8))
        mark('outline',left,y+.5,right,bottom);
      break;
    }
  }
  const complete=extras.length?{...out,structuralWalls:[...out.structuralWalls!,...extras]}:out;
  const backed=sanitary?serviceBacks(space,complete):complete;
  return {...backed,...(marks.length?{guestMarks:marks}:{}),...(fittings.length?{fittings}:{})};
}

// A lining behind a cistern is thinner than the dividing wall. Locate
// the two returns by their existing intersections, never by room name.
// Keep the measured pans and both transverse closures in place.
function serviceBacks(space:RowSpace,n:VolumeLevel):VolumeLevel{
  const {P,span,box,rect,ink,X}=space;
  if(!n.toilets?.length||!n.structuralWalls?.length||n.structuralWalls.length>480)return n;
  const walls=n.structuralWalls.map(span),v=walls.filter(w=>w.w<.25&&!w.s.widthPct);
  const gates=[...n.openings??[],...n.doors??[],...n.passages??[],...n.sideAccess??[],...n.halls??[]].map(span);
  const cores=[...n.serviceVoids??[]];
  const parts=new Map<typeof walls[number],typeof n.structuralWalls>();
  const pans=n.toilets.map(box).filter(q=>q.w>=10&&q.w<=16&&q.h>=6&&q.h<=10&&abs(X(q.q[0])-X(q.q[1]))<.3);
  for(const spine of v.filter(w=>w.h>75)){
    const sides=pans.flatMap(q=>{
      const back=X(q.q[0]),sign=Math.sign(q.x-back),gap=sign*(back-spine.x);
      if(gap<4.8||gap>10||q.y<spine.t+20||q.y>spine.b-20)return [];
      const faces=v.filter(w=>w.h>=22&&w.h<=33&&q.t>w.t+4&&q.b<w.b-2&&
        sign*(back-w.x)>.6&&sign*(back-w.x)<2.6);
      if(faces.length!==1)return [];
      const wall=faces[0],{t,b}=wall;
      if(![t,b].every(y=>walls.some(a=>a.h<.4&&abs(a.y-y)<1&&a.l<back&&a.r>back)))return [];
      if(gates.some(a=>a.r>min(back,spine.x)-1&&a.l<max(back,spine.x)+1&&a.b>t-.5&&a.t<b+.5))return [];
      const stroke=(x:number)=>[-.75,0,.75].some(dx=>[.12,.24,.31,.52,.7,.87].every(k=>ink(x+dx,t+k*(b-t))));
      if(!stroke(back))return [];
      return [{back,sign,wall,t,b,q,stroke}];
    });
    if(!sides.length||sides.length>2||parts.has(spine)||sides.some(s=>parts.has(s.wall)))continue;
    const [a,b]=sides;
    if(!b&&pans.some(q=>q!==a.q&&abs(q.y-a.q.y)<2&&abs(q.x-spine.x)<20))continue;
    if(b&&(a.sign===b.sign||abs(a.q.y-b.q.y)>1.5||abs(a.t-b.t)>1||abs(a.b-b.b)>2))continue;
    const center=b?(a.back+b.back)/2:spine.x;
    const half=b?abs(a.back-b.back)*.14:min(2,abs(a.back-center)*.32);
    if(abs(center-spine.x)>2.25||!a.stroke(center)||cores.length+sides.length>100)continue;
    const line=(x:number,t:number,b:number,width:number)=>({a:P(x,t),b:P(x,b),widthPct:width/20});
    if(b){
      // Only the enclosed portion is re-centred. Both ends meet an
      // existing cross wall. The long wall behind the beds is untouched.
      const bottom=min(a.b,b.b);
      parts.set(spine,[{a:P(spine.x,spine.t),b:P(spine.x,a.t)},line(center,a.t,bottom,2*half),
        {a:P(spine.x,bottom),b:P(spine.x,spine.b)}]);
    }
    for(const {wall,t,b:bottom,back,sign,q} of sides){
      const width=abs(back-center),thin=width*.18;
      const inset=min(width*.4,width-half-.9);
      const lo=max(t+2,q.y-q.h*.8),hi=min(bottom-1,q.y+q.h*.8);
      parts.set(wall,[line(back-sign*thin/2,t,bottom,thin),
        line(back-sign*(thin+inset)/2,lo,hi,inset-thin)]);
      cores.push(rect(min(center,back),t,max(center,back),bottom));
    }
  }
  return parts.size?{...n,serviceVoids:cores,guestWallView:walls.flatMap(w=>parts.get(w)??[w.s])}:n;
}
