import {describe,expect,it} from 'vitest';
import {alignedJunctions} from '../vercel-app/app/web/plan-reserve-workspace/volume-aligned-junctions';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(angle=0){
  const width=2000,height=1200,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(a:number,b:number)=>({x:(1000+c*a-s*b)/20,y:(500+s*a+c*b)/12});
  const bar=(a:number,b:number,d:number,e:number)=>({a:p(a,b),b:p(d,e),widthPct:.2});
  const rect=(a:number,b:number,d:number,e:number)=>[p(a,b),p(d,b),p(d,e),p(a,e)];
  const fill=(a:number,b:number,d:number,e:number,color=0xff121212)=>{
    for(let x=a;x<d;x+=.5)for(let y=b;y<e;y+=.5){
      const q=p(x,y);pixels[Math.floor(q.y*12)*width+Math.floor(q.x*20)]=color;
    }
  };
  fill(4,-155,6,205);fill(0,100,2,205);
  for(const at of [-52,-4,30,104])fill(-49,at-2,3,at+2);
  const level:VolumeLevel={id:'sample',label:'',width,height,pins:[],rooms:[],
    footprints:[rect(-290,-170,6,270)],terracePools:[rect(-175,210,-85,230)],
    rails:[{...bar(-270,244,-4,244),lip:true},{...bar(-270,258,-4,258),lip:true}],
    doors:[bar(0,0,0,24),bar(-50,0,-50,24),bar(-36,-32,-20,-32),bar(-36,82,-20,82)],
    openings:[bar(5,-23,5,-12),bar(1,45,1,55)],
    sliders:[bar(-80,-150,-4,-150),bar(-79,205,-4,205),bar(-186,153,-80,153),bar(-270,195,-190,195)],
    beds:[rect(-45,123,-2,172)],fittings:[{kind:'vanitySingle',room:'',ring:rect(-14,-29,-1,-8)},
      {kind:'vanitySingle',room:'',ring:rect(-14,38,-1,76)}],
    structuralWalls:[
      bar(3,-150,3,-52),bar(5,-58,5,-23),bar(5,-12,5,4),bar(1,24,1,45),bar(1,55,1,108),
      bar(3,104,3,140),bar(3,155,3,205),
      bar(-50,-52,3,-52),bar(-50,-3,5,-5),bar(-50,30,1,30),bar(-50,105,3,103),
      bar(-50,-52,-50,-29),bar(-50,-14,-50,0),bar(-50,24,-48,48),bar(-48,65,-50,105),
      bar(-50,-32,-36,-32),bar(-20,-32,1,-32),bar(-50,82,-36,82),bar(-20,82,1,82),
      bar(-190,170,-188,179),
    ]};
  return {sheet:{width,height,pixels},level,bar,fill};
}
describe('Local wall axes near an access bridge',()=>{
  for(const yaw of [0,.45,-.29])it('joins the printed face, retains access and registers local finishes '+yaw,()=>{
    const {sheet,level}=drawing(yaw);
    const before=JSON.stringify(level),out=alignedJunctions(sheet,level);
    expect(out).not.toBe(level);
    expect(out.structuralWalls).toHaveLength(level.structuralWalls!.length-1);
    expect(out.doors).toHaveLength(4);
    expect(out.openings).toHaveLength(2);
    expect(out.structuralWalls![1].b).toEqual(out.openings![0].a);
    expect(out.structuralWalls![0].b).toEqual(out.structuralWalls![1].a);
    expect(out.structuralWalls!.at(-1)).toBe(level.structuralWalls!.at(-1));
    expect(out.measuredFloors?.patches.filter(t=>t.finish==='bath')).toHaveLength(2);
    expect(out.measuredFloors?.patches.every(t=>t.localGrid)).toBe(true);
    expect(JSON.stringify(level)).toBe(before);
    expect(alignedJunctions(sheet,out)).toBe(out);
  });
  it('never bridges a real door, glazing or an access shown behind the bed',()=>{
    const {sheet,level,bar}=drawing();
    for(const key of ['doors','openings','sliders','slidingAccess','thresholds'] as const){
      const input={...level,[key]:[...level[key]??[],bar(3,140,3,155)]};
      expect(alignedJunctions(sheet,input)).toBe(input);
    }
  });
  it('requires an uninterrupted print across the suspected dimension gap',()=>{
    const {sheet,level,fill}=drawing();
    fill(-3,141,10,154,0xffffffff);
    expect(alignedJunctions(sheet,level)).toBe(level);
    fill(-3,141,10,154,0xff0000ee);
    expect(alignedJunctions(sheet,level)).toBe(level);
  });
  it('follows a double return only up to the printed transverse cap',()=>{
    const {sheet,level,bar,fill}=drawing();
    level.structuralWalls!.push(bar(-4,205,3,205),bar(-6,205,-6,243));
    fill(-7,205,-5,260);
    fill(2,205,6,260);
    const open=alignedJunctions(sheet,level);
    fill(-7,257,6,259);
    const closed=alignedJunctions(sheet,level);
    expect(closed.structuralWalls!.length).toBe(open.structuralWalls!.length+2);
    expect(closed.structuralWalls!.at(-2)!.b.y).toBeCloseTo(bar(0,0,0,258).b.y);
    const blocked=alignedJunctions(sheet,{...level,openings:[...level.openings!,bar(4,225,4,236)]});
    expect(blocked.structuralWalls).toHaveLength(open.structuralWalls!.length);
  });
  it('leaves a separate floor and unmatched wet rooms alone',()=>{
    const {sheet,level}=drawing();
    for(const input of [{...level,rails:[]},{...level,fittings:level.fittings!.slice(0,1)},
      {...level,openings:[]},{...level,structuralWalls:[]}])expect(alignedJunctions(sheet,input)).toBe(input);
  });
});
