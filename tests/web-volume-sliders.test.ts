import { describe,expect,it } from 'vitest';
import { traceSliders } from '../vercel-app/app/web/plan-reserve-workspace/volume-sliders';

function sample(reversed=false,vertical=false) {
  const size=670,pixels=new Uint32Array(size*size).fill(0xffffffff);
  function ink(x:number,y:number) {
    const t=300+(reversed?90-x:x),v=270+y;
    pixels[vertical?t*size+v:v*size+t]=0xff000000;
  }
  function point(x:number,y:number){
    const t=100*(300+x+.5)/size,v=100*(270+y+.5)/size;
    return vertical?{x:v,y:t}:{x:t,y:v};
  }
  const walls=[{a:point(-8,0),b:point(98,0)},{a:point(0,-50),b:point(0,50)},{a:point(90,-50),b:point(90,50)}];
  const slab=[[point(-100,-100),point(180,-100),point(180,100),point(-100,100)]];
  const raster={width:size,height:size,pixels};
  const get=()=>traceSliders(raster,walls,slab);
  const rail=()=>{for(let x=0;x<=90;x++)for(const y of [-2,-1,2,3])ink(x,y);};
  const panels=()=>{for(let x=30;x<=90;x++){ink(x,0);if(x>=60)ink(x,1);}};
  const motion=(c:number)=>{for(let i=-6;i<=6;i++)ink(c+i,5);ink(c+5,6);};
  return {raster,walls,slab,get,rail,panels,motion,ink};
}
describe('Multi-track sliding panels',()=>{
  it('cuts only the validated span, keeping both jambs and the source unchanged',()=>{
    for(const reverse of [false,true])for(const vertical of [false,true]){
      const {get,rail,panels,motion,walls}=sample(reverse,vertical);
      const original=JSON.stringify(walls);
      rail();panels();motion(15);motion(45);
      const result=get();
      expect(result.sliders).toHaveLength(1);
      expect(result.walls).toHaveLength(4);
      expect(result.walls[0].b).toEqual(result.sliders[0].a);
      expect(result.walls[1].a).toEqual(result.sliders[0].b);
      expect(result.walls[1].b).toEqual(walls[0].b);
      expect(result.walls.slice(-2)).toEqual(walls.slice(-2));
      expect(JSON.stringify(walls)).toBe(original);
    }
  });
  it('refuses a bare wall, stripe, double rail or panels without two motion marks',()=>{
    const {get,rail,panels,motion,walls}=sample();
    expect(get().walls).toBe(walls);
    rail();expect(get().sliders).toHaveLength(0);
    panels();expect(get().sliders).toHaveLength(0);
    motion(15);expect(get().sliders).toHaveLength(0);
    motion(75);expect(get().sliders).toHaveLength(0);
  });
  it('does not use two plain dashes as travel arrows',()=>{
    const {get,rail,panels,ink}=sample();
    rail();panels();
    for(const c of [15,45])for(let i=-6;i<=6;i++)ink(c+i,5);
    expect(get().sliders).toHaveLength(0);
  });
  it('rejects repeated hatching and solid wall fill',()=>{
    for(const step of [1,4]) {
      const {get,rail,motion,ink}=sample();
      rail();motion(15);motion(45);
      for(let x=0;x<90;x+=step)for(let y=-6;y<=6;y++)ink(x+y,y);
      expect(get().sliders).toHaveLength(0);
    }
  });
  it('requires both framing partitions, a valid raster and an observed surface',()=>{
    const {raster,walls,slab,rail,panels,motion}=sample();
    rail();panels();motion(15);motion(45);
    expect(traceSliders(raster,walls.slice(0,2),slab).sliders).toHaveLength(0);
    expect(traceSliders({...raster,width:12},walls,slab).sliders).toHaveLength(0);
    expect(traceSliders(raster,walls,[...slab,...slab]).sliders).toHaveLength(0);
    expect(traceSliders(raster,walls,[]).sliders).toHaveLength(0);
  });
});
describe('Oblique sliding rails',()=>{
  function fixture(arrows:boolean,channel:boolean,aliases=false) {
    const size=1120,pixels=new Uint32Array(size*size).fill(0xffffffff);
    const pt=(t:number,n:number)=>({x:(400+t*.8-n*.6)*100/size,y:(300+t*.6+n*.8)*100/size});
    const line=(start:number,end:number,n:number)=>({a:pt(start,n),b:pt(end,n)});
    const walls=[line(0,144,0),line(0,144,3),line(0,144,11)];
    if(aliases)walls.push(
      {a:pt(3,-5),b:pt(76,2.7)},
      {a:pt(135,2.5),b:pt(88,-2.5)},
      {a:pt(88,10),b:pt(135,10)},
      {a:pt(20,-4),b:pt(64,5)},
      {a:pt(70,-40),b:pt(70,40)},
      {a:pt(-40,-4),b:pt(32,3.5)}
    );
    const slab=[[pt(-10,-50),pt(155,-50),pt(155,50),pt(-10,50)]];
    for(let y=285;y<400;y++)for(let x=385;x<530;x++){
      const t=(x+.5-400)*.8+(y+.5-300)*.6,n=Math.round((y+.5-300)*.8-(x+.5-400)*.6);
      if(t<0||t>=144)continue;
      const panel=Math.floor(t/24);
      const depth=Math.min(panel,5-panel);
      const travel=arrows&&n===4&&depth>0&&Math.abs(t-(panel+.5)*24)<5;
      if(travel||(n>=-3&&n<=1&&(!channel||n<-2||n>=-2+depth)))pixels[y*size+x]=0xff000000;
    }
    return traceSliders({pixels,width:size,height:size},walls,slab);
  }
  it('resolves a mirrored bank of oblique panels and keeps an independent parallel wall',()=>{
    const result=fixture(true,true);
    expect(result.sliders.map(s=>s.panels)).toEqual([6]);
    const walls=result.walls.filter(l=>Math.hypot(l.a.x-l.b.x,l.a.y-l.b.y)>5);
    expect(walls).toHaveLength(1);
  });
  it('clears short skewed votes across proven glass while preserving jambs and unrelated walls',()=>{
    const result=fixture(true,true,true);
    expect(result.sliders.map(s=>s.panels)).toEqual([6]);
    const project=(p:{x:number;y:number})=>Math.round((p.x*11.2-400)*.8+(p.y*11.2-300)*.6);
    const runs=result.walls.map(({a,b})=>[project(a),project(b)]);
    expect(runs).not.toContainEqual([3,76]);
    expect(runs).not.toContainEqual([135,88]);
    expect(runs).toContainEqual([3,5]);
    expect(runs).toContainEqual([88,135]);
    expect(runs).toContainEqual([20,64]);
    expect(runs).toContainEqual([70,70]);
    expect(runs).toContainEqual([-40,32]);
    expect(fixture(false,true,true).walls).toHaveLength(9);
  });
  it('does not open a solid strip or a channel without travel marks',()=>{
    expect(fixture(false,true).sliders).toEqual([]);
    expect(fixture(true,false).sliders).toEqual([]);
  });
});
