import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {vanityJoints} from '../vercel-app/app/web/plan-reserve-workspace/volume-vanity-joints';

function draw(angle=0,hand=1,omit=''){
  const width=2000,height=420,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const at=(x:number,y:number)=>({x:(225.5+c*x-s*y*hand)/20,y:(172.5+s*x+c*y*hand)/4.2});
  const rect=(x:number,y:number,u:number,v:number)=>[at(x,y),at(x,v),at(u,v),at(u,y)];
  const line=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  const doors=[line(10,-24,25,-24),line(12,24,28,24)];
  const walls=[line(10,-24,-14,-23),line(25,-24,38,-25),line(-36,23,12,24),
    line(37,25,28,24),line(34,-55,34,90),line(-64,-94,-64,85),
    line(-14,-23,-14,-9),line(-14,-9,-59,-9),line(-11,-89,-11,-23),
    line(-9,-23,-9,24)];
  const level:VolumeLevel={width,height,id:'floor',label:'',pins:[],rooms:[],doors,
    footprints:[rect(-83,-102,96,98)],structuralWalls:walls,
    basins:[rect(-4,-15,4,-5),rect(-4,5,4,15)],baths:[rect(-50,28,-33,64)],
    stairs:[rect(-55,-89,-18,-16)]};
  for(let i=-100;i<100;i++)for(let j=-100;j<100;j++){
    const x=i*c+j*s,y=(j*c-i*s)*hand;
    const lintel=Math.abs(y+24)<1.9&&x>-16&&x<40;
    const sill=Math.abs(y-24)<1.9&&x>-58&&x<40&&(omit!=='sill'||x>-40||x<-47);
    const flight=Math.abs(y+9)<1.8&&x>=-66&&x<=-7&&(omit!=='step'||x>-59);
    const back=(Math.abs(x+14)<1.4||Math.abs(x+9)<1.4)&&y>-25&&y<24;
    const leg=Math.abs(x+55)<1.7&&y>22&&y<61&&(omit!=='leg'||y<39||y>46);
    const column=Math.max(Math.abs(x+60),Math.abs(y-59));
    if(omit!=='blank'&&(sill||lintel||flight||back||leg))pixels[width*(172+j)+225+i]=0xff090909;
    if(omit!=='pier'&&column<5.8)pixels[width*(172+j)+225+i]=column<4.2?0xff808080:0xff101010;
  }
  return {sheet:{width,height,pixels},level,at,line,rect,walls};
}

describe('Printed wall junctions beside paired bowls',()=>{
  it.each([0,.36,-.57,Math.PI/2])('aligns in the local door frame at %s radians',angle=>{
    for(const direction of [1,-1]){
      const {level,at,sheet,walls}=draw(angle,direction);
      const before=JSON.stringify(level);
      const fit=vanityJoints(sheet,level)!;
      expect(JSON.stringify(level)).toBe(before);
      const near=(a:ReturnType<typeof at>,b:ReturnType<typeof at>)=>Math.hypot(a.x-b.x,a.y-b.y)<1e-6;
      for(const [i,y] of [-24,24].entries()){
        const gap=level.doors![i];
        for(const tip of [gap.a,gap.b]){
          const sides=fit.walls.filter(k=>near(k.a,tip)||near(k.b,tip));
          expect(sides).toHaveLength(1);
          const other=near(sides[0].a,tip)?sides[0].b:sides[0].a;
          const dx=(other.x-tip.x)*20,dy=(other.y-tip.y)*4.2;
          expect(dx*Math.sin(angle)-dy*Math.cos(angle)).toBeCloseTo(0,6);
          if(tip===gap.b)expect(near(other,at(34,y))).toBe(true);
        }
      }
      expect(fit.walls.some(l=>near(l.a,at(-64,-9))&&near(l.b,at(-9,-9)))).toBe(true);
      expect(fit.walls).not.toContain(walls[6]);
      expect(fit.added).toHaveLength(1);
      const corner=fit.walls.find(k=>near(k.b,level.doors![1].a))!.a;
      expect(Math.hypot((corner.x-at(-55,24).x)*20,(corner.y-at(-55,24).y)*4.2)).toBeLessThan(1.6);
      expect(fit.walls.some(k=>near(k.a,corner)&&near(k.b,fit.added[0].b))).toBe(true);
      expect(vanityJoints(sheet,{...level,posts:fit.added,structuralWalls:fit.walls})).toBeUndefined();
    }
  });
  it.each(['leg','pier','sill','blank'])('leaves the bath open without continuous proof (%s)',omit=>{
    const {sheet,level}=draw(0,1,omit);
    expect(vanityJoints(sheet,level)?.added??[]).toHaveLength(0);
  });
  it.each(['doors','slidingAccess','passages','openings','sliders','posts'] as const)('protects %s along the return',field=>{
    const {sheet,level,line}=draw();
    const fixed=[...level[field]??[],line(-55,32,-55,43)];
    const fitted=vanityJoints(sheet,{...level,[field]:fixed});
    expect(fitted?.added??[]).toHaveLength(0);
  });
  it('does not cross a void or extend a landing through missing ink',()=>{
    const {sheet,level,rect,walls}=draw(0,1,'step');
    level.footprints!.push(rect(-57,32,-53,43));
    const fit=vanityJoints(sheet,level);
    expect(fit?.added??[]).toHaveLength(0);
    expect(fit?.walls??walls).toContain(walls[7]);
  });
  it('requires a pair, two doors, a valid raster and unique adjoining wall ends',()=>{
    const {sheet,level,walls}=draw();
    for(const input of [{...level,basins:level.basins!.slice(0,1)},{...level,doors:level.doors!.slice(1)},
      {...level,structuralWalls:[...walls,walls[0],walls[2]]}])expect(vanityJoints(sheet,input)).toBeUndefined();
    expect(vanityJoints({...sheet,height:0},level)).toBeUndefined();
  });
});
