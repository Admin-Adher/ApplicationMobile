import {describe,expect,it} from 'vitest';
import {auditVolume,type VolumeReport} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {tileOpenings} from '../vercel-app/app/web/plan-reserve-workspace/volume-tile-openings';

const p=(x:number,y:number)=>({x:(x+.5)/8,y:(y+.5)/8});
const line=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
function sample(){
  const sheet={width:800,height:800,pixels:new Uint32Array(800*800).fill(0xffffffff)};
  const fill=(x:number,y:number,r:number,b:number,white=false)=>{
    for(let i=y;i<=b;i++)sheet.pixels.fill(white?0xffffffff:0xff000000,i*800+x,i*800+r+1);
  };
  const frame=(x:number,y:number,r:number,b:number)=>{
    fill(x,y,r,y);fill(x,b,r,b);fill(x,y,x,b);fill(r,y,r,b);
  };
  frame(30,30,740,760);
  for(const [y,s] of [[90,1],[500,-1]]){
    fill(100,y,400,y);fill(100,y-10*s,400,y-10*s);
    for(let j=1;j<=4;j++){
      const x=100+j*60;
      fill(x,y-5*s-1,x,y-5*s+1);
      if(j<4)fill(x+21,y+3*s,x+39,y+3*s);
    }
  }
  for(const y of [70,707,710,714])fill(100,y,400,y);
  fill(106,358,106,486);fill(110,358,110,490);
  fill(100,486,106,486);fill(100,490,110,490);fill(100,490,100,500);
  fill(100,80,100,102);fill(100,102,108,102);
  frame(115,600,385,695);fill(330,600,330,695);
  const level:VolumeLevel={id:'a',label:'',width:800,height:800,rooms:[],pins:[],
    footprints:[box(30,30,740,760)],terracePools:[box(115,600,385,695)],
    poolShelves:[box(330,600,385,695)],
    kitchens:[{top:box(165,160,320,215),sink:box(270,175,300,200),seats:[]}],
    structuralWalls:[line(100,500,100,722),line(400,340,400,710),line(100,710,430,710),
      line(385,600,385,695),line(100,500,385,500),line(105,510,400,510),
      line(100,70,410,70),line(460,80,100,80),line(100,40,100,80),line(108,102,108,280)]};
  const report:VolumeReport={checked:14,repaired:1,remaining:1,
    issues:[{kind:'wall',status:'review',count:1},{kind:'door',status:'corrected',count:1}],
    sites:[{kind:'wall',status:'review',...p(110,460)},{kind:'door',status:'corrected',...p(560,221)}]};
  return {sheet,level,report,fill,run:()=>tileOpenings(sheet,level,report,{},auditVolume)};
}

describe('opposed glazing in a finish drawing',()=>{
  it('replaces the measured tracks, keeps solid extensions and rechecks the offset jamb',()=>{
    const {level,run,report,sheet}=sample();
    const before=structuredClone(level),out=run(),walls=out.level.structuralWalls;
    expect(out.level.sliders).toMatchObject([{...line(100,85,400,85),panels:5},{...line(100,505,400,505),panels:5}]);
    expect(out.level.rails).toEqual([line(100,70,400,70),line(100,710,400,710)]);
    expect(walls).not.toContainEqual(line(385,600,385,695));
    expect(walls).not.toContainEqual(line(100,500,385,500));
    expect(walls).toEqual(expect.arrayContaining([line(400,80,460,80),line(400,710,430,710),
      line(100,80,100,102),line(100,102,108,102),line(100,488,100,500)]));
    expect(out.level.kitchens).toBe(level.kitchens);
    expect(out.level.poolShelves).toBe(level.poolShelves);
    expect(out.report).toMatchObject({remaining:0,repaired:2,sites:[
      {kind:'wall',status:'corrected',...p(110,460)},report.sites![1]]});
    expect(level).toEqual(before);
    expect(tileOpenings(sheet,out.level,out.report,{},auditVolume).level).toBe(out.level);
  });
  it.each(['rail','joint','arrow','solid','return','crossing','door','site'] as const)('rejects ambiguous evidence (%s)',kind=>{
    const {level,run,fill,report}=sample();
    if(kind==='rail')fill(140,90,240,90,true);
    if(kind==='joint')fill(216,501,224,509,true);
    if(kind==='arrow')fill(235,92,265,94,true);
    if(kind==='solid')fill(100,500,400,510);
    if(kind==='return')fill(102,490,109,490,true);
    if(kind==='crossing')level.structuralWalls!.push(line(180,420,180,505));
    if(kind==='door')level.doors=[line(108,420,108,451)];
    if(kind==='site')Object.assign(report.sites![0],p(600,150));
    expect(run().level).toBe(level);
  });
  it('preserves a thick pool wall and a solid outer parapet',()=>{
    const {run,fill}=sample();
    fill(382,600,388,695);fill(100,707,400,714);
    const {level}=run();
    expect(level.sliders).toHaveLength(2);
    expect(level.structuralWalls).toEqual(expect.arrayContaining([line(385,600,385,695),line(100,710,430,710)]));
  });
  it('honours a pending watch or any new issue in the independent second audit',()=>{
    const {sheet,level,report}=sample();
    expect(tileOpenings(sheet,level,report,{watch:['wall']},auditVolume).level).toBe(level);
    expect(tileOpenings(sheet,level,report,{},()=>({level,report}))).toEqual({level,report});
  });
});
