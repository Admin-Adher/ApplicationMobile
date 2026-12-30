import {describe,expect,it} from 'vitest';
import {bathCorners} from '../vercel-app/app/web/plan-reserve-workspace/volume-bath-corners';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function fixture({angle=0,mirror=false,reverse=false,glass=false,missing=''}={}){
  const width=1800,height=240,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const a=angle*Math.PI/180,u=Math.cos(a),v=Math.sin(a),s=mirror?-1:1,scale=width/2000;
  const point=(x:number,y:number)=>({x:(900.5+(s*x*u-y*v)*scale)*100/width,
    y:(120.5+(s*x*v+y*u)*scale)*100/height});
  const line=(x:number,y:number,r:number,b:number)=>reverse?
    {a:point(r,b),b:point(x,y)}:{a:point(x,y),b:point(r,b)};
  const box=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
  const side=line(0,-61,0,glass?16:11),back=line(13,-85,13,11);
  const sill=line(glass?2:-33,11,8,11),walls=[side,back,sill];
  for(let i=805;i<=995;i++)for(let j=25;j<=215;j++){
    const dx=(i-900)/scale,dy=(j-120)/scale,x=(dx*u+dy*v)*s,y=dy*u-dx*v;
    const step=missing!=='step'&&x>=0&&x<=6&&Math.abs(y-3)<.9;
    const leg=missing!=='leg'&&y>=3&&y<=11&&Math.abs(x-6)<.9;
    if(step||leg||(missing!=='side'&&Math.abs(x)<.9&&y>=-61&&y<=3)||(Math.abs(x-13)<.9&&y<11)||
       (Math.abs(y-11)<.9&&x<=8))pixels[j*width+i]=0xff111111;
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],structuralWalls:walls,
    baths:[box(-21,-37,-3,0)],footprints:[box(-65,-95,30,39)],
    sliders:glass?[line(-53,11,2,11)]:[]};
  const local=(p:typeof side.a)=>{
    const dx=(p.x*width/100-900.5)/scale,dy=(p.y*height/100-120.5)/scale;
    return {x:(dx*u+dy*v)*s,y:dy*u-dx*v};
  };
  return {sheet:{width,height,pixels},level,side,back,sill,walls,box,local,line};
}

describe('Bath lining at a recessed bay',()=>{
  it.each([{angle:0},{angle:24,reverse:true,glass:true},{angle:-32,mirror:true},
    {angle:127,mirror:true,reverse:true,glass:true}])('traces both legs at $angle degrees',options=>{
    const {sheet,level,walls,local,side,back,sill}=fixture(options);
    const result=bathCorners(sheet,level);
    expect(result).toHaveLength(5);
    const [short,step,leg]=result;
    expect(result[3]).toBe(back);
    expect(result[4]).toBe(sill);
    expect(options.reverse?short.b:short.a).toBe(options.reverse?side.b:side.a);
    expect(options.reverse?short.a:short.b).toBe(step.a);
    expect(step.b).toBe(leg.a);
    expect(local(step.a).x).toBeCloseTo(0);
    expect(Math.abs(local(step.a).y-3)).toBeLessThan(1);
    expect(local(step.a).y).toBeCloseTo(local(step.b).y);
    expect(Math.abs(local(leg.a).x-6)).toBeLessThan(1);
    expect(local(leg.a).x).toBeCloseTo(local(leg.b).x);
    expect(local(leg.b).y).toBeCloseTo(11);
    expect(level.structuralWalls).toBe(walls);
    expect(bathCorners(sheet,{...level,structuralWalls:result})).toBe(result);
  });
  it.each(['step','leg','side'])('rejects a missing %s',missing=>{
    const {sheet,level,walls}=fixture({missing});
    expect(bathCorners(sheet,level)).toBe(walls);
  });
  it('leaves unconfirmed, ambiguous and already connected walls alone',()=>{
    const {sheet,level,walls,side,back,sill,line}=fixture();
    for(const structuralWalls of [[side,sill],[side,back],[...walls,line(0,10,7,10)],
      [...walls,line(-12,6,0,6)],[...walls,line(11,-70,11,12)]]){
      expect(bathCorners(sheet,{...level,structuralWalls})).toBe(structuralWalls);
    }
    for(const color of [0xffffffff,0xff111111]){
      sheet.pixels.fill(color);
      expect(bathCorners(sheet,level)).toBe(walls);
    }
  });
  it('protects doors, other openings, equipment, posts and slab holes',()=>{
    const {sheet,level,walls,line,box}=fixture({glass:true});
    const gap=line(1,6,13,6),cut=box(4,4,8,9);
    for(const patch of [{doors:[gap]},{passages:[gap]},{posts:[gap]},{openings:[gap]},
      {sliders:[line(-42,11,5,11)]},{sliders:[line(-39,3,2,11)]},{sliders:[]},{stairs:[cut]},{basins:[cut]},
      {bidets:[cut]},{consoles:[cut]},{serviceSinks:[cut]},{serviceCounters:[cut]},{insetCounters:[cut]},
      {footprints:[...level.footprints!,cut]},{footprints:[]},{baths:[]}]){
      expect(bathCorners(sheet,{...level,...patch})).toBe(walls);
    }
    expect(bathCorners({...sheet,width:0},level)).toBe(walls);
  });
});

describe('Partition opposite the bath',()=>{
  it.each([false,true])('keeps the door and ends exactly on the bay, reversed %s',reverse=>{
    const {sheet,level,box,line,local}=fixture({reverse});
    const side=line(0,0,-1.7,41),header=line(-4,0,10,0),outer=line(10,0,10,59);
    const walls=[side,header,outer],bay=line(-84,50,45,50),door=line(-20,0,-4,0);
    const scene={...level,footprints:[box(-98,-45,60,78)],baths:[box(-60,4,-43,39)],doors:[door],structuralWalls:walls,sliders:[bay]};
    const run=()=>bathCorners(sheet,scene);
    sheet.pixels.fill(0xffffffff);
    for(let i=885;i<915;i++)for(let j=120;j<172;j++){
      const x=(i-900)/.9,y=(j-120)/.9;
      if((Math.abs(x)<.9&&y<43)||(x>=0&&x<=5.9&&Math.abs(y-43)<.9)||
        (Math.abs(x-5)<.9&&y>42&&y<51))sheet.pixels[j*sheet.width+i]=0xff111111;
    }
    const result=run();
    expect(result).toHaveLength(5);
    const [main,step,leg]=result;
    expect(reverse?main.b:main.a).toBe(reverse?side.b:side.a);
    expect(local(step.a).x).toBeCloseTo(0);
    expect(local(step.b).y).toBeCloseTo(local(step.a).y);
    expect(local(leg.b).x).toBeCloseTo(local(step.b).x);
    expect(local(leg.b).y).toBeCloseTo(50);
    expect(result.slice(3)).toEqual([header,outer]);
    expect(bathCorners(sheet,{...scene,structuralWalls:result})).toBe(result);
    for(const patch of [{sliders:[]},{doors:[]},{baths:[]},{sliders:[bay,bay]},
      {passages:[line(-3,44,10,44)]},{doors:[door,line(-5,12,16,12)]}]){
      expect(bathCorners(sheet,{...scene,...patch})).toBe(walls);
    }
    sheet.pixels.fill(0xffffffff,159*sheet.width,162*sheet.width);
    expect(run()).toBe(walls);
  });
});
