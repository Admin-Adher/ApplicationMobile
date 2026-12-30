import {describe,expect,it} from 'vitest';
import {doorSpans} from '../vercel-app/app/web/plan-reserve-workspace/volume-doors';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(angle:number,reverse=false,omit=''){
  const width=2000,height=360,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),radius=22;
  const pt=(t:number,d:number)=>({x:(210.5+t*c-d*s)*100/width,y:(170.5+t*s+d*c)*100/height});
  const sill={a:pt(-33,-.4),b:pt(58,-.4)};
  const tilted=(t:number)=>pt(t,.1-(t-radius/2)*.08);
  const swing={a:tilted(-31),b:tilted(53)};
  for(let i=-54;i<=54;i++)for(let j=-54;j<=54;j++){
    const t=i*c+j*s,d=j*c-i*s;
    const jamb=Math.abs(d)<6&&(t>=radius+1&&t<=radius+6||t>=-6&&t<=-1);
    const leaf=omit!=='leaf'&&Math.abs(t)<.85&&d>0&&d<=radius+3;
    const threshold=Math.abs(d)<1.25||Math.abs(d-4)<.75;
    const arc=omit!=='arc'&&t>=0&&d>=3&&Math.abs(Math.hypot(t,d-3)-radius)<.8;
    if(jamb||threshold||leaf||arc)pixels[(j+170)*width+i+210]=0xff111111;
  }
  const level:VolumeLevel={id:'s',label:'L',width,height,rooms:[],pins:[],structuralWalls:reverse?[swing,sill]:[sill,swing],
    footprints:[[pt(-50,-45),pt(65,-45),pt(65,45),pt(-50,45)]]};
  return {sheet:{width,height,pixels},sill,swing,level,pt};
}

describe('Crossing traces of one printed door',()=>{
  it.each([0,.16,.51,Math.PI/2])('opens the two independently supported spans once at %s',angle=>{
    for(const reverse of [false,true]){
      const {sheet,level,sill,swing}=sample(angle,reverse);
      expect(doorSpans(sheet,sill)[0]?.threshold).toBeDefined();
      const cut=doorSpans(sheet,swing)[0];
      expect(cut).toBeDefined();
      expect(cut.threshold).toBeUndefined();
      const result=auditVolume(sheet,level);
      expect(result.report.remaining).toBe(0);
      expect(result.report.repaired).toBe(1);
      expect(result.level.doors).toHaveLength(1);
      expect(result.level.structuralWalls).toHaveLength(4);
      const parts=result.level.structuralWalls!.slice(reverse?2:0,reverse?4:2);
      expect(parts[0].a).toEqual(sill.a);
      expect(parts[1].b).toEqual(sill.b);
      expect(Math.hypot((parts[1].a.x-parts[0].b.x)*20,(parts[1].a.y-parts[0].b.y)*3.6)).toBeCloseTo(22,-1);
      expect(auditVolume(sheet,result.level).report.repaired).toBe(0);
    }
  });
  it.each(['leaf','arc'])('retains the wall without a printed %s',omit=>{
    const {sheet,level,sill}=sample(0,false,omit);
    expect(auditVolume(sheet,level).level.structuralWalls).toContain(sill);
  });
  it('respects real partitions, furniture, stair openings and review options',()=>{
    const {sheet,level,sill,swing,pt}=sample(0);
    const crossing={a:pt(12,-18),b:pt(12,18)};
    const box=[pt(8,-5),pt(15,-5),pt(15,5),pt(8,5)];
    for(const extra of [{structuralWalls:[sill,swing,crossing]},{beds:[box]},{stairs:[box]},
      {footprints:[...level.footprints!,box]},{sliders:[crossing]}])
      expect(auditVolume(sheet,{...level,...extra}).level.structuralWalls).toContain(sill);
    expect(auditVolume(sheet,level,{watch:['door']}).level).toBe(level);
    expect(auditVolume(sheet,level,{watch:['wall']}).level).toBe(level);
    expect(auditVolume(sheet,level,{conservative:true}).level).toBe(level);
  });
});
