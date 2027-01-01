import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {poolEnd} from '../vercel-app/app/web/plan-reserve-workspace/volume-pool-end';

function sample(missing='',angle=0){
  const n=600,pixels=new Uint32Array(n*n).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(400.5+c*x-s*y)/6,y:(300.5+s*x+c*y)/6});
  const edge=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
  const slab=[p(-300,-180),p(10,-180),p(10,-126),p(1,-126),p(1,-62),p(10,-62),p(10,85),p(-300,85)];
  const level:VolumeLevel={id:'mock',label:'',width:n,height:n,pins:[],rooms:[],
    footprints:[slab],sliders:[{...edge(-99,0,0,0),panels:3}],
    structuralWalls:[edge(0,-124,0,0),{...edge(5,0,5,84),widthPct:10/6},edge(-102,68,0,68)],
    rails:[edge(-233,68,-102,68),{...edge(-300,84,10,84),lip:true}],
    terracePools:[box(-221,12,-114,59)]};
  function plot(x:number,y:number,ink=0xff000000){
    const q=p(x,y);
    pixels[Math.floor(q.y*6)*n+Math.floor(q.x*6)]=ink;
  }
  for(let i=-126;i<=85;i+=.2){
    for(const x of [0,2.5,7.5,10])if(missing!=='leaf'||x!==7.5)plot(x,i);
  }
  for(let i=-233;i<0;i+=.2)if(missing!=='rail'||i< -102){
    for(let j=65;j<=69;j+=.25)plot(i,j);
  }
  for(let x=0;x<=10;x+=.25){
    for(let y=-10;y<2;y+=.25)plot(x,y);
    plot(x,-126);
  }
  if(missing!=='table')for(let i=0;i<300;i++)
    plot(-27.5+3.3*Math.cos(i*.021),21+3.3*Math.sin(i*.021),0xffbbbbbb);
  for(const [x,y,a] of [[-16.5,32,.646],[-42.5,21,.087]].slice(0,missing==='seat'?1:2)){
    const mark=(r:number,t:number)=>plot(x+r*Math.cos(a)-t*Math.sin(a),y+r*Math.sin(a)+t*Math.cos(a),0xffbbbbbb);
    for(let i=0;i<=120;i++){
      for(const z of [-12,0,12])mark(i/10-6,z);
      mark(-6,i/5-12);mark(6,i/5-12);
    }
  }
  return {sheet:{width:n,height:n,pixels},level,edge,p,box};
}

describe('Pool-side end bay',()=>{
  for(const angle of [0,.38])it('traces both leaves, a continuous guard and the complete seating group '+angle,()=>{
    const {sheet,level}=sample('',angle),initial=structuredClone(level);
    const out=poolEnd(sheet,level);
    expect(out.footprints![0]).toHaveLength(5);
    expect(out.serviceVoids).toHaveLength(2);
    expect(out.rails).toHaveLength(2);
    expect(out.sliders![0].frameCut).toBe(true);
    expect(out.terracePools).toBe(level.terracePools);
    expect(out.sideTables).toHaveLength(1);
    expect(out.armchairs).toHaveLength(2);
    expect(out.sittingPieces?.map(q=>q.ring)).toEqual(out.armchairs);
    expect(poolEnd(sheet,out)).toBe(out);
    expect(level).toEqual(initial);
  });
  for(const part of ['seat','table'])it('does not complete missing furniture '+part,()=>{
    const {sheet,level}=sample(part);
    const out=poolEnd(sheet,level);
    expect(out.serviceVoids).toHaveLength(2);
    expect(out.armchairs).toBeUndefined();
    expect(out.sideTables).toBeUndefined();
  });
  for(const part of ['rail','leaf'])it('requires the full outline '+part,()=>{
    const {sheet,level}=sample(part);
    expect(poolEnd(sheet,level)).toBe(level);
  });
  it('respects conflicting openings, existing recesses and occupied space',()=>{
    const {sheet,level,edge,box}=sample();
    for(const other of [{...level,doors:[edge(0,-80,0,-55)]},{...level,serviceVoids:[box(2,-70,7,-46)]}])
      expect(poolEnd(sheet,other)).toBe(other);
    const occupied={...level,tables:[box(-38,10,-16,28)]};
    expect(poolEnd(sheet,occupied).armchairs).toBeUndefined();
  });
});

it('marks a second slider in section only with matching rail and track strokes',()=>{
  const {level,edge,p,sheet}=sample();
  level.sliders!.push({...edge(-233,-75,-102,-75),panels:4});
  expect(poolEnd(sheet,level).sliders![1].frameCut).toBeUndefined();
  for(let x=-233;x<=-102;x++)for(const y of [-79,-73]){
    const q=p(x,y);
    sheet.pixels[Math.floor(q.y*6)*600+Math.floor(q.x*6)]=0xff000000;
  }
  expect(poolEnd(sheet,level).sliders![1].frameCut).toBe(true);
});
