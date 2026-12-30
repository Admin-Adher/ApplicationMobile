import {describe,expect,it} from 'vitest';
import {doorSpans} from '../vercel-app/app/web/plan-reserve-workspace/volume-doors';
import {entranceSpans} from '../vercel-app/app/web/plan-reserve-workspace/volume-entrance';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function entry(angle=0,side=1,omit='',reversed=false){
  const width=2000,height=340,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),radius=23;
  const point=(t:number,d:number)=>({x:(210.5+t*c-side*d*s)*100/width,y:(170.5+t*s+side*d*c)*100/height});
  const ends=[point(8,0),point(42,0)];
  const wall={a:ends[reversed?1:0],b:ends[reversed?0:1]};
  for(let i=-54;i<=54;i++)for(let j=-54;j<=54;j++){
    const t=i*c+j*s,d=side*(j*c-i*s);
    const jamb=omit!=='stop'&&t>=radius+2&&t<=radius+6&&Math.abs(d)<9;
    const hinge=omit!=='hinge'&&t>=-6&&t<=-2&&Math.abs(d)<9;
    const leaf=omit!=='leaf'&&Math.abs(t)<.85&&d>0&&d<=radius+3;
    const sill=t>=-6&&t<=42&&(Math.abs(d)<.83||omit!=='second'&&Math.abs(d-3)<.83);
    const arc=omit!=='arc'&&t>=0&&d>=3&&Math.abs(Math.hypot(t,d-3)-radius)<.8;
    const blocked=omit==='blocked'&&t>1&&t<radius&&d< -4&&d> -19;
    if(jamb||hinge||sill||leaf||arc||blocked)pixels[(j+170)*width+i+210]=0xff111111;
  }
  const level:VolumeLevel={id:'s',label:'L',width,height,rooms:[],pins:[],structuralWalls:[wall],
    footprints:[[point(-40,-45),point(60,-45),point(60,45),point(-40,45)]]};
  return {sheet:{width,height,pixels},wall,point,level};
}

describe('Entrance with a double sill and an incomplete wall trace',()=>{
  it.each([[0,1],[.22,1],[-.37,-1],[Math.PI/2,-1]])('keeps the original jambs on rotation %s, side %s',(angle,side)=>{
    for(const reversed of [false,true]){
      const {sheet,wall,level,point}=entry(angle,side,'',reversed);
      const result=auditVolume(sheet,level);
      expect(result.level.doors).toHaveLength(1);
      const gap=result.level.doors![0];
      const distance=(a:typeof wall.a,b:typeof wall.a)=>Math.hypot((a.x-b.x)*20,(a.y-b.y)*3.4);
      expect(distance(gap.a,point(reversed?23:0,0))).toBeLessThan(2);
      expect(distance(gap.b,point(reversed?0:23,0))).toBeLessThan(2);
      expect(result.level.structuralWalls).toHaveLength(1);
      const remnant=result.level.structuralWalls![0];
      expect(reversed?remnant.a:remnant.b).toEqual(point(42,0));
      expect(auditVolume(sheet,result.level).report.repaired).toBe(0);
    }
  });
  it.each(['arc','leaf','second','hinge','stop','blocked'])('leaves the stub intact without trustworthy evidence (%s)',omit=>{
    const {sheet,wall}=entry(0,1,omit);
    expect(doorSpans(sheet,wall)).toEqual([]);
  });
  it('checks the full threshold including its already open end',()=>{
    const {sheet,level,wall,point}=entry();
    const box=[point(3,-2),point(6,-2),point(6,2),point(3,2)];
    const crossing={a:point(5,-16),b:point(5,16)};
    for(const extra of [{footprints:[...level.footprints!,box]},{stairs:[box]},{beds:[box]},
      {sliders:[crossing]},{structuralWalls:[wall,crossing]}]){
      const result=auditVolume(sheet,{...level,...extra});
      expect(result.level.doors).toBeUndefined();
      expect(result.level.structuralWalls).toContain(wall);
    }
    expect(auditVolume(sheet,level,{watch:['door']}).level).toBe(level);
    expect(auditVolume(sheet,level,{conservative:true}).level).toBe(level);
  });
});

// The open leaf and the threshold meet at the same hinge. A quarter
// circle alone therefore cannot tell which wall may be opened.
function corner(angle:number,omit=''){
  const width=2000,height=340,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),radius=22;
  const point=(t:number,d:number)=>({x:(280.5+t*c-d*s)*100/width,y:(160.5+t*s+d*c)*100/height});
  const wall={a:point(-7,0),b:point(37,0)};
  const cross={a:point(-4,-12),b:point(-4,39)};
  for(let i=-54;i<=54;i++)for(let j=-54;j<=54;j++){
    const t=i*c+j*s,d=j*c-i*s;
    const jamb=t>=radius+1&&t<=radius+5&&Math.abs(d)<=7;
    const sill=t>=0&&t<37&&Math.abs(d)<1.4;
    const face=Math.abs(t+3.5)<1.3||omit!=='back'&&Math.abs(t+7.5)<1.3;
    const leaf=omit!=='leaf'&&Math.abs(t)<.72&&d>=0&&d<=radius;
    const stop=d>=radius+2&&d<=radius+5&&t>=-10&&t<=3;
    const arc=t>=0&&d>=0&&Math.abs(Math.hypot(t,d)-radius)<.75;
    if(jamb||sill||leaf||stop||face||arc)pixels[(j+160)*width+i+280]=0xff111111;
  }
  const level:VolumeLevel={id:'s',label:'L',width,height,rooms:[],pins:[],structuralWalls:[wall,cross],
    footprints:[[point(-50,-45),point(55,-45),point(55,55),point(-50,55)]]};
  return {sheet:{width,height,pixels},wall,cross,level,point};
}

describe('Entrance with a leaf parked against a perpendicular wall',()=>{
  it.each([0,.2,Math.PI/2])('opens the compact threshold only, rotation %s',angle=>{
    const {sheet,wall,cross,level,point}=corner(angle);
    expect(doorSpans(sheet,cross)).toEqual([]);
    expect(entranceSpans(sheet,wall,[])).toHaveLength(1);
    const result=auditVolume(sheet,level);
    expect(result.level.structuralWalls).toContainEqual(cross);
    expect(result.level.doors).toHaveLength(1);
    const gap=result.level.doors![0];
    const distance=(a:typeof wall.a,b:typeof wall.a)=>Math.hypot((a.x-b.x)*20,(a.y-b.y)*3.4);
    expect(distance(gap.a,point(0,0))).toBeLessThan(2);
    expect(distance(gap.b,point(22,0))).toBeLessThan(2);
  });
  it.each(['back','leaf'])('does not infer a compact threshold without the %s',omit=>{
    const {sheet,wall}=corner(0,omit);
    expect(entranceSpans(sheet,wall,[])).toEqual([]);
  });
});
