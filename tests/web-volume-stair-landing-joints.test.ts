import {describe,expect,it} from 'vitest';
import type { VolumeLevel } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import { stairLandingJoints } from '../vercel-app/app/web/plan-reserve-workspace/volume-stair-landing-joints';

function drawing(sign=1,transpose=false,omit=''){
  const width=2000,height=480,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const xy=(x:number,y:number)=>transpose?[420+y,250+sign*x]:[420+sign*x,250+y];
  const point=(x:number,y:number)=>{
    const [u,v]=xy(x,y);
    return {x:(u+.5)*100/width,y:(v+.5)*100/height};
  };
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const side=line(31,-120,31,0),face=line(42,-132,42,124);
  const bar=line(-14,38,42,38),short=line(.7,12,-.4,38);
  const other=line(-14,38,-14,105);
  const level:VolumeLevel={id:'s',label:'S',width,height,pins:[],rooms:[],
    footprints:[[point(-75,-132),point(42,-132),point(42,124),point(-75,124)]],
    stairs:[[point(0,-120),point(28,-120),point(28,0),point(0,0)]],
    stairRuns:[{steps:15}],structuralWalls:[side,face,bar,short,other]};
  for(let y=-130;y<=90;y++)for(let x=-15;x<=44;x++){
    const angle=Math.atan2(x,38-y);
    const arc=Math.abs(Math.hypot(x,38-y)-22)<.7&&
      ((angle>.06&&angle<.34)||(angle>.58&&angle<.94)||(angle>1.21&&angle<1.53));
    const outsideAngle=Math.atan2(42-x,21-y);
    const outsideArc=outsideAngle>.025&&outsideAngle<1.53&&Math.abs(Math.hypot(42-x,21-y)-21)<.75;
    const ink=(x===31&&y<=0)||x===42||
      ((omit==='entry'||omit==='no-leaf')&&outsideArc)||
      ((omit==='entry'||omit==='no-arc')&&y===21&&x>=21&&x<=42)||
      (omit!=='sill'&&y===38)||(omit!=='lining'&&x===0&&y>=0&&y<=38)||
      (omit!=='bridge'&&y===0&&x>=31&&x<=42)||
      (omit!=='swing'&&arc)||(x===22&&y>=29&&y<=38)||
      (omit==='clearance'&&x>0&&x<22&&y>=40&&y<=55);
    if(ink){
      const [u,v]=xy(x,y);
      pixels[v*width+u]=0xff111111;
    }
  }
  return {sheet:{width,height,pixels},level,side,face,bar,short,other,line,point};
}

describe('Evidence for a door and returns at a stair landing',()=>{
  it.each([[1,false],[-1,false],[1,true],[-1,true]] as const)('uses the flight frame for mirror %s, transposed %s',(sign,transpose)=>{
    const {sheet,level,side,face,other,line,point}=drawing(sign,transpose);
    const before=JSON.stringify(level);
    const result=stairLandingJoints(sheet,level)!;
    expect(result).toBeDefined();
    expect(result.entry).toBeUndefined();
    expect(result.walls).toHaveLength(7);
    expect(result.walls).toEqual(expect.arrayContaining([side,face,other]));
    const expected=line(0,38,22,38);
    const near=(a:typeof expected.a,b:typeof expected.a)=>Math.hypot((a.x-b.x)*20,(a.y-b.y)*4.8);
    expect(near(result.gap.a,expected.a)).toBeLessThan(.01);
    expect(near(result.gap.b,expected.b)).toBeLessThan(1.1);
    expect(result.walls.some(l=>near(l.a,side.b)<.01&&near(l.b,point(42,0))<.01)).toBe(true);
    expect(result.walls.some(l=>near(l.a,point(0,0))<.01&&l.b===result.gap.a)).toBe(true);
    expect(result.walls.some(l=>l.a===result.gap.b)).toBe(true);
    expect(JSON.stringify(level)).toBe(before);
    expect(stairLandingJoints(sheet,{...level,structuralWalls:result.walls})).toBeUndefined();
  });
  it.each(['swing','bridge','sill','lining','clearance'])('declines the whole repair without %s',missing=>{
    const {sheet,level}=drawing(1,false,missing);
    expect(stairLandingJoints(sheet,level)).toBeUndefined();
  });
  it('protects an existing opening, a crossing partition and ambiguous outer faces',()=>{
    const {sheet,level,line}=drawing();
    expect(stairLandingJoints(sheet,{...level,doors:[line(0,38,22,38)]})).toBeUndefined();
    for(const extra of [line(37,-132,37,120),line(12,6,12,65)]) {
      expect(stairLandingJoints(sheet,{...level,structuralWalls:[...level.structuralWalls!,extra]})).toBeUndefined();
    }
    expect(stairLandingJoints(sheet,{...level,stairRuns:[]})).toBeUndefined();
    expect(stairLandingJoints({...sheet,height:200},level)).toBeUndefined();
  });
  it('cuts the existing facade only when a second independent swing is visible',()=>{
    for(const mode of ['entry','no-leaf','no-arc']){
      const {sheet,level,face,point}=drawing(-1,true,mode);
      const slab=JSON.stringify(level.footprints);
      const out=stairLandingJoints(sheet,level)!;
      expect(out.gap).toBeDefined();
      expect(JSON.stringify(level.footprints)).toBe(slab);
      if(mode==='entry'){
        expect(out.walls).not.toContain(face);
        const entry=out.entry!;
        expect(entry.a.x).toBeCloseTo(point(42,0).x,8);
        expect(entry.b.x).toBeCloseTo(point(42,21).x,1);
        expect(entry.b.y).toBeCloseTo(entry.a.y,8);
        expect(out.walls.some(l=>l.b===entry.a)).toBe(true);
        expect(out.walls.some(l=>l.a===entry.b)).toBe(true);
      }else{
        expect(out.entry).toBeUndefined();
        expect(out.walls).toContain(face);
      }
    }
  });
  it('vetoes changes across posts, rails, trim, equipment and slab holes',()=>{
    const {sheet,level,point,line}=drawing(1,false,'entry');
    for(const k of ['posts','rails','jambs','panelTracks','thresholds','swingPairs','sliders'])
      expect(stairLandingJoints(sheet,{...level,[k]:[line(35,-5,35,3)]})).toBeUndefined();
    const box=[point(-1,4),point(1,4),point(1,6),point(-1,6)];
    for(const k of ['basins','wardrobes','beds','baths','insetCounters','toilets'])
      expect(stairLandingJoints(sheet,{...level,[k]:[box]})).toBeUndefined();
    expect(stairLandingJoints(sheet,{...level,footprints:[...level.footprints!,box]})).toBeUndefined();
    expect(stairLandingJoints(sheet,{...level,footprints:[]})).toBeUndefined();
  });
});
