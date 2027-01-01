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
