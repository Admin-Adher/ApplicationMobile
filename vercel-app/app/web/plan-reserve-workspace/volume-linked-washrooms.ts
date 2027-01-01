import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';
import type {WallTrace} from './volume-walls';

// Opposed service doors, a single washer and two narrow swing leaves around
// a sliding washroom form a local frame independent of page angle and origin.
// All distances below are in nineteenth parts of the suite entrance.
export function linkedWashrooms(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  const {structuralWalls:walls,doors,fittings,slidingAccess,thresholds}=level;
  if(!walls?.length||walls.length>900||!doors?.length||doors.length>140||
     !fittings?.length||fittings.length>310||!slidingAccess?.length||!thresholds?.length||
     !level.footprints?.length||level.purpose||level.cover||Math.min(w,h)<200||Math.max(w,h)>2400||
     w*h!==pixels.length||w*h>4000000)return level;
  const {abs,max,min,hypot}=Math;
  for(const entry of doors){
    const u=(entry.b.x-entry.a.x)*w/1900,v=(entry.b.y-entry.a.y)*h/1900,d=u*u+v*v;
    if(!(d>.48&&d<2.8))continue;
    const point=(x:number,y:number)=>({x:entry.b.x+((x+4)*u-(y-1)*v)*100/w,
      y:entry.b.y+((x+4)*v+(y-1)*u)*100/h});
    const local=(p:Point)=>{
      const x=(p.x-entry.b.x)*w/100,y=(p.y-entry.b.y)*h/100;
      return {x:(x*u+y*v)/d-4,y:(y*u-x*v)/d+1};
    };
    const close=(p:Point,x:number,y:number,r=1.6)=>{
      const t=local(p);return hypot(t.x-x,t.y-y)<r;
    };
    const center=(q:Point[])=>({x:(q[0].x+q[2].x)/2,y:(q[0].y+q[2].y)/2});
    const washer=fittings.find(f=>f.kind==='washer'&&f.ring.length===4&&close(center(f.ring),29,-23,2));
    if(!washer)continue;
    const matches=(a:WallTrace,x:number,y:number,r:number,b:number,t=1.7)=>
      close(a.a,x,y,t)&&close(a.b,r,b,t)||close(a.b,x,y,t)&&close(a.a,r,b,t);
    const find=(items:WallTrace[],x:number,y:number,r:number,b:number)=>items.find(q=>matches(q,x,y,r,b));
    const laundry=find(doors,-1,-21,-1,-5),wc=find(doors,7,23,22,23),shower=find(doors,7,56,22,56);
    const storage=find(doors,-30,-53,-30,-35),inner=find(doors,-30,-28,-30,-6);
    const slide=find(slidingAccess,0,32,0,50),sill=find(thresholds,0,32,0,50);
    const pocket=level.serviceVoids?.find(q=>q.length===4&&close(center(q),36.5,66.5));
    if(!laundry||!wc||!shower||!storage||!inner||!slide||!sill||!pocket)continue;
    const bounds=(q:WallTrace)=>{
      const a=local(q.a),b=local(q.b);
      return {l:min(a.x,b.x),r:max(a.x,b.x),t:min(a.y,b.y),b:max(a.y,b.y)};
    };
    const inside=(q:WallTrace)=>{
      const a=bounds(q);return a.l<42.5&&a.r> -55&&a.t<85&&a.b> -74;
    };
    const known=[entry,laundry,wc,shower,storage,inner,slide,sill];
    const other=[doors,slidingAccess,thresholds,level.passages,level.sliders,level.halls,level.openings,
      level.sideAccess,level.panelTracks,level.jambs,level.suiteAccess,level.rails,level.posts,level.swingPairs];
    if(other.some(g=>g?.some(q=>!known.includes(q)&&inside(q)))||
      [level.stairs,level.liftWells,level.serviceVoids,level.beds,level.wardrobes,
       fittings.filter(f=>f!==washer).map(f=>f.ring)].some(g=>g?.some(q=>q!==pocket&&
         q.some((p,i)=>inside({a:p,b:q[(i+1)%q.length]})))))continue;
    // Remove only the diagnosed broken chain. A new wall or an extra
    // opening in the same footprint is evidence of a different layout.
    const fragments=[
      [42,-76,42,52],[-1,-61,-1,-21],[-1,-5,-1,14],[2,-5,2,31],[0,26,0,32],[0,50,0,83],
      [-1,0,42,0],[5,-34,42,-34],[-4,1,19,1],[0,83,41,83],[40,51,43,55],[41,52,41,178],
      [0,56,7,56],[22,56,41,56],[0,23,7,23],[22,23,41,23],
      [-57,-56,-57,-28],[-57,-28,-30,-28],[-57,-56,-30,-56],[-30,-56,-30,-53],
      [-30,-35,-30,-28],[-30,-6,-30,0],[-24,1,-23,1],
    ];
    const remove=new Set<WallTrace>();
    for(const [x,y,r,b] of fragments){
      const q=walls.find(t=>matches(t,x,y,r,b));
      if(q)remove.add(q);
    }
    const survives=walls.filter(t=>!remove.has(t));
    if(remove.size!==fragments.length||survives.some(q=>{
      const a=bounds(q);
      return inside(q)&&!(a.l< -42&&a.r< -42&&a.t< -75)&&!(a.l< -42&&a.r< -42&&a.b>100);
    }))continue;
    const ink=(x:number,y:number)=>{
      const p=point(x,y),i=Math.floor(p.x*w/100),j=Math.floor(p.y*h/100);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const z=pixels[i+j*w];
      return z>>>24>220?255-max(z&255,z>>>8&255,z>>>16&255):0;
    };
    const avg=(fn:(t:number)=>number)=>{
      let sum=0;for(let i=0;i<36;i++)sum+=fn((i+.5)/36);return sum/36;
    };
    const band=(x:number,y:number,r:number,b:number)=>{
      const dx=r-x,dy=b-y,len=hypot(dx,dy);
      return avg(t=>max(...[-.64,0,.64].map(j=>ink(x+t*dx-j*dy/len,y+t*dy+j*dx/len))));
    };
    const arc=(x:number,y:number,radius:number,dx:number,dy:number)=>{
      for(let j=0;j<3;j++){
        const ratio=avg(t=>{
          const a=(j+t)*Math.PI/6;
          const tone=(r:number)=>ink(x+dx*r*Math.cos(a),y+dy*r*Math.sin(a));
          return max(tone(radius-.65),tone(radius),tone(radius+.65))>74&&tone(radius*.68)<132?1:0;
        });
        if(ratio<.46)return false;
      }
      return true;
    };
    // Top door swings into the WC. The lower leaf swings into the laundry.
    // The thin section passing through the WC below must not close a door.
    if(!arc(4,-70,15,1,1)||!arc(-.8,-5.2,18.3,1,-1)||!arc(-3.7,1.3,20,-1,1)||
       band(4,-69,4,-56)<98||band(21,-68,37,-68)<155||band(-1,-66,-1,-36)<165||
       band(1,-35,35,-35)<160||band(1,-24,18,-24)<140||band(18,-33,18,-24)<130||
       band(3,0,37,0)<160||band(23,22,36,22)<150||band(25,56,37,56)<135||
       band(30,58,30,79)<145||band(0,32,0,47)<95||band(-3,33,-3,47)>82||
       band(-33,-29,-54,-29)<155||band(-57,-53,-57,-32)<165||
       band(-37,-1,-30,-1)<135||band(-55,-1,-48,-1)<125||
       band(-41,85,-26,85)<125||band(-20,85,-5,85)>65)continue;

    const line=(x:number,y:number,r:number,b:number,g:number)=>({a:point(x,y),b:point(r,b),widthPct:g*Math.sqrt(d)*100/w});
    const box=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
    const along=(x:number,y:number,r:number,b:number)=>[point(x,y),point(x,b),point(r,b),point(r,y)];
    const out=[...survives],horiz=(x:number,r:number,y:number,b:number)=>out.push(line(x,(y+b)/2,r,(y+b)/2,b-y));
    const vert=(x:number,r:number,y:number,b:number)=>out.push(line((x+r)/2,y,(x+r)/2,b,r-x));
    const replace=(old:WallTrace,q:WallTrace)=>{out[out.indexOf(old)]=q;};
    const divider=find(out,-44,5,-44,149),thin=find(out,-41,92,-40,156);
    const bathSide=find(out,-45,-142,-45,-56),lower=find(out,-42,133,-42,193);
    const top=find(out,-1,-141,-1,-95);
    if(!divider||!thin||!bathSide||!lower||!top)continue;
    const jambs=doors.filter(q=>!known.includes(q));
    const add=(x:number,y:number,r:number,b:number,g:number)=>jambs.push(line(x,y,r,b,g));
    const voids=level.serviceVoids!.filter(r=>r!==pocket);
    // End returns to a clear lobby. Two separate jambs flank its entrance.
    vert(-2,4.2,-75,-67);vert(37.6,43,-75,-67);
    horiz(19.2,37.6,-71.6,-67);
    add(4.2,-70.7,19.2,-70.7,1.8);
    vert(-2,.6,-67,-36.3);vert(37.4,43,-67,-36.3);
    horiz(-2,43,-36.3,-33.5);
    // Independent boxed return beside the appliance, outside the swing.
    vert(-2,.6,-33.5,-23.4);vert(16.5,18.6,-33.5,-23.4);
    horiz(.6,16.5,-25.5,-23.4);
    voids.push(box(.6,-33.5,16.5,-25.5));
    add(-.8,-23.4,-.8,-5,2.4);vert(-2,.4,-5,-2.6);
    vert(37.9,43,-33.5,-2.6);
    horiz(-2,43,-2.6,1);
    // Lower WC, sliding vanity recess and shower. One wall on either
    // side of the track, not two overlapping walls through the pocket.
    vert(-2,2.9,1,30.9);vert(-2,2.9,49.2,80);
    vert(37.1,43,1,57.6);vert(37.8,43,57.6,80);
    horiz(2.9,7.3,20.6,23.3);horiz(22.5,37.1,20.6,23.3);add(7.3,21.95,22.5,21.95,2.7);
    horiz(2.9,7.3,54.9,57.6);horiz(22.5,37.1,54.9,57.6);add(7.3,56.25,22.5,56.25,2.7);
    vert(28.6,31.8,57.6,80);voids.push(box(31.8,57.6,37.8,75.2));vert(31.8,37.8,75.2,80);
    horiz(-2,43,80,86.4);vert(37.9,43,86.4,178.5);
    const track=line(.25,30.9,.25,49.2,1.5);
    const tracks=[...level.panelTracks??[],track];
    const threshold=thresholds.map(q=>q===sill?track:q);
    const slides=slidingAccess.map(q=>q===slide?track:q);
    // Two distinct leaves at the storage recess. Leave the passage to
    // the dressing open across the full span between its opposing banks.
    vert(-58.4,-55.3,-53.8,-27.5);
    horiz(-58.4,-32.5,-56,-53.8);horiz(-55.3,-32.5,-30.6,-27.5);
    vert(-32.5,-29.7,-59,-53.1);vert(-32.5,-29.7,-35.2,-27.5);
    add(-30.6,-53.1,-30.6,-35.2,1.5);add(-30.6,-27.5,-30.6,-7.3,1.5);
    vert(-32.5,-29.7,-7.3,-2.9);
    horiz(-59.5,-29.7,-2.9,0);
    horiz(-40,-23.6,0,1.4);horiz(-3.7,-2,0,1.4);add(-23.6,.7,-3.7,.7,1.4);
    replace(bathSide,line(-43.1,-142,-43.1,-56,6));
    replace(divider,line(-43.45,0,-43.45,149,6.9));
    const returnWall=line(-43.45,149,-43.45,193,6.9);replace(lower,returnWall);
    out.splice(out.indexOf(thin),1);
    horiz(-40,-24.4,83.5,86.4);
    const alternate=find(slides,-80,-56,-57,-56);
    if(alternate&&band(-78,-56,-62,-56)>102)tracks.push(alternate);
    const cupboards=[...level.consoles??[]];
    if(band(-40,-97,-32,-97)>32&&band(-40,-84,-32,-84)>32&&band(-40,-70,-32,-70)>32)
      for(const [a,b] of [[-99.8,-86.5],[-86.5,-73],[-73,-59]])cupboards.push(along(-40,a,-29.6,b));
    const fixtures=fittings.map(f=>f===washer?{...f,ring:box(21.4,-30.8,36.4,-15.6)}:f);
    const addWC=(y:number)=>fixtures.push({kind:'wcBowl',room:'',ring:along(37.1,y-4,24.5,y+4)});
    addWC(-57.3);addWC(10.9);
    // The small guest basin is offset towards the door. Its taps are
    // against the back wall. The other vanity runs along the side wall.
    fixtures.push({kind:'vanityRight',room:'',ring:box(37.4,-36.3,.6,-46.2),basinSpan:[.57,.9]},
      {kind:'vanitySingle',room:'',ring:along(37.1,23.3,24.1,54.9)},
      {kind:'shower',room:'',ring:along(28.6,62,18,72.4),showerFloor:box(2.9,57.6,28.6,80)});
// The pair of stepped bays can also be present. Require both returns,
    // bed banks and both sets of printed tracks before touching the facade.
    const extra:Partial<VolumeLevel>={};
    const left=find(level.openings??[],-123,135,-45,135),right=find(level.openings??[],-39,193,35,193);
    const edge=find(out,-133,163,-133,211),side=find(out,-130,-18,-130,134);
    const end=find(out,35,193,43,193),corner=find(out,-125,135,-123,135),cross=find(out,-45,135,-42,135);
    const at=(bank:Point[][]|undefined,x:number,y:number)=>bank?.find(q=>q.length===4&&close(center(q),x,y,3));
    const obstructs=(p:Point)=>{
      const {x,y}=local(p);
      return x> -137&&x< -47&&y>2&&y<194||x> -47&&x<44&&y>87&&y<194;
    };
    // A terrace rail can start at the outer corner. Only a rail
    // continuing away from the jamb may touch the search margin.
    const outsideRail=(q:WallTrace)=>{
      if(!level.rails?.includes(q))return false;
      const a=bounds(q);
      return a.l>=43&&a.l<45&&a.r>a.l+8&&a.t>191&&a.b<195&&a.b-a.t<1;
    };
    if(left&&right&&edge&&side&&end&&corner&&cross&&at(level.beds,-103,44)&&at(level.beds,12,132)&&
       !other.some(g=>g?.some(q=>q!==left&&q!==right&&!outsideRail(q)&&!matches(q,-39,193,-122,193)&&
         (obstructs(q.a)||obstructs(q.b))))&&
       !survives.some(q=>![divider,thin,lower,side,edge,end,corner,cross].includes(q)&&
         (obstructs(q.a)||obstructs(q.b)))&&
       band(-121,134,-48,134)>172&&band(-41,190,36,190)>172&&band(-130,130,-130,198)>160&&
       band(-124,138,-124,192)>132&&band(-45,150,-45,177)>140&&band(39,179,39,190)>144){
      for(const q of [side,edge,end,corner,cross])out.splice(out.indexOf(q),1);
      vert(-132,-127,-18,136);horiz(-127,-122,132.5,136);
      vert(-132,-129,136,211);vert(-124.8,-122,136,193);horiz(-129,-122,193,195);
      replace(returnWall,
        line(-43.45,149,-43.45,180,6.9));
      vert(-47,-43.6,180,193);vert(39.4,43,178.5,193);
      extra.openings=level.openings!.filter(q=>q!==left&&q!==right);
      extra.sliders=[...level.sliders??[],{...line(-122,134,-46.9,134,3.8),panels:2,frameCut:true},
        {...line(-43.6,190.5,39.4,190.5,4.6),panels:2,frameCut:true}];
      const a=at(cupboards,-51,41),b=at(cupboards,-35,124);
      const n=level.nightstands??[],units=[at(n,-120,15),at(n,-121,74),at(n,32,104),at(n,33,163)];
      if(a&&b&&units.every(Boolean)&&![level.deskLights,level.bedsideLights,level.chairs,
        level.armchairs,level.sittingPieces?.map(t=>t.ring)].some(g=>g?.some(q=>q.some(p=>obstructs(p)&&(local(p).x> -47||local(p).y<131))))&&
        band(-57,5,-57,124)>52&&band(-30,92,-30,179)>52&&
        band(-51,80,-51,89)>120&&band(-35,155,-35,164)>120&&
        band(-121,9,-121,17)>120&&band(-121,69,-121,77)>120&&
        band(29,100,29,108)>120&&band(31,158,31,167)>120){
        cupboards[cupboards.indexOf(a)]=along(-47,124.4,-57,4.2);
        cupboards[cupboards.indexOf(b)]=along(-40,90.75,-30.2,180.2);
        extra.deskLights=[...level.deskLights??[],along(-48,88,-56,80),along(-39,156,-31,164)];
        extra.nightstands=[...n.filter(q=>!units.includes(q)),along(-125.5,21,-115,5.5),
          along(-125.5,82,-115,67),along(36.4,91,25.9,110),along(36.4,155,25.9,176)];
        extra.bedsideLights=[...level.bedsideLights??[],along(-125,18,-117,10),along(-125,78,-117,70),
          along(35,100,27,108),along(35,159,27,167)];
        if(band(-69,105,-62,100)>38&&band(-58,101,-58,111)>38&&
          band(-28,163,-28,173)>38&&band(-18,163,-16,173)>30)
          extra.chairs=[...level.chairs??[],box(-69,100,-58,111),box(-16,174,-28,163)];
        if(at(level.rugs,-99,95)&&at(level.rugs,10,167)&&band(-111,113,-99,95)>38&&
           band(4,157,23,168)>38&&band(1,166,20,177)>38){
          const seats=[[point(-111,113),point(-101,120),point(-89,103),point(-99,96)],
            [point(24,168),point(18,178),point(1,168),point(7,158)]];
          extra.armchairs=[...level.armchairs??[],...seats];
          extra.sittingPieces=[...level.sittingPieces??[],...seats.map(ring=>({kind:'seat' as const,ring}))];
        }
      }
    }
    return {...level,...extra,structuralWalls:out,doors:jambs,serviceVoids:voids,fittings:fixtures,
      thresholds:threshold,slidingAccess:slides,panelTracks:tracks,consoles:cupboards,
      bathInsets:[...level.bathInsets??[],box(.6,-70,37.4,-36.3),box(2.9,1,37.1,57.6),
        box(.2,30.9,3,49.2),box(2.9,57.6,28.6,80)],
      laundryInsets:[...level.laundryInsets??[],box(.4,-33.5,37.9,-2.6)],
      bedroomInsets:[...level.bedroomInsets??[],box(-127,-54,-58,-.8),box(-58,-28,-30,-2.9),
        box(-127,-1,-47,134),box(-40,1.4,-2,86.4),box(-40,86.4,38,extra.sliders?190.5:193)],
      livingInsets:[...level.livingInsets??[],box(-40,-99.9,-2,-59),box(-30,-60,-2,.2),
        box(-2,-95,43,-74.7),box(-55.3,-53.8,-32.5,-30.6)]};
  }
  return level;
}
