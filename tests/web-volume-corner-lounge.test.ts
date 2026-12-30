import {describe,expect,it} from 'vitest';
import type {Point} from '../lib/copilot/plan-intelligence';
import {cornerLounge} from '../vercel-app/app/web/plan-reserve-workspace/volume-corner-lounge';
import {insideRoom} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

type Change='intact'|'no console'|'open console'|'straight'|'plain'|'no table'|'open table'|'shelves'|'hatching';

function draw(angle:number,mirror=false,size=110,change:Change='intact'){
  const width=520,height=410,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),f=mirror?-1:1;
  const point=(u:number,v:number)=>({x:(260+size*(f*u*c-v*s))*100/width,y:(193+size*(f*u*s+v*c))*100/height});
  const rect=(u:number,v:number,x:number,y:number)=>[point(u,v),point(x,v),point(x,y),point(u,y)];
  function stroke(u:number,v:number,x:number,y:number){
    const count=Math.ceil(Math.hypot(u-x,v-y)*size*4);
    for(let i=0;i<=count;i++){
      const p=point(u+(x-u)*i/count,v+(y-v)*i/count);
      pixels[Math.floor(p.y*height/100)*width+Math.floor(p.x*width/100)]=0xffaaaaaa;
    }
  }
  function frame(u:number,v:number,x:number,y:number,open=false){
    stroke(u,v,x,v);stroke(x,v,x,y);stroke(x,y,u,y);
    if(!open)stroke(u,y,u,v);
  }
  if(change!=='no console')frame(-.5,-.05,.5,.05,change==='open console');
  frame(-.52,.12,.48,.36);
  if(change!=='straight'){
    frame(-.52,.36,-.28,.85);
    if(change!=='plain')stroke(-.46,.12,-.46,.85);
    stroke(-.52,.61,-.28,.61);
  }
  if(change!=='plain')stroke(-.52,.17,.48,.17);
  if(change!=='shelves')for(const u of [-.28,-.04,.21])stroke(u,.12,u,.36);
  if(change!=='no table')frame(-.105,.51,.36,.755,change==='open table');
  if(change==='hatching')for(let x=-.09;x<.35;x+=.02)stroke(x,.51,x,.755);
  const slab=rect(-.85,-.48,.85,1.15);
  const sheet={width,height,pixels};
  const detect=(floors:Point[][]=[slab],sliders:{a:Point;b:Point}[]=[])=>{
    return cornerLounge(sheet,floors,p=>floors.reduce((odd,r)=>odd!==insideRoom(p,r),false),sliders);
  };
  return {sheet,point,slab,detect,rect};
}

const empty={sofas:[],lowTables:[],consoles:[]};
describe('Closed corner seating with a separate table and measured console',()=>{
  it.each([[0,false,110],[.21,true,128],[-.32,false,91],[Math.PI/2,true,102],[Math.PI,false,96]] as const)(
    'fits both measured backs, rotation %f mirror %s span %i',(angle,mirror,size)=>{
      const {point,detect,sheet}=draw(angle,mirror,size);
      const {sofas,lowTables,consoles}=detect();
      expect(sofas).toHaveLength(2);
      expect(lowTables).toHaveLength(1);
      expect(consoles).toHaveLength(1);
      const [a,b]=sofas;
      expect(b[0]).toEqual(a[3]);
      const near=(p:Point,q:Point)=>expect(Math.hypot((p.x-q.x)*sheet.width/100,(p.y-q.y)*sheet.height/100)).toBeLessThan(3);
      near(a[0],point(-.52,.12));near(a[1],point(.48,.12));near(b[1],point(-.52,.85));near(b[2],point(-.28,.85));
      near(consoles[0][0],point(-.5,.05));near(consoles[0][1],point(.5,.05));near(consoles[0][2],point(.5,-.05));
      expect(insideRoom(point(.1,.64),lowTables[0])).toBe(true);
      expect(sofas.some(q=>insideRoom(point(.1,.64),q))).toBe(false);
      expect(sofas.filter(q=>insideRoom(point(-.4,.25),q))).toHaveLength(1);
      expect(sofas.filter(q=>insideRoom(point(-.4,.55),q))).toHaveLength(1);
      expect(sofas.some(q=>insideRoom(point(-.4,.94),q))).toBe(false);
    });
  it.each(['no console','open console','straight','plain','no table','open table','shelves','hatching'] as const)(
    'abstains from %s',change=>expect(draw(.08,false,113,change).detect()).toEqual(empty));
  it('rejects holes inside the return, console or table and a crossing slider',()=>{
    const {slab,detect,point,rect}=draw(.21,true,128);
    for(const [x,y] of [[-.41,.64],[.03,-.01],[.1,.58]]){
      expect(detect([slab,rect(x,y,x+.02,y+.02)])).toEqual(empty);
    }
    expect(detect([slab],[{a:point(-.7,.28),b:point(.71,.28)}])).toEqual(empty);
    expect(detect([])).toEqual(empty);
  });
});
