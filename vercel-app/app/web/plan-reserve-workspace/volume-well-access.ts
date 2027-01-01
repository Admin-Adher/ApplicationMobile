import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Edge={a:Point;b:Point;widthPct?:number};
const {abs,min,max,hypot,floor}=Math;

// An empty lift well with a transverse landing and an inset WC. Use the
// measured well axes, not the sheet origin. Require the existing entry,
// casement, adjacent appliance, both cabinet cutouts and the printed swings.
// Nothing here changes the analysis polygons, dimensions or pin ownership.
export function wellAccess(sheet:SheetPixels,level:VolumeLevel):VolumeLevel {
  const {pixels,width:w,height:h}=sheet;
  const {structuralWalls:src,footprints:rings,liftWells:wells,doors,passages,fittings}=level;
  if(level.purpose||level.cover||!wells?.length||wells.length>16||!src?.length||src.length>900||
     !doors?.length||doors.length>196||!passages?.length||!fittings?.length||fittings.length>316||
     !rings?.length||rings.length>128||rings.some(q=>q.length>4000)||w*h!==pixels.length||
     (level.consoles?.length??0)>98||min(w,h)<320||w*h>4000000)return level;
  for(const well of wells){
    if(well.length!==4)continue;
    const [a,b,c,d]=well,ux=(b.x-a.x)*w/4440,uy=(b.y-a.y)*h/4440,k=ux*ux+uy*uy;
    if(!(k>.45&&k<6))continue;
    const rel=(t:Point)=>{
      const x=(t.x-a.x)*w/100,y=(t.y-a.y)*h/100;
      return {x:(x*ux+y*uy)/k,y:(y*ux-x*uy)/k};
    };
    const near=(t:Point,x:number,y:number,r=2)=>hypot(rel(t).x-x,rel(t).y-y)<r;
    if(!near(c,44.4,44.4,1)||!near(d,0,44.4,1))continue;
    const p=(x:number,y:number)=>({x:a.x+(x*ux-y*uy)*100/w,y:a.y+(y*ux+x*uy)*100/h});
    const box=(x:number,y:number,r:number,s:number)=>[p(x,y),p(r,y),p(r,s),p(x,s)];
    if(!box(-44,-54,90,201).every(v=>v.x>0&&v.y>0&&v.x<100&&v.y<100))continue;
    const same=(x:number,y:number,r:number,s:number,tol=2.3)=>(e:Edge)=>
      (near(e.a,x,y,tol)&&near(e.b,r,s,tol))||(near(e.b,x,y,tol)&&near(e.a,r,s,tol));
    const entry=doors.find(same(1,88,25,88)),room=doors.find(same(-3,166,19,166));
    const bath=doors.find(same(46,170,60,170)),side=passages.find(same(-21,-25,-21,-2));
    const pane=level.openings?.find(same(85,131,85,144));
    if(!entry||!bath||!room||!side||!pane||!fittings.some(f=>f.kind==='washer'&&f.ring.length===4&&
       near(f.ring[0],28,-44,3)&&near(f.ring[2],43,-29,3)))continue;
    const inside=(t:Point)=>{const {x,y}=rel(t);return x> -28&&x<88&&y> -53&&y<172;};
    if([doors,passages,level.openings,level.halls,level.slidingAccess,level.sideAccess,level.suiteAccess,
        level.sliders].some(g=>g?.some(e=>![entry,bath,room,side,pane].includes(e)&&
        !((near(e.b,-21,-31,4)&&rel(e.a).x< -32)||(near(e.a,-21,-31,4)&&rel(e.b).x< -32))&&(inside(e.a)||inside(e.b))))||
       [level.stairs,level.wardrobes,level.beds,level.consoles,level.baths,level.toilets,level.basins,
         fittings.filter(v=>v.kind!=='washer').map(v=>v.ring)].some(g=>g?.some(q=>q.some(inside))))continue;
    // Replace only the matching spurs. A different layout, additional
    // partition, edited opening or already repaired core is left intact.
    const expected=[
      [-36,-51,88,-51],[84,-52,84,50],[48,-51,48,-6],[-21,-51,-21,-20],[-26,-2,-6,-2],
      [-12,88,0,88],[24,88,86,88],[-7,42,-7,138],[-6,39,-12,88],[51,-4,50,5],
      [43,50,41,64],[50,50,84,50],[42,50,42,95],[-21,58,-21,98],[-26,63,3,63],
      [30,101,30,170],[41,115,41,182],[42,156,37,195],[30,125,86,125],[85,119,85,131],
      [-25,166,-3,166],[19,166,41,166],[38,170,46,170],[60,170,85,170],[-7,166,-7,174]
    ];
    const remove=new Set(expected.map(([x,y,r,s])=>src.find(same(x,y,r,s))));
    if(remove.has(undefined)||remove.size!==expected.length)continue;
    const kept=src.filter(e=>!remove.has(e));
    const inWell=(t:Point)=>{const {x,y}=rel(t);return x>=-6&&x<=51&&y>=-6&&y<=51;};
    if(kept.some(e=>!(inWell(e.a)&&inWell(e.b))&&!near(e.a,85,144)&&!near(e.a,-21,162)&&
      !near(e.b,85,144)&&!near(e.b,-21,162)&&(inside(e.a)||inside(e.b))))continue;
    const tone=(x:number,y:number)=>{
      const q=p(x,y),v=pixels[floor(q.y*h/100)*w+floor(q.x*w/100)];
      return (v>>>24)<230?255:((v&255)+(v>>>8&255)+(v>>>16&255))/3;
    };
    const score=(hit:(t:number)=>boolean)=>{
      let n=0;for(let i=0;i<32;i++)if(hit((i+.5)/32))n++;return n;
    };
    const stroke=(x:number,y:number,r:number,s:number,limit=188)=>score(t=>
      [-1,0,1].some(i=>tone(x+t*(r-x)+(x===r?i:0),y+t*(s-y)+(y===s?i:0))<limit));
    const arc=(x:number,y:number,r:number,q:number)=>score(t=>{
      const angle=(q+t)*Math.PI/2;
      return [-1,0,1].some(i=>tone(x+(r+i)*Math.cos(angle),y+(r+i)*Math.sin(angle))<236);
    });
    if([[-23,-50,86,-50],[46,-46,46,-7],[85,-46,85,47],[-7,51,-7,87],[-7,89,85,89],
       [30,115,30,166],[41,124,83,124],[41,126,41,169],[83,92,83,120],[81,148,81,170],
       [-24,1,-24,61],[-27,78,-27,116,227],[-23,-20,-41,-20,230],[52,50,73,50,230],
       [31,97,48,97,230],[73,92,73,120,232],[47,128,47,145,230],[50,148,80,148,230],
       [1,90,1,112,230],[56,114,56,120,232]].some(([x,y,r,s,g])=>stroke(x,y,r,s,g)<24)||
       arc(-24,-20,18,1)<21||arc(51,50,21,-1)<13||arc(30,97,17,0)<21||
       arc(1,89,24,0)<21||arc(55,112,4,2)<18||stroke(31,53,31,86)>18)continue;

    const cutout=(q:Point[],x:number,y:number,r:number,s:number)=>{
      const pts=q.map(rel),xs=pts.map(t=>t.x),ys=pts.map(t=>t.y);
      return q.length>=6&&q.length<=18&&max(abs(min(...xs)-x),abs(max(...xs)-r),
        abs(min(...ys)-y),abs(max(...ys)-s))<2;
    };
    const first=rings.filter(q=>cutout(q,-24,1,-6,45));
    const second=rings.filter(q=>cutout(q,-27,87,-13,120));
    if(first.length!==1||second.length!==1)continue;
    let repaired=0;
    const footprints=rings.filter(q=>q!==first[0]&&q!==second[0]).map(q=>{
      const i=q.findIndex(t=>near(t,-24,-36)),j=q.findIndex(t=>near(t,87,211));
      if(i<0||j<=i+8||!q.slice(i+1,j).every(t=>{
        const {x,y}=rel(t);return y>=-54&&y<150&&x>=-26&&x<92;
      })||!q.slice(i,j).some(t=>near(t,73,120)))return q;
      repaired++;
      return [...q.slice(0,i),p(-24.6,-36),p(-24.6,-51.8),p(87.5,-51.8),p(87.5,50.2),
        p(87.5,88),p(87.5,130.6),p(89.5,130.6),p(89.5,143.6),p(87.5,143.6),p(87.5,172),...q.slice(j)];
    });
    if(repaired!==1)continue;
    const line=(x:number,y:number,r:number,s:number,g:number)=>({a:p(x,y),b:p(r,s),widthPct:g*Math.sqrt(k)*100/w});
    const horizontal=(x:number,r:number,y:number,s:number)=>kept.push(line(x,(y+s)/2,r,(y+s)/2,s-y));
    const vertical=(x:number,r:number,y:number,s:number)=>kept.push(line((x+r)/2,y,(x+r)/2,s,r-x));
    // Same wall ratio as the lift enclosure in volume-lift-lobby.
    const wellFace=-44.4*.126;
    horizontal(-24.6,87.5,-51.8,-46.8);
    vertical(-24.6,-17,-46.8,-20.1);vertical(44,48,-46.8,wellFace);
    vertical(83,87.5,-46.8,50.1);horizontal(72.8,83,47,50.1);
    horizontal(-24.6,wellFace,-2.2,1.1);
    // Cabinet backs and the short solid pier beside the landing.
    vertical(-9.4,wellFace,1.1,50.1);vertical(-9.4,-5.6,50.1,137.8);
    horizontal(-23,-9.4,60.9,63.5);vertical(-24.6,-22,63.5,76.8);
    horizontal(-22,-9.4,74.5,76.8);vertical(-12.5,-9.4,76.8,116.8);horizontal(-24.6,-9.4,116.8,127.6);
    vertical(-24.6,-21,127.6,137.8);horizontal(-21,-9.4,135,137.8);
    horizontal(-5.6,1,87.8,90);horizontal(25,87.5,87.8,90);
    vertical(29,31.5,90,97);horizontal(31.5,43,94.5,97);
    vertical(40.5,43,90,94.5);vertical(29,31.5,114.3,166);
    horizontal(31.5,43,114.3,124.4);horizontal(43,83,120.4,126);horizontal(41.2,43,124.4,126);
    vertical(83,87.5,90,130.6);vertical(38,41.2,124.4,170.2);
    horizontal(-23,-2,166,170);horizontal(19,38,166,170);
    horizontal(41.2,46,168.4,172);horizontal(60.5,83,168.4,172);
    vertical(-9.4,-5.6,170,173.6);
    const fixed=doors.filter(e=>e!==entry&&e!==room&&e!==bath);
    fixed.push(line(-23,-20.1,-23,-2.2,3.2),line(50,48.55,72.8,48.55,3.1),
      line(1,88.9,25,88.9,2.2),line(30.25,97,30.25,114.3,2.5),
      line(-2,168,19,168,4),line(46,170.2,60.5,170.2,3.6));
    // Match the two short jambs separately from the dashed axis. The
    // opening has no swing. Extend only the finish to the threshold.
    const extra:Partial<VolumeLevel>={};
    const back=kept.find(e=>near(e.a,-21,162)&&abs(rel(e.b).x+21)<2&&rel(e.b).y>245);
    const stop=kept.find(same(-7,228,-7,240));
    const cabinets=level.wardrobes??[];
    const bank=[174,191,210].map(y=>cabinets.find(q=>q.length===4&&near(q[0],-7,y)&&near(q[2],-18,y+18)));
    const verified=(runs:number[][])=>runs.every(([x,y,r,s])=>stroke(x,y,r,s,208)>=24);
    const passage=back&&stop&&bank.every(Boolean)&&new Set(bank).size===3&&
      box(-25,138,88,242).every(v=>v.x>0&&v.y>0&&v.x<100&&v.y<100)&&
      !src.some(e=>!remove.has(e)&&e!==back&&e!==stop&&[e.a,e.b].some(t=>{
        const {x,y}=rel(t);return x> -26&&x< -4&&y>172&&y<240;
      }))&&
      verified([[-25,142,-19,142],[-25,163,-19,163],[-25,168,-2,168],[-25,173,-25,230],
        [-18,191,-5,191],[-18,209,-5,209],[-18,227,-5,227]])&&
      stroke(-23,145,-23,160,170)<15&&stroke(-15,143,-15,157)<8&&stroke(-7,142,-7,160)<8;
    if(passage){
      kept.splice(kept.indexOf(back),1);
      kept.splice(kept.indexOf(stop),1);
      vertical(-24.6,-19.1,137.8,142.4);
      vertical(-24.6,-19.1,162,166);
      vertical(-24.6,-23,166,170);
      vertical(-24.6,-20,170,240.7);
      horizontal(-20,-9.4,170,173.6);
      horizontal(-20,-5.6,228.8,231.4);
      vertical(-15.5,-5.6,231.4,240.7);
      horizontal(-20,-15.5,238.4,240.7);
      // Preserve the long continuation and its existing glazed endpoint.
      const last=rel(back.b);
      kept.push({...back,a:p(last.x,240.7)});
      extra.wardrobes=cabinets.map(q=>{
        const i=bank.indexOf(q);
        if(i<0)return q;
        const [t,s]=[[173.6,191.2],[191.2,209.6],[209.6,228.8]][i];
        return [p(-5.6,t),p(-5.6,s),p(-20,s),p(-20,t)];
      });
      extra.halls=[...level.halls??[],{a:p(-21.85,142.4),b:p(-21.85,162)}];
    }
    // A revision cloud can skew the small WC enclosure and make the
    // sliding panel look like a full wall. Require the paired wardrobe
    // fronts, the straight returns, the arc and the window on this sheet.
    const jambs=[[37,175,37,241],[21,237,86,237],[21,206,21,241],[49,210,44,241],
      [21,206,49,210],[81,209,81,219],[81,232,81,238],[66,210,81,210],[85,144,85,211]];
    const bent=jambs.map(([x,y,r,s])=>kept.find(same(x,y,r,s)));
    const wing=kept.find(e=>near(e.a,78,231)&&abs(rel(e.b).x-78)<2&&rel(e.b).y>260);
    const gate=fixed.find(same(51,210,66,212)),window=level.openings?.find(same(84,219,84,232));
    const local=(t:Point)=>{const {x,y}=rel(t);return x>18&&x<89&&y>174&&y<240;};
    const boundary=footprints.find(q=>q.some(t=>near(t,87,172))&&q.some(t=>near(t,80,240)));
    const start=boundary?.findIndex(t=>near(t,87,172))??-1;
    const end=boundary?.reduce((last,t,i)=>near(t,80,240,1.3)?i:last,-1)??-1;
    const roomClear=passage&&boundary&&start>=0&&end>start+6&&
      boundary.slice(start,end+1).every(t=>rel(t).x>=77&&rel(t).x<=90&&rel(t).y>=170&&rel(t).y<246)&&
      gate&&window&&wing&&bent.every(Boolean)&&new Set(bent).size===jambs.length&&
      ![...doors,...passages,...level.sideAccess??[],...level.suiteAccess??[],...level.openings??[],...level.slidingAccess??[],...level.sliders??[],...level.halls??[]]
        .some(e=>e!==gate&&e!==window&&(local(e.a)||local(e.b)))&&
      !src.some(e=>e!==wing&&!bent.includes(e)&&!remove.has(e)&&(local(e.a)||local(e.b)))&&
      ![...level.beds??[],...cabinets,...level.stairs??[],...level.consoles??[],...fittings.map(f=>f.ring)]
        .some(q=>q.some(local))&&fittings.length<=314&&cabinets.length<=98&&
      verified([[38,173,38,182],[38,187,38,201],[21,205,36,205],[21,209,21,237],
        [36,208,36,237],[22,223,34,223],[22,238,34,238],[49,211,49,236],
        [51,210,66,210],[51,212,51,225],[54,237,80,237],[81,210,81,237],
        [73,220,80,220],[73,228,80,228],[85,173,85,209],[77,241,77,265]])&&
      arc(51,210,15,0)>18&&arc(72.7,224,3.8,1)>18&&arc(72.7,224,3.8,2)>18;
    if(roomClear){
      for(const e of [...bent,wing])if(e)kept.splice(kept.indexOf(e),1);
      kept.push({...wing,a:p(rel(wing.b).x,240.5)});
      const boundaryExit=rel(wing.b).x+(wing.widthPct??0)*w/(200*Math.sqrt(k));
      footprints[footprints.indexOf(boundary)]=[...boundary.slice(0,start),p(87.5,172),
        p(87.5,238.5),p(boundaryExit,238.5),...boundary.slice(end+1)];
      // Preserve the casement and its reveal. The two sides of the
      // partition turn independently at the pocket and at the WC.
      vertical(83,87.5,143.6,172);vertical(82.2,87.5,172,212.1);
      vertical(81,87.5,212.1,217.4);vertical(81,87.5,230.4,238.5);
      extra.openings=level.openings!.map(e=>e===window?{...e,a:p(84.25,217.4),b:p(84.25,230.4),casement:true}:e);
      fixed[fixed.indexOf(gate)]=line(50.9,210.7,66,210.7,2.8);
      horizontal(66,82.2,209.3,212.1);horizontal(40.9,50.9,209.3,212.1);
      vertical(47.2,50,212.1,227);vertical(37.4,50,227,235.6);
      horizontal(37.4,81,235.6,238.5);horizontal(35.2,boundaryExit,238.5,240.5);
      horizontal(20.4,35.2,237.4,240.5);
      horizontal(20.4,35.2,205,207.8);vertical(35.2,40.9,205,209.3);
      vertical(35.2,37.4,209.3,238.5);vertical(37.4,40.9,209.3,215.1);
      // Extend the short head above the sliding leaf, not the wall
      // across the clear opening.
      vertical(35.2,38,170,170.2);vertical(35.2,41.2,170.2,183);
      extra.slidingAccess=[...level.slidingAccess??[],{a:p(37.8,183),b:p(37.8,205)}];
      const wardrobe=(t:number,s:number)=>[p(21.3,s),p(21.3,t),p(35.2,t),p(35.2,s)];
      extra.wardrobes=[...extra.wardrobes!,wardrobe(207.8,222.6),wardrobe(222.6,237.4)];
    }else{
      vertical(36,38,170,176);vertical(38,41.2,170.2,172);
    }
    // A spout starts at the back and stops inside a single bowl.
    // Reject a false divider even when a dashed grid crosses its tip.
    const outline=[97,109].every(y=>stroke(75,y,82,y,224)>23)&&stroke(75,97,75,109,225)>24;
    const spout=outline&&stroke(79,103,82,103,160)>23&&
      score(t=>tone(76.2,102.5+t*1.35)>232)>26&&stroke(81,97,81,109,225)>24;
    const double=outline&&!spout&&stroke(75,103,82,103,224)>23;
    const shower=stroke(69,157,69,161,220)>19&&stroke(68,159,71,159,220)>20&&
      stroke(69,167,76,167,229)>18&&tone(70,154)>225;
    const wc=box(49,108,56.9,120.4),vanity=box(73,91.8,83,120.4);
    // The skew bridge meets a square jamb. Intersect both edges with
    // that face instead of painting a wedge through the landing or WC.
    const stairRuns=level.stairRuns?.map(run=>{
      const e=run.exterior,q=e?.bridge;
      if(!run.arrival||!e||q?.length!==4||!near(q[0],73,92,4)||!near(q[3],87,41,4))return run;
      const meet=(left:Point,right:Point)=>{
        const l=rel(left),r=rel(right);
        if(r.x<115||l.x>91)return;
        return p(87.5,l.y+(r.y-l.y)*(87.5-l.x)/(r.x-l.x));
      };
      const start=meet(q[0],q[1]),end=meet(q[3],q[2]);
      if(!start||!end||!near(start,87.5,94,4)||!near(end,87.5,41,4))return run;
      return {...run,exterior:{...e,bridge:[start,q[1],q[2],end]}};
    });
    // A small leaf on the dining side of the shaft is an inspection
    // face. Require the swing, jamb and internal frame. Do not cut the wall.
    const hatch=stroke(-31,134.8,-25.5,134.8,209)>24&&arc(-24.6,134.7,6.7,2)>21&&
      stroke(-24,128,-24,134,148)>25&&stroke(-16,128,-16,134,128)>24&&
      stroke(-30,132,-26.5,132,212)<8;
    if(hatch&&(level.wallHatches?.length??0)<32&&!level.wallHatches?.some(q=>q.some(t=>near(t,-24,131,8))))
      extra.wallHatches=[...level.wallHatches??[],[p(-25,127.6),p(-25,135),p(-18.8,135),p(-18.8,127.6)]];
    const twins=roomClear&&verified([[72,176,72,187],[72,194,72,206],[72,188,78,188],[72,194,78,194]]);
    const bowl=box(68.9,220.2,81,227.9),basins=box(69.3,172.6,82.2,209.3);
    return {...level,...extra,structuralWalls:kept,footprints,stairRuns,doors:fixed,passages:passages.filter(e=>e!==side),
      walkways:[...level.walkways??[],box(-5.6,50.1,87.5,87.8)],
      consoles:[...level.consoles??[],[p(-9.4,1.1),p(-9.4,60.9),p(-24.4,60.9),p(-24.4,1.1)],
        [p(-12.5,76.8),p(-12.5,116.8),p(-27,116.8),p(-27,76.8)]],
      serviceVoids:[...level.serviceVoids??[],box(-22,63.5,-9.4,74.5),box(-21,127.6,-9.4,135),
        box(31.5,90,40.5,94.5),box(31.5,124.4,38,166),...(roomClear?[box(37.4,215.1,47.2,227)]:[])],
      utilityInsets:[...level.utilityInsets??[],box(-17,-46.8,44,wellFace),box(-24.6,-20,wellFace,-2.2),
        box(48,-46.8,83,wellFace),box(50,wellFace,83,50.1),box(-5.6,90,29,166),...passage?[box(-24.6,137.8,-5.6,166)]:[]],
      livingInsets:[...level.livingInsets??[],box(-32,-21,-24.6,passage?242:163),...passage?[]:[box(-24.6,137.8,-5.6,162)]],
      bathInsets:[...level.bathInsets??[],box(31.5,97,43,114.3),box(43,90,83,120.4),box(41.2,126,83,168.4),
        ...roomClear?[box(40.9,172.6,82.2,209.3),box(37.8,183,40.9,205),box(50,212.1,81,235.6)]:[]],
      fittings:[...fittings,{kind:'wcBowl',room:'',ring:[wc[2],wc[3],wc[0],wc[1]]},
        {kind:double?'vanityDouble':'vanitySingle',room:'',ring:[vanity[1],vanity[2],vanity[3],vanity[0]],
          ...spout?{basinSpan:[(97-91.8)/28.6,(109-91.8)/28.6] as [number,number]}:{}},
        {kind:'bathTub',room:'',ring:box(41.2,126,82.8,148)},
        ...shower?[{kind:'shower' as const,room:'',ring:[p(76,168.4),p(66,168.4),p(66,150),p(76,150)],
          showerFloor:box(41.2,148,82.8,168.4)}]:[],
        ...roomClear?[{kind:'wcBowl' as const,room:'',ring:[bowl[1],bowl[2],bowl[3],bowl[0]]}]:[],
        ...twins?[{kind:'vanityDouble' as const,room:'',ring:[basins[1],basins[2],basins[3],basins[0]]}]:[]]};
  }
  return level;
}
