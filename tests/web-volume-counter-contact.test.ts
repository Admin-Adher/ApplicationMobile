import {describe,expect,it} from 'vitest';
import {counterContact} from '../vercel-app/app/web/plan-reserve-workspace/volume-counter-contact';
import {initialCamera,insideRoom,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {vanityTops,lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function example(angle=0,mirror=1,missing='',single=false){
  const width=2000,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(195.5+c*x-s*y*mirror)/20,y:(230.5+s*x+c*y*mirror)/5});
  const rect=(x:number,y:number,u:number,v:number)=>[point(x,y),point(x,v),point(u,v),point(u,y)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const low=single?-14:-27,high=single?15:31;
  const walls=[line(-12,-54,-12,56),line(-12,low,15,low),line(-12,high,12,high)];
  const bowls=single?[rect(-4,-6,4,6)]:[rect(-4,-16,4,-4),rect(-4,4,4,16)];
  const level:VolumeLevel={id:'sheet',label:'',pins:[],rooms:[],width,height,structuralWalls:walls,
    doors:[line(12,high,28,high)],basins:bowls,footprints:[rect(-50,-70,50,70)]};
  for(let i=-70;i<=70;i++)for(let j=-70;j<=70;j++){
    const x=i*c+j*s,y=(j*c-i*s)*mirror;
    const lip=missing!=='lip'&&Math.abs(x-6)<1&&y>=low&&y<=high;
    const back=missing!=='back'&&Math.abs(x+12)<1.5;
    const ends=missing!=='sides'&&x>=-13&&x<10&&Math.min(Math.abs(y-low),Math.abs(y-high))<1.6;
    if(lip||back||ends)pixels[width*(230+j)+195+i]=0xff090909;
  }
  return {sheet:{width,height,pixels},point,line,level,rect};
}

describe('Printed countertops and contact with the backing',()=>{
  it.each([0,.23,-.52,Math.PI/2])('fits a wall to wall top in the fixture frame at angle %s',angle=>{
    for(const mirror of [-1,1])for(const single of [true,false]){
      const {sheet,point,level}=example(angle,mirror,'',single);
      const old=structuredClone(level);
      const {tops,walls}=counterContact(sheet,level);
      expect(level).toEqual(old);
      expect(tops).toHaveLength(1);
      expect(walls).toBe(level.structuralWalls);
      const q=tops[0],lo=single?-14:-27,hi=single?15:31;
      const back=point(-12,mirror>0?lo:hi),end=point(-12,mirror>0?hi:lo);
      expect(q[0].x).toBeCloseTo(back.x,7);expect(q[0].y).toBeCloseTo(back.y,7);
      expect(q[1].x).toBeCloseTo(end.x,7);expect(q[1].y).toBeCloseTo(end.y,7);
      expect(level.basins!.every(r=>r.every(p=>insideRoom(p,q)))).toBe(true);
      const withTop={...level,insetCounters:tops};
      expect(counterContact(sheet,withTop).tops).toEqual([]);
      const view=prepareVolumes([withTop],'sheet');
      for(const elevation of [18,50,89.98]){
        const [floor]=projectVolumes(view,{...initialCamera,elevation,yaw:35,zoom:7},900,600,'sheet',false);
        expect(floor.insetCounters).toHaveLength(1);
        expect(vanityTops(floor)).toEqual([]);
        expect(floor.basins).toHaveLength(single?1:2);
      }
    }
  });
  it.each(['lip','back','sides'])('requires the drawn %s',missing=>{
    const {sheet,level}=example(0,1,missing);
    expect(counterContact(sheet,level).tops).toEqual([]);
  });
  it('respects equipment, a hand basin, openings, holes and competing supports',()=>{
    const {sheet,level,line,rect}=example();
    const cut=line(-9,-5,-9,6),square=rect(-10,-2,-7,2);
    for(const changes of [{passages:[cut]},{sliders:[cut]},{jambs:[cut]},{posts:[cut]},
      {footprints:[...level.footprints!,square]},{toilets:[square]},
      {basinFaces:[square,square]},{structuralWalls:[...level.structuralWalls!,line(-8,-28,-8,28)]}]){
      expect(counterContact(sheet,{...level,...changes}).tops).toEqual([]);
    }
  });
  it('preserves a full-height partition at the side of a tub and trims only a hatched counter edge',()=>{
    const {sheet,level,line,rect}=example();
    const wall=line(4,20,4,45);
    level.baths=[rect(8,23,36,29)];level.structuralWalls!.push(wall);
    expect(counterContact(sheet,level).walls).toContain(wall);
    for(let i=20;i<=31;i++){
      sheet.pixels[sheet.width*(230+i)+199]=0xff000000;
      if(i%3===0)sheet.pixels[sheet.width*(230+i)+197]=0xff000000;
    }
    // A very short stub has insufficient evidence by itself.
    expect(counterContact(sheet,level).walls).toContain(wall);
    const long=example();
    long.level.structuralWalls!.splice(2,1,line(-12,40,12,40),wall);
    long.level.baths=[rect(8,23,36,37)];
    for(let i=20;i<=40;i++)for(let x=-13;x<=12;x++){
      if(x===4||i===40||x===2&&i%4===0||x===6)
        long.sheet.pixels[long.sheet.width*(230+i)+195+x]=0xff000000;
    }
    expect(counterContact(long.sheet,long.level).walls).not.toContain(wall);
    long.level.passages=[line(4,21,4,37)];
    expect(counterContact(long.sheet,long.level).walls).toContain(wall);
    delete long.level.passages;
    for(let i=20;i<=40;i++)long.sheet.pixels[long.sheet.width*(230+i)+197]=0xff000000;
    expect(counterContact(long.sheet,long.level).walls).toContain(wall);
  });
  it('covers both back corners of a tapered top without bridging beyond its front edge',()=>{
    const pixels=new Uint8ClampedArray(128*120*4);
    const mesh=lightBuffer(128,120,pixels,4,1.52,false,true);
    mesh.vanity([{x:12,y:38},{x:110,y:28},{x:110,y:68},{x:12,y:68}]);
    const solid=(x:number,y:number)=>pixels[4*(128*y+x)+3]===255;
    expect(solid(14,38)).toBe(true);
    expect(solid(108,29)).toBe(true);
    expect(solid(30,75)).toBe(false);
  });
});
