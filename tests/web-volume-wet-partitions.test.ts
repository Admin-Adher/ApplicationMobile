import {describe,expect,it} from 'vitest';
import {wetPartitions} from '../vercel-app/app/web/plan-reserve-workspace/volume-wet-partitions';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

// Artificial symbols in a local coordinate system, independent of sheet orientation.
function sample(mode='',angle=0,reflection=1){
  const width=2000,height=360,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(210.5+c*x-s*y*reflection)*100/width,y:(141.5+s*x+c*y*reflection)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
  const box=(x:number,dx:number,dy:number)=>[p(x-dx,-dy),p(x+dx,-dy),p(x+dx,dy),p(x-dx,dy)];
  for(let i=-106;i<=106;i++)for(let j=-106;j<=106;j++){
    const x=i*c+j*s,y=(j*c-i*s)*reflection;
    const dx=Math.abs(x-27);
    const blade=mode!=='leaf'&&y>=16&&y<=32&&dx<.92;
    const arcs=mode!=='arc'&&(x>27||mode!=='one')&&y<=32&&Math.abs(Math.hypot(dx,y-32)-16)<.83;
    const sill=mode!=='sill'&&Math.abs(y-32)<.94&&dx<=16;
    const wall=mode!=='wall'&&(y<=16&&y>=-17||y>32&&y<=39)&&Math.abs(dx-1.6)<1;
    const track=(t:number,d:number,a:number,b:number)=>{
      if(Math.abs(d)>3.6)return false;
      if(t<a||t>b)return true;
      return mode==='solid'||mode!=='void'&&Math.abs(d)<1.2;
    };
    const pocket=x>=-40&&x<=82&&track(x,y-38,-9,10);
    const side=mode!=='lateral'&&y>=39&&y<=91&&track(y,x-16,46,66);
    if(blade||arcs||sill||wall||pocket||side)pixels[(141+j)*width+i+210]=0xff090909;
  }
  const sheet={width,height,pixels};
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],rooms:[],footprints:[],
    structuralWalls:[line(82,39,-40,39),line(-40,-17,82,-17),line(16,91,-4,91)],
    basins:[box(-10,6,4),box(10,6,4)],baths:[box(53,18,8)],doors:[line(-4,91,-22,91)]};
  return {sheet,level,p,line};
}

describe('Wet partitions in the fixture frame',()=>{
  it.each([0,.31,-.67,Math.PI/2])('joins one pivot and two independent pocket tracks at angle %s',angle=>{
    for(const mirror of [-1,1]){
      const {sheet,level,p}=sample('',angle,mirror);
      const result=wetPartitions(sheet,level,()=>true);
      expect(result.doors).toHaveLength(1);
      expect(result.sliding).toHaveLength(2);
      expect(result.walls).toHaveLength(8);
      expect(level.structuralWalls).toHaveLength(3);
      const near=(a:typeof result.doors[0]['a'],x:number,y:number)=>
        Math.hypot((a.x-p(x,y).x)*20,(a.y-p(x,y).y)*3.6);
      expect(near(result.doors[0].b,27,32)).toBeLessThan(2);
      expect(near(result.doors[0].a,27,16)).toBeLessThan(2);
      expect(near(result.sliding[0].a,-9,39)).toBeLessThan(3);
      expect(near(result.sliding[1].b,16,66)).toBeLessThan(3);
      const again=wetPartitions(sheet,{...level,structuralWalls:result.walls,
        doors:[...level.doors!,...result.doors],slidingAccess:result.sliding},()=>true);
      expect(again.walls).toBe(result.walls);
      expect(again.doors).toEqual([]);
      expect(again.sliding).toEqual([]);
    }
  });
  it.each(['wall','one','arc','sill','leaf'])('does not infer a partition without the full symbol (%s)',mode=>{
    const {sheet,level}=sample(mode);
    expect(wetPartitions(sheet,level,()=>true).walls).toBe(level.structuralWalls);
  });
  it.each(['solid','lateral','void'])('does not open a pocket without paired supported tracks (%s)',mode=>{
    const {sheet,level}=sample(mode);
    const {doors,sliding,walls}=wetPartitions(sheet,level,()=>true);
    expect(doors).toHaveLength(1);
    expect(sliding).toHaveLength(0);
    expect(walls[0]).toBe(level.structuralWalls![0]);
  });
  it('respects obstruction tests, overlapping glazing and existing passages',()=>{
    const {sheet,level,line}=sample();
    expect(wetPartitions(sheet,level,()=>false).walls).toBe(level.structuralWalls);
    const sliders=[line(27,10,27,34)];
    expect(wetPartitions(sheet,{...level,sliders},()=>true).doors).toEqual([]);
    const passages=[line(-6,39,14,39)];
    expect(wetPartitions(sheet,{...level,passages},()=>true).sliding).toEqual([]);
    expect(wetPartitions(sheet,{...level,doors:[]},()=>true).sliding).toEqual([]);
  });
});
