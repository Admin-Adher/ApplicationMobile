import {describe,expect,it} from 'vitest';
import {traceOutdoor} from '../vercel-app/app/web/plan-reserve-workspace/volume-outdoor';

const slab=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
type Change='missing'|'tilted'|'no backs'|'bubbles'|'square'|'no table';
function drawing(count:number,angle=0,change?:Change){
  const width=700,height=240,pixels=new Uint32Array(width*height).fill(0xffffffff);
  // Each place has its own contour. The four-seat layout has separate
  // backrest strips and a second circle inside the tabletop.
  const radius=count===4?33:26,depth=count===4?21:13;
  for(let y=-75;y<=75;y++)for(let x=-75;x<=75;x++){
    const d=Math.hypot(x,y);
    let mark=change==='square'?Math.abs(Math.max(Math.abs(x),Math.abs(y))-radius)<.7:
      change!=='no table'&&Math.abs(d-radius)<.72;
    if(count===4&&Math.abs(d-radius/3)<.7)mark=true;
    for(let i=change==='missing'?1:0;i<count;i++){
      const a=angle+i*2*Math.PI/count+(i===0&&change==='tilted'?.25:0);
      const u=x*Math.cos(a)+y*Math.sin(a)-radius,v=Math.abs(y*Math.cos(a)-x*Math.sin(a));
      if(change==='bubbles'){
        if(Math.abs(Math.hypot(u-depth/2,v)-depth/2)<.68)mark=true;
      }else if(count===4){
        if((v<depth*.55&&Math.abs(u-depth)<.7)||(u>=-1&&u<=depth&&Math.abs(v-depth*.54)<.7))mark=true;
        if(change!=='no backs'&&((v<depth*.55&&Math.abs(u-depth*1.3)<.7)||
          (u>=depth&&u<=1.3*depth&&Math.abs(v-depth*.54)<.7)))mark=true;
      }else if((u>=-2&&u<=depth*.5&&Math.abs(v-depth*.54)<.7)||
        (u>=depth*.5&&Math.abs(Math.hypot(u-depth*.5,v)-depth*.54)<.7))mark=true;
    }
    if(mark)pixels[(y+120)*width+x+350]=0xffbbbbbb;
  }
  return {width,height,pixels};
}

describe('Dining groups without a terrace label',()=>{
  it.each([[4,.63],[4,-.63],[6,0],[8,0],[8,.38]])('measures %i places at angle %f once, facing inwards',(count,angle)=>{
    const scene=traceOutdoor(drawing(count,angle),[],[],[slab]);
    expect(scene.tables).toHaveLength(1);
    expect(scene.chairs).toHaveLength(count);
    const [a,,c]=scene.tables[0];
    const x=(a.x+c.x)/2,y=(a.y+c.y)/2;
    expect(x).toBeCloseTo(50,0);
    expect(y).toBeCloseTo(50,0);
    expect((c.x-a.x)*7).toBeCloseTo((c.y-a.y)*2.4,1);
    for(const [back,front] of scene.chairs!){
      const gap=(p:typeof a)=>Math.hypot((p.x-x)*7,(p.y-y)*2.4);
      expect(gap(back)).toBeGreaterThan(gap(front));
    }
  });
  it.each([[4,'no backs'],[4,'square'],[6,'missing'],[6,'bubbles'],[8,'tilted'],[8,'no table']] as const)
    ('rejects incomplete or ambiguous sets of %i (%s)',(count,change)=>{
      expect(traceOutdoor(drawing(count,0,change),[],[],[slab])).toEqual({tables:[],loungers:[]});
    });
  it.each([false,true])('rejoins seats bisected by a printed axis, vertical=%s',vertical=>{
    const sheet=drawing(6,vertical?Math.PI/2:0);
    for(let d=-52;d<=52;d++)if(Math.abs(d)>16)for(let k=0;k<2;k++){
      const x=350+(vertical?k:d),y=120+(vertical?d:k);
      sheet.pixels[y*sheet.width+x]=0xff333333;
    }
    const result=traceOutdoor(sheet,[],[],[slab]);
    expect(result.tables).toHaveLength(1);
    expect(result.chairs).toHaveLength(6);
    // A real gap in the outer contour opens one fragment to the room.
    // The opposite chair is never copied to complete the arrangement.
    for(let d=35;d<45;d++){
      const x=350+(vertical?3:d),y=120+(vertical?d:3);
      sheet.pixels[y*sheet.width+x]=0xffffffff;
    }
    expect(traceOutdoor(sheet,[],[],[slab]).tables).toEqual([]);
  });
  it('does not place a group without a slab or over a void under one seat',()=>{
    const sheet=drawing(6);
    const voidRing=[{x:54,y:44},{x:56,y:44},{x:56,y:56},{x:54,y:56}];
    for(const footprints of [[],[slab,voidRing]])
      expect(traceOutdoor(sheet,[],[],footprints)).toEqual({tables:[],loungers:[]});
  });
});
