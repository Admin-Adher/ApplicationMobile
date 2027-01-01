import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';
type Point=WallTrace['a'];
type Candidate={door:WallTrace;quality:number};
const arc=Array.from({length:18},(_,i)=>{const a=(i+1)*Math.PI/38;return [Math.cos(a),Math.sin(a)]});
const valid=(p:Point)=>p.x>0&&p.x<100&&p.y>0&&p.y<100;
export function suiteDoors(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  const {structuralWalls:original,doors=[],beds,footprints:rings}=level;
  if(level.purpose||!original?.length||original.length>500||!beds||beds.length<3||beds.length>80||
    !rings?.length||rings.length>60||doors.length>48||Math.min(w,h)<600||Math.max(w,h)>2400||
    w*h!==pixels.length||!Number.isInteger(w)||!Number.isInteger(h))return level;
  const fixed=[...doors,...level.sliders??[],...level.openings??[],...level.slidingAccess??[],...level.thresholds??[],...level.passages??[],...level.jambs??[],
    ...level.swingPairs??[],...level.suiteAccess??[],...level.sideAccess??[],...level.rails??[],...level.panelTracks??[]];
  const objects=[...beds,...level.stairs??[],...level.baths??[],...level.toilets??[],...level.bidets??[],
    ...level.basins??[],...level.wardrobes??[],...level.fittings?.map(q=>q.ring)??[]];
  if(fixed.length>480||[...fixed,...original].some(q=>!valid(q.a)||!valid(q.b))||
    objects.length>480||objects.some(r=>r.length!==4||!r.every(valid))||
    rings.some(r=>r.length<3||!r.every(valid))||rings.reduce((n,r)=>n+r.length,0)>4096)return level;
  const dist=(a:Point,b:Point)=>Math.hypot((a.x-b.x)*w/100,(a.y-b.y)*h/100);
  const lens=beds.map(q=>dist(q[0],q[3])).sort((a,b)=>a-b),mid=lens[Math.floor(lens.length/2)];
  if(mid<33||mid>58||lens.filter(v=>Math.abs(v-mid)<mid*.11).length<beds.length*.75)return level;
  const unit=mid/43;
  const hits:Candidate[]=[];
  let budget=18000;
  // Work in the frame of the actual wall. A leaf and its quarter-circle
  // have to agree, with solid jambs on both ends and light on both sides.
  let attempts=0;
  for(const line of original){
    const L=dist(line.a,line.b)/unit;
    if(L<14||L>165)continue;
    budget-=L;
    if(budget<0)return level;
    const c=(line.b.x-line.a.x)*w/100/L,s=(line.b.y-line.a.y)*h/100/L;
    const px=line.a.x*w/100,py=line.a.y*h/100;
    const point=(x:number,y:number)=>({x:(px+c*x-s*y)*100/w,y:(py+c*y+s*x)*100/h});
    const stride=Math.ceil(L)+66,tones=new Uint8Array(stride*67);
    for(let y=-33;y<=33;y++)for(let x=-32;x<stride-32;x++){
      const u=Math.floor(px+c*x-s*y),v=Math.floor(py+c*y+s*x);
      if(u>=0&&u<w&&v>=0&&v<h){
        const p=pixels[u+w*v];
        tones[(y+33)*stride+x+32]=255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
      }
    }
    const ink=(x:number,y:number)=>tones[(y+33)*stride+x+32];
    for(const dy of [-1,1])for(let u=-24;u<L+24;u++){
      let leaf=0;
      for(let y=5;y<=13;y++)if(ink(u,dy*y)>50)leaf++;
      if(leaf<6)continue;
      for(const dx of [-1,1]){
        if(dx>0?u>L+3:u<-3)continue;
        let white=0;
        for(let y=5;y<=13;y++)if(ink(u+dx*3,dy*y)<65)white++;
        if(white<7)continue;
        let best=0,left=0,right=0;
        if(++attempts>20000)return level;
        const dense=(x:number,y:number)=>{
          let n=0;
          for(let k=-2;k<=2;k++)if(ink(x,y+k)>154)n++;
          return n;
        };
        const jamb=(x:number,y:number,dir:number)=>{
          let n=0;for(let k=0;k<=5;k++)n+=dense(x+dir*k,y);
          return n;
        };
        if(jamb(u-2*dx,0,-dx)<9)continue;
        for(let v=-3;v<=3;v++){
          const start=jamb(u,v,-dx);
          if(start<12)continue;
          for(let r=13;r<=26;r++){
            if(ink(u+dx*(r-1),v+dy*3)<36&&ink(u+dx*r,v+dy*3)<36&&ink(u+dx*(r+1),v+dy*3)<36)continue;
            const end=jamb(u+dx*r,v,dx);if(end<12)continue;
            let narrow=0,straight=0,clear=0,wide=0,mass=0;
            for(let t=2;t<r-1;t++){
              const x=u+dx*t,y=v+dy*t;
              mass+=dense(x,v);
              if(ink(u,y)>52)straight++;
              if(ink(u+dx*2,y)<65)narrow++;
              if(ink(x,v+dy*3)<55&&ink(x,v-dy*3)<55)clear++;
              if(ink(x,v)>110&&ink(x,v+dy*2)>110)wide++;
            }
            if(mass>(r-3)*3.45||straight<(r-3)*.74||narrow<(r-3)*.65||clear<(r-3)*.58||wide>(r-3)*.42)continue;
            let strength=0,count=0,isolated=0,bins=0;
            for(let k=0;k<arc.length;k++){
              if(k-count>3||k-isolated>9)break;
              const [a,b]=arc[k];
              const val=(offset:number)=>ink(Math.round(u+dx*(r+offset)*a),Math.round(v+dy*(r+offset)*b));
              const peak=Math.max(val(-.7),val(0),val(.7));
              if(peak>58){
                strength+=Math.min(peak,150);count++;bins|=1<<Math.floor(k/4.5);
                if(val(-2.2)<65&&val(2.2)<85)isolated++;
              }
            }
            if(count<15||bins!==15||isolated<9)continue;
            const score=strength/150+isolated+count+straight/r+clear/r-.1*Math.abs(v)+Math.min(start,end)/10;
            if(score>best){best=score;left=u;right=u+dx*r}
          }
        }
        if(best>=45){
          const R=Math.abs(right-left);
          if(jamb(right+2*dx,0,dx)<9)continue;
          let side=false;
          for(const d of [-5,-4,-3,3,4,5]){
            let count=0;
            for(let j=2;j<R-1;j++)if(ink(u+j*dx,d)>115)count++;
            if(count>(R-3)*.84)side=true;
          }
          if(side)continue;
          const door={a:point(left,0),b:point(right,0)};
          hits.push({door,quality:best});
        }
      }
    }
  }
  if(!hits.length||hits.length>240)return level;
  const onFloor=(p:Point)=>{
    let hit=false;
    for(const ring of rings)for(let j=0;j<ring.length;j++){
      const a=ring[j],b=ring[(j+1)%ring.length];
      if((a.y>p.y)!==(b.y>p.y)&&a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y)>p.x)hit=!hit;
    }
    return hit;
  };
  const add:WallTrace[]=[];
  let walls=original;
  for(const {door} of hits.sort((a,b)=>b.quality-a.quality)){
    const L=dist(door.a,door.b),c=(door.b.x-door.a.x)*w/100/L,s=(door.b.y-door.a.y)*h/100/L;
    const at=(x:number,y=0)=>({x:door.a.x+100*(x*c-y*s)/w,y:door.a.y+100*(x*s+y*c)/h});
    const local=(p:Point)=>{
      const x=(p.x-door.a.x)*w/100,y=(p.y-door.a.y)*h/100;
      return {x:x*c+y*s,y:y*c-x*s};
    };
    const conflicts=(q:Point[])=>{
      const a=q.map(local),x=a.map(p=>p.x),y=a.map(p=>p.y);
      return Math.max(...x)>L*.15&&Math.min(...x)<L*.85&&Math.max(...y)>-unit*2&&Math.min(...y)<unit*2;
    };
    if(!valid(door.a)||!valid(door.b)||![-4,0,4].every(y=>onFloor(at(L/2,y*unit)))||
      [...fixed,...add].some(l=>conflicts([l.a,l.b])||dist(l.a,door.a)<4*unit||dist(l.b,door.a)<4*unit)||
      objects.some(conflicts))continue;
    const next:typeof original=[];
    let blocked=false;
    for(const line of walls){
      if(!conflicts([line.a,line.b])){next.push(line);continue;}
      const [a,b]=[local(line.a),local(line.b)].sort((a,b)=>a.x-b.x);
      if('widthPct' in line||Math.max(Math.abs(a.y),Math.abs(b.y))>2.7*unit||Math.abs(a.y-b.y)>.08*(b.x-a.x)){
        blocked=true;break;
      }
      const point=(x:number)=>at(x,a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x));
      if(a.x<-1.5*unit)next.push({...line,a:point(a.x),b:point(0)});
      if(b.x>L+1.5*unit)next.push({...line,a:point(L),b:point(b.x)});
    }
    if(blocked)continue;
    add.push(door);walls=next;
  }
  return !add.length||add.length+doors.length>64||walls.length>512?level:
    {...level,structuralWalls:walls,doors:[...doors,...add]};
}
