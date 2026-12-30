import {describe,expect,it} from 'vitest';
import {rectangularSets} from '../vercel-app/app/web/plan-reserve-workspace/volume-seat-rect';

type Change='missing chair'|'open top'|'no dishes'|'void'|'no ends'|'seat void';
function drawing(angle:number,pitch:number,change?:Change){
  const u=Math.cos(angle),v=Math.sin(angle);
  const local=(x:number,y:number)=>{
    const dx=x+.5-120,dy=y+.5-120;
    return {s:dx*u+dy*v,t:dy*u-dx*v};
  };
  const mask=new Uint8Array(240*240);
  for(let y=0;y<240;y++)for(let x=0;x<240;x++){
    const {s,t}=local(x,y),a=Math.abs(s),b=Math.abs(t);
    const edge=(q:number)=>Math.abs(q)<.67;
    let mark=(edge(a-2.55*pitch)&&b<=.87*pitch)||
      (edge(b-.87*pitch)&&a<=2.55*pitch&&change!=='open top');
    const chair=(across:number,out:number)=>
      (edge(Math.abs(across)-.35*pitch)&&out>=-.11*pitch&&out<.73*pitch)||
      (Math.abs(across)<.36*pitch&&[.5,.72,-.11].some(k=>edge(out-k*pitch)));
    if(change!=='no ends'&&chair(t,a-2.55*pitch))mark=true;
    for(const slot of [-1.5,-.5,.5,1.5]){
      if(change==='missing chair'&&slot===.5&&t>0)continue;
      if(chair(s-slot*pitch,b-.87*pitch))mark=true;
    }
    if(change!=='no dishes'&&edge(Math.hypot(a-pitch,b-.37*pitch)-pitch*.22))mark=true;
    if(mark)mask[y*240+x]=1;
  }
  return rectangularSets({left:0,top:0,right:240,bottom:240},
    (x,y)=>!!mask[y*240+x],(x,y)=>({x,y}),p=>
      (change!=='void'||Math.hypot(p.x-120,p.y-120)>5)&&
      (change!=='seat void'||Math.hypot(p.x-120-pitch*2.9,p.y-120)>2));
}

describe('Rectangular dining settings',()=>{
  it.each([[0,17],[.24,21],[-.37,19],[1.49,23]])('finds a complete setting once, rotation %f and pitch %i',(angle,pitch)=>{
    const scene=drawing(angle,pitch);
    expect(scene.tables).toHaveLength(1);
    expect(scene.chairs).toHaveLength(10);
    const [a,b,,d]=scene.tables[0];
    const long=Math.hypot(a.x-b.x,a.y-b.y),short=Math.hypot(a.x-d.x,a.y-d.y);
    expect(long).toBeGreaterThan(2.6*short);
    expect(Math.abs(long/pitch-5.1)).toBeLessThan(.25);
    for(const [back,front] of scene.chairs){
      expect(Math.hypot(back.x-120,back.y-120)).toBeGreaterThan(Math.hypot(front.x-120,front.y-120));
    }
  });
  it.each(['missing chair','open top','no dishes','void','no ends','seat void'] as const)('rejects a setting with %s',change=>{
    expect(drawing(0,17,change)).toEqual({tables:[],chairs:[]});
  });
});
