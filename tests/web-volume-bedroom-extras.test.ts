import {describe,expect,it} from 'vitest';
import type {Point} from '../lib/copilot/plan-intelligence';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {bedroomExtras} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedroom-extras';

type Pattern='bench'|'plain'|'open'|'hatch'|'group'|'single'|'ring'|'two';
function sample(pattern:Pattern,angle=0,mirror=false,size=48){
  const width=8*size,height=6*size,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=Math.cos(angle),y=Math.sin(angle),sign=mirror?-1:1;
  const point=(s:number,z:number)=>({
    x:100*(.48+(x*s-y*z*sign)*size/width),
    y:100*(.46+(y*s+x*z*sign)*size/height),
  });
  const metric=(p:Point,q:Point)=>Math.hypot((p.x-q.x)*width,(p.y-q.y)*height)/(100*size);
  function stroke(a:Point,b:Point){
    const steps=Math.ceil(4*size*metric(a,b));
    for(let i=0;i<=steps;i++){
      const u=Math.floor((a.x+(b.x-a.x)*i/steps)*width/100);
      const v=Math.floor((a.y+(b.y-a.y)*i/steps)*height/100);
      pixels[v*width+u]=0xffbbbbbb;
    }
  }
  function outline(q:Point[]){
    q.forEach((p,i)=>stroke(p,q[(i+1)%q.length]));
  }
  const rectangle=(s:number,e:number,z:number,t:number)=>[point(s,z),point(s,t),point(e,t),point(e,z)];
  const bed=rectangle(-1,0,-.46,.46);
  const level:VolumeLevel={id:'sheet',width,height,pins:[],label:'',rooms:[],beds:[bed],
    footprints:[rectangle(-1.6,1.9,-2,2)]};
  outline(bed);
  if(['bench','plain','open','hatch'].includes(pattern)){
    const q=rectangle(.07,.30,-.47,.47);
    if(pattern==='open'){stroke(q[0],q[1]);stroke(q[1],q[2]);stroke(q[2],q[3]);}
    else outline(q);
    if(pattern!=='plain')stroke(point(.07,-.1),point(.30,-.1));
    if(pattern==='hatch')for(let i=-.46;i<.42;i+=.045)stroke(point(.07,i),point(.30,i+.15));
  }
  function group(z:number){
    const r=.125;
    const around=(u:number,v:number)=>point(.89+u*r,z+v*r);
    for(const radius of [1,2.4]){
      outline(Array.from({length:64},(_,i)=>around(radius*Math.cos(i*Math.PI/32),radius*Math.sin(i*Math.PI/32))));
    }
    if(pattern==='ring')return;
    for(const side of pattern==='single'?[1]:[-1,1]){
      const a=side*1.18,dx=-Math.cos(a),dy=Math.sin(a);
      const chair=(u:number,v:number)=>around(u*dx-v*dy,u*dy+v*dx);
      outline([chair(2,-.99),chair(2,.99),chair(3.8,.99),chair(3.8,-.99)]);
      stroke(chair(4,-.78),chair(4,.78));
    }
  }
  if(['group','single','ring','two'].includes(pattern))group(.73);
  if(pattern==='two')group(-.73);
  return {sheet:{width,height,pixels},level,point,metric};
}

describe('Furniture measured around a mattress',()=>{
  it.each([[0,false,48],[.34,true,51],[-.65,false,46]] as const)(
    'aligns a divided bench with the mattress on a rotated or mirrored sheet', (angle,mirror,size)=>{
      const {sheet,level,point,metric}=sample('bench',angle,mirror,size);
      const result=bedroomExtras(sheet,level);
      expect(result.benches).toHaveLength(1);
      const [a,b,c]=result.benches[0];
      expect(metric(a,point(.07,-.47))).toBeLessThan(.045);
      expect(metric(b,point(.07,.47))).toBeLessThan(.045);
      expect(metric(c,point(.30,.47))).toBeLessThan(.045);
      expect(result.roundTables).toEqual([]);
    });
  it.each(['plain','open','hatch'] as const)('rejects an unconfirmed %s panel',pattern=>{
    const {sheet,level}=sample(pattern);
    expect(bedroomExtras(sheet,level).benches).toEqual([]);
  });
  it.each([[0,false,48],[.47,true,56]] as const)('keeps the wall side and backs of the two converging chairs', (angle,mirror,size)=>{
    const {sheet,level,metric,point}=sample('group',angle,mirror,size);
    const {roundTables,seats}=bedroomExtras(sheet,level);
    expect(roundTables).toHaveLength(1);
    expect(seats).toHaveLength(2);
    const center=point(.89,.73);
    const [a,b,c]=roundTables[0];
    expect(metric(a,point(1.19,.43))).toBeLessThan(.07);
    expect(metric(b,point(1.19,1.03))).toBeLessThan(.07);
    expect(metric(c,point(.59,1.03))).toBeLessThan(.07);
    for(const [a,b,c,d] of seats)expect(metric(a,center)+metric(b,center)).toBeGreaterThan(metric(c,center)+metric(d,center));
  });
  it.each(['single','ring','two'] as const)('does not fill in missing or ambiguous seating (%s)',pattern=>{
    const {sheet,level}=sample(pattern);
    const result=bedroomExtras(sheet,level);
    expect(result.roundTables).toEqual([]);
    expect(result.seats).toEqual([]);
  });
  it('respects walls, holes, occupied space and malformed raster input',()=>{
    const {sheet,level,point}=sample('group');
    const wall={a:point(.48,-1),b:point(.48,1)};
    expect(bedroomExtras(sheet,{...level,structuralWalls:[wall]}).roundTables).toEqual([]);
    const hole=[point(.4,.1),point(1.4,.1),point(1.4,1.4),point(.4,1.4)];
    expect(bedroomExtras(sheet,{...level,footprints:[...level.footprints!,hole]}).roundTables).toEqual([]);
    expect(bedroomExtras(sheet,{...level,wardrobes:[hole]}).roundTables).toEqual([]);
    expect(bedroomExtras({...sheet,width:sheet.width-1},level).roundTables).toEqual([]);
    expect(bedroomExtras(sheet,{...level,beds:[]}).roundTables).toEqual([]);
  });
});
