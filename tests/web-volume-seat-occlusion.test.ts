import {describe,expect,it} from 'vitest';
import {traceOutdoor} from '../vercel-app/app/web/plan-reserve-workspace/volume-outdoor';

const slab=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
type Change='missing chair'|'empty rim'|'missing back'|'single reference'|'different scale'|'solid centre';
function room(radius:number,angle:number,change?:Change,count=3){
  const pitch=4*radius,cols=Math.min(count,4),width=cols*pitch,height=Math.ceil(count/cols)*pitch;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  for(let i=0;i<count;i++){
    const cx=(i%cols+.5)*pitch,cy=(Math.floor(i/cols)+.5)*pitch,last=i===count-1;
    const r=change==='different scale'&&i===0?radius*.75:radius;
    const depth=r*.46,half=depth*.6;
    if(change==='single reference'&&i===0)continue;
    for(let y=-2*radius;y<2*radius;y++)for(let x=-2*radius;x<2*radius;x++){
      let ink=(!last||change!=='empty rim')&&Math.abs(Math.hypot(x,y)-r)<.72;
      // A printed stroke cuts the tabletop and two opposite seats.
      if(last&&change==='solid centre'&&Math.hypot(x,y)<r*.82)ink=true;
      if(last&&Math.abs(y*Math.cos(angle)-x*Math.sin(angle))<.8)ink=true;
      for(let j=0;j<8;j++){
        if(last&&j===3&&change==='missing chair')continue;
        const a=(last?angle:(i%2)*.33)+j*Math.PI/4;
        const s=x*Math.cos(a)+y*Math.sin(a)-r,t=Math.abs(y*Math.cos(a)-x*Math.sin(a));
        const arc=s>=depth/2&&Math.abs(Math.hypot(s-depth/2,t)-half)<.72;
        if(arc&&!(last&&j===5&&change==='missing back'))ink=true;
        if(s>=-2&&s<=depth/2&&Math.abs(t-half)<.72)ink=true;
      }
      if(ink)pixels[(cy+y)*width+cx+x]=0xffaaaaaa;
    }
  }
  return {pixels,width,height};
}

describe('Printed strokes through eight-place dining sets',()=>{
  it.each([[24,.22],[27,-.32],[34,.51]])('keeps eight independent seat outlines at radius %i rotation %f',(r,a)=>{
    const scene=traceOutdoor(room(r,a),[],[],[slab]);
    expect(scene.tables).toHaveLength(3);
    expect(scene.chairs).toHaveLength(24);
    const table=scene.tables[2],cx=(table[0].x+table[2].x)/2,cy=(table[0].y+table[2].y)/2;
    expect(Math.abs(cx*12*r/100-(10*r+.5))).toBeLessThan(1);
    expect(Math.abs(cy*4*r/100-(2*r+.5))).toBeLessThan(1);
    for(const [back,front] of scene.chairs!.slice(-8)){
      const gap=(p:typeof back)=>Math.hypot((p.x-cx)*3,p.y-cy);
      expect(gap(back)).toBeGreaterThan(gap(front));
    }
  });
  it.each(['missing chair','empty rim','missing back','single reference','different scale','solid centre'] as const)
    ('does not complete or duplicate a group with %s',change=>{
      const scene=traceOutdoor(room(27,.22,change),[],[],[slab]);
      expect(scene.tables.length).toBeLessThan(3);
      expect(scene.tables.every(t=>t[0].x<65)).toBe(true);
      expect(scene.chairs?.length).toBe(scene.tables.length*8);
    });
  it('does not place seats in a void or duplicate a ring found from several opposing pairs',()=>{
    const voidRing=[{x:92,y:43},{x:97,y:43},{x:97,y:57},{x:92,y:57}];
    const scene=traceOutdoor(room(27,0),[],[],[slab,voidRing]);
    expect(scene.tables).toHaveLength(2);
    expect(scene.chairs).toHaveLength(16);
  });
  it('keeps large groups whole without adding a partial table above the seat budget',()=>{
    for(const count of [15,16]){
      const scene=traceOutdoor(room(27,.22,undefined,count),[],[],[slab]);
      expect(scene.tables).toHaveLength(15);
      expect(scene.chairs).toHaveLength(120);
    }
  });
});
