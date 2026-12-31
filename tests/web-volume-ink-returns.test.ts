import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {inkReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-ink-returns';
function fixture(mode='partition'){
  const width=1000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:x/10,y:y/10});
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const facade=mode==='facade',seam=mode==='seam';
  const walls=facade?[line(100,300,200,300),line(420,307,420,360)]:
    seam?[line(100,300,200,300),line(280,300,350,300)]:[line(200,302,200,390),line(280,302,280,390)];
  const gaps=facade?[line(223,302,295,302),line(360,307,420,307)]:[line(200,300,280,300)];
  const level:VolumeLevel={width,height,id:'floor',label:'',pins:[],rooms:[],structuralWalls:walls};
  for(let i=200;i<=(facade?420:280);i++){
    if(mode==='opening'&&i===230)continue;
    for(let j=298;j<310;j++){
      if(facade?j<=305:seam?j>=299&&j<=304:j>=300&&j<=303&&j!==301)
        pixels[j*width+i]=seam&&(j!==300&&(j!==302||i%5===0))?0xff989898:0xff000000;
    }
    if(facade&&i===420)for(let j=300;j<=308;j++)pixels[j*width+i]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,gaps,line};
}
describe('Ink and two independently measured wall junctions',()=>{
  it('recovers a partition and remains idempotent',()=>{
    const {sheet,level,gaps}=fixture(),added=inkReturns(sheet,level,gaps,[],[]);
    expect(added).toHaveLength(1);
    expect(inkReturns(sheet,{...level,structuralWalls:[...level.structuralWalls!,...added]},gaps,[],[])).toHaveLength(0);
  });
  it('requires both rims on a continuous corner and rejects a single anchor',()=>{
    const {sheet,level,gaps}=fixture('facade');
    expect(inkReturns(sheet,level,gaps,[],[])).toHaveLength(2);
    expect(inkReturns(sheet,level,gaps.slice(1),[],[])).toHaveLength(0);
  });
  it('allows a small raster shift only with a continuous printed return',()=>{
    const {sheet,level,line}=fixture('facade');
    level.structuralWalls![1]=line(420,309,420,360);
    const spans=[line(223,303,295,303),line(360,309,420,309)];
    sheet.pixels[309000+420]=0xff000000;
    expect(inkReturns(sheet,level,spans,[],[])).toHaveLength(2);
    sheet.pixels[308000+420]=0xffffffff;
    expect(inkReturns(sheet,level,spans,[],[])).toHaveLength(0);
  });
  it('only extends a seam when the continuous printed hatch agrees',()=>{
    const {sheet,level,gaps}=fixture('seam');
    expect(inkReturns(sheet,level,gaps,[],[])).toHaveLength(1);
    sheet.pixels.fill(0xffffffff);
    expect(inkReturns(sheet,level,gaps,[],[])).toHaveLength(0);
  });
  it('never bridges a white break or crosses a protected passage, stair or existing return',()=>{
    const {sheet,level,gaps,line}=fixture();
    expect(inkReturns(fixture('opening').sheet,level,gaps,[],[])).toHaveLength(0);
    expect(inkReturns(sheet,level,gaps,[line(225,301,245,301)],[])).toHaveLength(0);
    expect(inkReturns(sheet,level,gaps,[],[[line(220,301,230,301).a]])).toHaveLength(0);
    expect(inkReturns(sheet,{...level,structuralWalls:level.structuralWalls!.slice(0,1)},gaps,[],[])).toHaveLength(0);
  });
});
