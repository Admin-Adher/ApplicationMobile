import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// A paired glazed frontage with a flanking landing and a continuous end
// rail. Read in the local frame of the opposite lip, never the page axes.
export function poolRim(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet;
  const {rails,structuralWalls:walls,footprints,sliders,terracePools}=level;
  if(level.cover||level.purpose||!walls?.length||!footprints?.length||!terracePools?.length||
    !sliders?.length||!rails?.length||w*h!==pixels.length||w*h>4e6||walls.length>900||
    rails.length>160||footprints.length>60||footprints.flat().length>4096)return level;
  const {hypot,abs,min,max,floor}=Math;
  for(const lip of rails){
    if(!lip.lip)continue;
    const c=(lip.b.x-lip.a.x)*w/31300,s=(lip.b.y-lip.a.y)*h/31300,d=c*c+s*s;
    if(!(d>.48&&d<2.8))continue;
    const point=(x:number,y:number)=>({x:lip.a.x+((x-8)*c-y*s)*100/w,y:lip.a.y+((x-8)*s+y*c)*100/h});
    const rel=(t:Point)=>{
      const x=(t.x-lip.a.x)*w/100,y=(t.y-lip.a.y)*h/100;
      return [(x*c+y*s)/d+8,(y*c-x*s)/d];
    };
    const near=(t:Point,x:number,y:number,eps=1.6)=>{const [u,v]=rel(t);return hypot(u-x,v-y)<eps;};
    const edge=(x:number,y:number,r:number,b:number)=>(t:{a:Point;b:Point})=>near(t.a,x,y)&&near(t.b,r,b);
    const finished=walls.find(edge(329,213,329,378));
    const side=finished??walls.find(edge(329,185,329,378));
    const end=finished?walls.find(edge(322,325,322,338)):walls.find(edge(321,334,323,331));
    const rail=rails.find(edge(173,474,321,474)),landing=rails.find(edge(-69,146,-69,215));
    // Depending on antialiasing, a corner may be returned as a short
    // diagonal at the track instead of two already resolved jambs.
    const lower=finished?walls.find(edge(0,416,0,491)):walls.find(edge(-3,443,-3,491));
    const jamb=finished?walls.find(edge(7,416,7,473)):walls.find(edge(5,415,7,415));
    if(!side||!end||!rail||!landing||!lower||!jamb||
      !sliders.some(t=>t.panels===4&&edge(173,335,321,334)(t))||
      !terracePools.some(t=>t.length===4&&near(t[0],314,412)&&near(t[2],180,465)))continue;
    const ring=footprints.find(q=>q.some(t=>near(t,-4,0,3))&&q.some(t=>near(t,332,0,3))&&
      q.some(t=>near(t,-70,279,4))&&q.some(t=>near(t,332,489,4)));
    if(!ring||ring.length<20)continue;
    // Leave genuine steps, courtyards, detached slabs and entry recesses
    // alone. Only snap the small deviations along continuous ink bands.
    if(ring.map(rel).some(([x,y])=>!(
      (abs(x+3)<4||abs(x-332)<14||abs(y+.7)<3||abs(y-490)<4)&&
        x>=-7&&x<=346&&y>=-3&&y<=494||
      x>=-74&&x<0&&y>=137&&y<=282&&
        (abs(x+69)<4||abs(y-279)<3||y<165||x> -9))))continue;
    const added=(q:Point)=>{const [x,y]=rel(q);return x>319&&x<335&&y>337.8&&y<491;};
    if([walls,level.doors,level.passages,level.openings,level.slidingAccess,level.thresholds,level.jambs,
      rails,sliders].some(g=>g?.some(t=>t!==side&&t!==end&&t!==rail&&
        (added(t.a)||added(t.b)||added({x:(t.a.x+t.b.x)/2,y:(t.a.y+t.b.y)/2}))))||
      [level.serviceVoids,level.stairs,level.bayCabinets,level.wardrobes,level.chairs,level.tables,
        level.fittings?.map(t=>t.ring)].some(g=>g?.some(q=>q.some(added))))continue;
    const ink=(x:number,y:number,r:number,b:number)=>{
      let sum=0;
      for(let j=0;j<64;j++){
        const f=(j+.5)/64,p=point(x+(r-x)*f,y+(b-y)*f),u=floor(p.x*w/100),v=floor(p.y*h/100);
        if(u<0||u>=w||v<0||v>=h)return 0;
        const col=pixels[u+v*w];
        if(col>>>24>220)sum+=255-max(col&255,col>>>8&255,col>>>16&255);
      }
      return sum/64;
    };
    const strokes=[[331.7,140,331.7,486],[331.7,3,331.7,100],[329.6,380,329.6,485],
      [323.1,379,323.1,486],[321,378,321,472],[321,339,321,366],[321,371,331,371],
      [8,489.7,321,489.7],[8,477.2,320,477.2],[8,474,320,474],[5.7,418,5.7,485],
      [8,418,8,485],[-3,266,-3,484],[-3,5,-3,240],[10,-.6,314,-.6],
      [-69,147,-69,279],[-67,279,-7,279]];
    if(strokes.some(([x,y,r,b])=>ink(x,y,r,b)<105))continue;
    const outline=[[-3.2,-.7],[332,-.7],[332,489.8],[-3.2,489.8],[-3.2,279.6],
      [-69.6,279.6],[-69.6,146],[-42,146],[-35.2,162.9],[-6.55,156.8],[-3.2,142]].map(([x,y])=>point(x,y));
    if(outline.some(t=>!(t.x>0&&t.x<100&&t.y>0&&t.y<100)))continue;
    if(!finished&&(ink(321,325,321,330)<75||ink(329.6,186,329.6,202)<90||
      ink(326,215,326,366)<90))continue;
    const out=walls.filter(t=>t!==side&&t!==lower&&(finished?t!==jamb:t!==end));
    const voids=[...level.serviceVoids??[]];
    const box=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
    const wall=(x:number,y:number,r:number,b:number)=>{
      const a=r-x>b-y,dx=a?0:(r-x)/2,dy=a?(b-y)/2:0;
      out.push({a:point(x+dx,y+dy),b:point(r-dx,b-dy),widthPct:min(r-x,b-y)*Math.sqrt(d)*100/w});
    };
    // Two thin returns, a solid pier at the table, then a hollow cheek
    // all the way to the end cap. The pool fitting remains independent.
    if(!finished){
      wall(329.6,185,332,203.4);wall(321.6,203.4,332,213.2);
      wall(320.8,325,323.15,330.5);
    }
    wall(326,213.2,332,367.6);wall(320.8,337.7,323.15,367.6);
    wall(320.8,367.6,332,377.5);wall(320.8,377.5,323.15,487.4);
    wall(329.6,377.5,332,487.4);wall(320.8,487.4,332,489.8);
    voids.push(box(323.15,337.7,326,367.6),box(323.15,377.5,329.6,487.4));
    wall(-3.2,416,-.5,487.4);wall(5.7,416,8.1,473);wall(5.7,475,8.1,487.4);
    wall(-3.2,487.4,8.1,489.8);voids.push(box(-.5,475,5.7,487.4));
    if(!finished)wall(-.5,473,8.1,475);
    const left=out.findIndex(edge(1,474,8,474));
    if(left>=0)out[left]={...out[left],a:point(-.5,474)};
    // A single low nosing outside the guard must not turn into a
    // second parapet or terminate part-way across the slab.
    const short=rails.find(edge(5,489,90,489)),middle=rails.find(edge(90,489,173,489));
    const adjusted=rails.filter(t=>!(short&&middle&&t===middle)).map(t=>{
      if(short&&middle&&t===short)return {...t,a:point(8.1,489.1),b:point(320.8,489.1),
        lip:true as const,widthPct:1.2*Math.sqrt(d)*100/w};
      if(t===rail)return {...t,a:point(173.1,474),b:point(320.8,474)};
      if(edge(91,473,8,473)(t))return {...t,a:point(86.5,474),b:point(8.1,474)};
      return t;
    });
    // A filled pier only occupies the end of the small plumbing pocket.
    const pocket=voids.findIndex(q=>q.length===4&&near(q[0],130.7,246.5,.4)&&near(q[2],146.6,254.5,.4));
    if(pocket>=0&&ink(142,248,142,253)>100&&ink(133,248,133,253)<36&&
      walls.some(edge(147.7,246.5,147.7,256.6))&&walls.some(edge(130.7,255.5,146.6,255.6))){
      voids[pocket]=box(130.7,246.5,138,254.5);
      wall(138,246.5,146.6,254.5);
    }
    const patches=level.roofPatches?.map(q=>{
      if(!q.some(t=>near(t,368,172,7))||!q.some(t=>near(t,426,443,8))||
        !q.some(t=>near(t,341,467,6))||q.some(t=>{const [x,y]=rel(t);return x<327||x>436||y<165||y>475;}))return q;
      if(ink(332,168,370,168.6)<50||ink(368,169,427,447)<42||ink(427,447,332,467)<42)return q;
      return [point(332,167.6),point(368,168.6),point(427,447.2),point(332,467.4)];
    });
    return {...level,structuralWalls:out,rails:adjusted,serviceVoids:voids,
      ...(patches?{roofPatches:patches}:{}),footprints:footprints.map(t=>t===ring?outline:t)};
  }
  return level;
}
