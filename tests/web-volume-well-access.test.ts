import {describe,expect,it} from 'vitest';
import {wellAccess} from '../vercel-app/app/web/plan-reserve-workspace/volume-well-access';
import {insideRoom,prepareVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(missing='',angle=0){
  const width=800,height=700,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(u:number,v:number)=>({x:(400.5+c*u-s*v)/8,y:(285.5+s*u+c*v)/7});
  const rect=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
  const line=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const ink=(x:number,y:number)=>{
    const t=p(x,y);pixels[Math.floor(t.y*7)*width+Math.floor(t.x*8)]=0xff000000;
  };
  for(const [x,y,r,b] of [[-23,-50,86,-50],[46,-46,46,-7],[85,-46,85,47],[-7,51,-7,87],[-7,89,85,89],
    [30,115,30,166],[41,124,83,124],[41,126,41,169],[83,92,83,120],[81,148,81,170],
    [-24,1,-24,61],[-27,78,-27,116],[-23,-20,-41,-20],[52,50,73,50],[31,97,48,97],
    [73,92,73,120],[47,128,47,145],[50,148,80,148],[1,90,1,112],[56,114,56,120],
    [75,97,82,97],[75,103,82,103],[75,109,82,109],[75,97,75,109],
    [69,157,69,161],[68,159,71,159],[69,167,76,167]]){
    if(missing==='basin'&&y===103||missing==='tub'&&y===148||missing==='shower'&&y===159)continue;
    for(let i=0;i<=420;i++)ink(x+(r-x)*i/420,y+(b-y)*i/420);
  }
  for(const [x,y,r,q] of [[-24,-20,18,1],[51,50,21,-1],[30,97,17,0],[1,89,24,0],[55,112,4,2]]){
    if(missing==='arc'&&y===97)continue;
    for(let i=0;i<=180;i++){
      const t=(q+i/180)*Math.PI/2;ink(x+r*Math.cos(t),y+r*Math.sin(t));
    }
  }
  const structuralWalls=[[-36,-51,88,-51],[84,-52,84,50],[48,-51,48,-6],[-21,-51,-21,-20],[-26,-2,-6,-2],
    [-12,88,0,88],[24,88,86,88],[-7,42,-7,138],[-6,39,-12,88],[51,-4,50,5],
    [43,50,41,64],[50,50,84,50],[42,50,42,95],[-21,58,-21,98],[-26,63,3,63],
    [30,101,30,170],[41,115,41,182],[42,156,37,195],[30,125,86,125],[85,119,85,131],
    [-25,166,-3,166],[19,166,41,166],[38,170,46,170],[60,170,85,170],[-7,166,-7,174],
    [-3,0,-3,44],[47,0,47,44],[85,144,85,211],[-120,-36,-120,310]].map(([x,y,r,b])=>line(x,y,r,b));
  const footprint=[[-120,-36],[-24,-36],[-24,-52],[88,-52],[88,90],[73,90],[73,120],[85,120],
    [85,127],[88,127],[88,144],[87,211],[87,310],[-120,310]].map(([x,y])=>p(x,y));
  const level:VolumeLevel={id:'test',label:'',width,height,pins:[],rooms:[],structuralWalls,
    footprints:[footprint,[...rect(-24,1,-6,39),p(-12,39),p(-12,45),p(-24,45)],
      [p(-20,87),p(-13,87),p(-13,120),p(-27,120),p(-27,100),p(-20,100)]],
    liftWells:[rect(0,0,44.4,44.4)],openings:[line(85,131,85,144)],
    fittings:[{kind:'washer',room:'',ring:rect(28,-44,43,-29)}],
    passages:[line(-21,-25,-21,-2)],doors:[line(1,88,25,88),line(-3,166,19,166),line(46,170,60,170)],
    stairs:[rect(101,102,127,166)],stairRuns:[{steps:20,arrival:true,ascent:-1,exterior:{
      entry:rect(101,96,127,102),bridge:[p(73,92),p(206,115),p(215,64),p(87,41)]}}]};
  if(missing==='wall')level.structuralWalls!.push(line(18,50,18,88));
  if(missing==='well')level.liftWells=[];
  if(missing==='cutout')level.footprints!.pop();
  return {sheet:{width,height,pixels},level,p};
}

describe('Printed lift landing and washroom',()=>{
  for(const angle of [0,.45])it('joins the bridge and keeps both paths clear at '+angle,()=>{
    const {sheet,level,p}=sample('',angle),snapshot=JSON.stringify(level);
    const out=wellAccess(sheet,level);
    expect(out.doors).toHaveLength(6);
    expect(out.footprints).toHaveLength(1);
    expect(insideRoom(p(80,115),out.footprints![0])).toBe(true);
    expect(out.fittings?.map(t=>t.kind)).toEqual(['washer','wcBowl','vanityDouble','bathTub','shower']);
    expect(out.stairRuns![0].exterior!.bridge![0].x).toBeCloseTo(p(87.5,92+14.5*23/133).x,6);
    expect(out.stairs).toBe(level.stairs);
    expect(out.structuralWalls).toContain(level.structuralWalls!.at(-1));
    expect(out.structuralWalls).not.toContain(level.structuralWalls![8]);
    expect(out.structuralWalls).not.toContain(level.structuralWalls![13]);
    expect(prepareVolumes([out],out.id)[0].fittings).toHaveLength(5);
    expect(wellAccess(sheet,out)).toBe(out);
    expect(JSON.stringify(level)).toBe(snapshot);
  });
  for(const key of ['arc','wall','tub','well','cutout'])it('declines conflicting evidence for '+key,()=>{
    const {sheet,level}=sample(key);
    expect(wellAccess(sheet,level)).toBe(level);
  });
  it('does not duplicate a single bowl or infer an unprinted shower',()=>{
    for(const key of ['basin','shower']){
      const {sheet,level}=sample(key);
      const kinds=wellAccess(sheet,level).fittings?.map(f=>f.kind);
      expect(kinds).toContain(key==='basin'?'vanitySingle':'vanityDouble');
      expect(kinds).not.toContain(key==='basin'?'vanityDouble':'shower');
    }
  });
});

function adjacent(missing='',angle=0){
  const scene=sample('',angle),{level,p,sheet}=scene;
  const ink=(x:number,y:number)=>{
    const t=p(x,y);
    sheet.pixels[Math.floor(t.y*7)*800+Math.floor(t.x*8)]=0xff000000;
  };
  for(const [x,y,r,s] of [[-25,142,-19,142],[-25,163,-19,163],[-25,168,-2,168],[-25,173,-25,230],
    [-18,191,-5,191],[-18,209,-5,209],[-18,227,-5,227],[38,173,38,182],[38,187,38,201],
    [21,205,36,205],[21,209,21,237],[36,208,36,237],[22,223,34,223],[22,238,34,238],
    [49,211,49,236],[51,210,66,210],[51,212,51,225],[54,237,80,237],[81,210,81,237],
    [73,220,80,220],[73,228,80,228],[85,173,85,209],[77,241,77,265],
    [72,176,72,187],[72,194,72,206],[72,188,78,188],[72,194,78,194]]){
    if(missing==='jamb'&&y===142||missing==='sink'&&y===188)continue;
    for(let i=0;i<=300;i++)ink(x+(r-x)*i/300,y+(s-y)*i/300);
  }
  for(const [x,y,r,q] of [[51,210,15,0],[72.7,224,3.8,1],[72.7,224,3.8,2]]){
    if(missing==='swing'&&y===210)continue;
    for(let i=0;i<=180;i++){
      const t=(q+i/180)*Math.PI/2;ink(x+r*Math.cos(t),y+r*Math.sin(t));
    }
  }
  if(missing==='blocked')for(let i=142;i<=162;i++)ink(-23,i);
  for(const [x,y,r,s] of [[-21,162,-21,310],[-7,228,-7,240],[37,175,37,241],[21,237,86,237],
    [21,206,21,241],[49,210,44,241],[21,206,49,210],[81,209,81,219],[81,232,81,238],
    [66,210,81,210],[78,231,78,310]])level.structuralWalls!.push({a:p(x,y),b:p(r,s)});
  level.wardrobes=[174,191,210].map(y=>[p(-7,y),p(-7,y+18),p(-18,y+18),p(-18,y)]);
  level.doors!.push({a:p(51,210),b:p(66,212)});
  level.openings!.push({a:p(84,219),b:p(84,232)});
  level.footprints![0].splice(12,1,...[[85,212],[83,215],[83,217],[88,217],[88,231],
    [85,232],[85,238],[80,240],[80,310]].map(([x,y])=>p(x,y)));
  if(missing==='other')level.structuralWalls!.push({a:p(55,180),b:p(55,201)});
  return scene;
}

describe('Vestibule, dressing and adjacent WC',()=>{
  for(const angle of [0,.38])it('preserves both openings and squares the enclosure at '+angle,()=>{
    const {sheet,level,p}=adjacent('',angle),snapshot=JSON.stringify(level);
    const out=wellAccess(sheet,level);
    expect(out.halls?.[0].a.y).toBeCloseTo(p(-21.85,142.4).y,6);
    expect(out.halls?.[0].b.y).toBeCloseTo(p(-21.85,162).y,6);
    expect(out.slidingAccess?.[0].a.y).toBeCloseTo(p(37.8,183).y,6);
    expect(out.wardrobes).toHaveLength(5);
    expect(out.doors![0].a.y).toBeCloseTo(p(50.9,210.7).y,6);
    expect(out.doors![0].b.y).toBeCloseTo(p(66,210.7).y,6);
    expect(out.openings![1].casement).toBe(true);
    expect(insideRoom(p(86,220),out.footprints![0])).toBe(true);
    expect(insideRoom(p(86,242),out.footprints![0])).toBe(false);
    expect(out.fittings?.slice(-2).map(f=>f.kind)).toEqual(['wcBowl','vanityDouble']);
    expect(prepareVolumes([out],out.id)[0].fittings).toHaveLength(7);
    expect(JSON.stringify(level)).toBe(snapshot);
    expect(wellAccess(sheet,out)).toBe(out);
  });
  it('ends each return at the face of the next wall',()=>{
    const {sheet,level,p}=adjacent();
    const out=wellAccess(sheet,level);
    const walls=out.structuralWalls!.filter(e=>e.widthPct).map(({a,b,widthPct})=>{
      const dx=a.x===b.x?widthPct!/2:0,dy=a.y===b.y?widthPct!*4/7:0;
      return [Math.min(a.x,b.x)-dx,Math.min(a.y,b.y)-dy,Math.max(a.x,b.x)+dx,Math.max(a.y,b.y)+dy];
    });
    const overlap=([x,y,r,s]:number[],[l,t,u,v]:number[])=>
      Math.min(r,u)-Math.max(x,l)>1e-6&&Math.min(s,v)-Math.max(y,t)>1e-6;
    const gaps=[[-26,142.4,-5.7,162],[33,183,43,205],[50.9,207,66,214],[80,217.4,88,230.4],
      [-2,165,19,175],[-5.59,173.6,20.39,241]].map(([x,y,r,s])=>[p(x,y).x,p(x,y).y,p(r,s).x,p(r,s).y]);
    expect(walls.length).toBeGreaterThan(40);
    for(const [i,w] of walls.entries()){
      expect(walls.slice(i+1).filter(t=>overlap(t,w))).toEqual([]);
      expect(gaps.filter(t=>overlap(t,w))).toEqual([]);
    }
  });
  for(const reason of ['jamb','blocked','swing','other'])it('respects conflicting detail '+reason,()=>{
    const {sheet,level}=adjacent(reason),out=wellAccess(sheet,level);
    expect(out.slidingAccess).toBeUndefined();
    expect(out.halls?.length??0).toBe(['jamb','blocked'].includes(reason)?0:1);
    expect(out.wardrobes).toHaveLength(3);
    expect(out.openings).toBe(level.openings);
    expect(out.doors).toContain(level.doors!.at(-1));
  });
  it('requires both basins independently of the adjacent enclosure',()=>{
    const {sheet,level}=adjacent('sink');
    expect(wellAccess(sheet,level).fittings?.at(-1)?.kind).toBe('wcBowl');
  });
});

it('distinguishes a short tap from a full divider in the guest WC',()=>{
  const {level,sheet,p}=sample('basin');
  function mark(x:number,y:number){
    const t=p(x,y);
    sheet.pixels[Math.floor(t.y*7)*800+Math.floor(t.x*8)]=0xff000000;
  }
  for(let i=0;i<200;i++){
    mark(81,97+12*i/200);
    mark(78+4*i/200,103);
    if(i<65||i>140)mark(77.5,97+12*i/200);
  }
  const out=wellAccess(sheet,level);
  const basin=out.fittings?.find(f=>f.kind==='vanitySingle');
  expect(basin?.basinSpan?.[0]).toBeCloseTo(.18);
  expect(basin?.basinSpan?.[1]).toBeCloseTo(.60);
  expect(out.fittings?.some(f=>f.kind==='vanityDouble')).toBe(false);
  for(let i=0;i<80;i++)mark(75+4*i/80,103);
  expect(wellAccess(sheet,level).fittings?.some(f=>f.kind==='vanityDouble')).toBe(true);
});

it('keeps the shaft closed and requires a separate small swing for the access panel',()=>{
  const {sheet,level,p}=sample('',.24);
  const mark=(x:number,y:number)=>{
    const q=p(x,y);
    sheet.pixels[Math.floor(q.y*7)*sheet.width+Math.floor(q.x*8)]=0xff000000;
  };
  for(let i=0;i<100;i++){
    mark(-31+6*i/100,134.8);mark(-16,128+6*i/100);mark(-24,128+6*i/100);
  }
  const before=wellAccess(sheet,level);
  expect(before.wallHatches).toBeUndefined();
  for(let i=0;i<125;i++){
    const a=i*Math.PI/250;
    mark(-24.6-6.7*Math.cos(a),134.7-6.7*Math.sin(a));
  }
  const out=wellAccess(sheet,level);
  expect(out.wallHatches).toHaveLength(1);
  expect(out.structuralWalls).toEqual(before.structuralWalls);
  expect(out.doors).toEqual(before.doors);
});
