import {describe,expect,it} from 'vitest';
import {sectionalCouches} from '../vercel-app/app/web/plan-reserve-workspace/volume-seat-couch';
import {sofaGroups} from '../vercel-app/app/web/plan-reserve-workspace/volume-sofa-groups';

function drawing(face:number,mode='normal'){
  const width=240,height=250,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const footprint=[point(12,11),point(220,11),point(220,238),point(12,238)];
  for(let i=49;i<=150;i++)for(let j=123;j<=129;j++)
    if(i===49||i===85||i===86||i===150||j===123||j===129)pixels[j*width+i]=0xff999999;
  // Supply synthetic closed components from the sectional detector's
  // existing contour reader, in the unprojected raster frame.
  const part=(u:number,v:number,w:number,h:number,fill=1,skew=0)=>({
    x:50+u,y:126.5+face*v,cx:50+u,cy:126.5+face*(v+skew),w,h,area:w*h*fill,
  });
  const read=()=>[
    part(17.5,0,35,5),part(68,0,64,5),part(68,21,63,32,.51,8),
    part(17.5,35,34,mode==='short'?32:61,.66,6),
    ...[21,52,83].map(x=>part(x,18,15,12,.78)),part(68,61,40,20),
  ];
  return sectionalCouches({width,height,pixels},[footprint],
    p=>mode!=='corner cut'||p.x*width/100>55||Math.abs(p.y*height/100-126.5)<60,read,()=>true);
}

describe('Measured sectional return',()=>{
  it.each([-1,1])('keeps only the long side at the measured cushion depth, face=%s',face=>{
    const {sofas,lowTables}=drawing(face);
    const groups=sofaGroups(sofas);
    expect(groups).toHaveLength(1);
    expect(groups[0].side).toHaveLength(4);
    expect(sofas[1][0]).toBe(sofas[0][3]);
    expect(sofas[1][1].y).toBeCloseTo((126.5+face*65.5)*100/250);
    expect(sofas[1][2].x).toBeLessThan(lowTables[0][0].x);
  });
  it('does not extend over an unsupported corner or invent an absent side',()=>{
    expect(drawing(1,'corner cut').sofas).toHaveLength(1);
    expect(drawing(1,'short').sofas).toEqual([]);
  });
});
