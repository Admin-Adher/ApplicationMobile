import {describe,it,expect} from 'vitest';
import type { VolumeLevel } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {deckPairs} from '../vercel-app/app/web/plan-reserve-workspace/volume-deck-pairs';

function fixture(mode='',mirror=false,transpose=false){
  const width=2000,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const pos=(x:number,y:number)=>{
    const u=mirror?-x:x;
    return transpose?[260.5+y,180.5+u]:[260.5+u,180.5+y];
  };
  const point=(s:number,t:number)=>{const [i,j]=pos(s,t);return {x:i/20,y:j/5};};
  const line=(s:number,t:number,x:number,y:number)=>({a:point(s,t),b:point(x,y)});
  const slab=[point(-60,-60),point(130,-60),point(130,70),point(-60,70)];
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],footprints:[slab],
    structuralWalls:[line(-41,0,0,0)],sliders:[line(0,0,100,0)],rails:[line(-60,60,130,60)]};
  for(let x=-44;x<18;x++)for(let y=1;y<60;y++){
    const [i,j]=pos(x,y),k=Math.floor(j)*width+Math.floor(i);
    const edge=(l:number,t:number,r:number,b:number)=>x>=l&&x<=r&&y>=t&&y<=b&&
      (x===l||x===r||y===t||y===b);
    const seat=mode!=='seat'&&(edge(-29,13,-12,52)||mode!=='frame'&&edge(-32,10,-12,55));
    const r=Math.hypot(x+2,y-42);
    const disc=mode==='square'?edge(-7,37,3,47):mode==='solid'?r<=5:
      mode!=='disc'&&Math.abs(r-5)<.58&&(mode!=='arc'||x<-1);
    if(seat||disc)pixels[k]=0xffbbbbbb;
    if((x===-5||mode==='thick'&&(x===-6||x===-4))&&mode!=='axis'&&(mode!=='short'||y>31))
      pixels[k]=0xff222222;
  }
  return {sheet:{width,height,pixels},level,point,line};
}

const none={loungers:[],tables:[]};
describe('Terrace furniture obscured by a grid line',()=>{
  it('finds the framed lounger and broken circle exactly once in the glazing frame',()=>{
    for(const mirror of [false,true])for(const transpose of [false,true]){
      const {sheet,level,point}=fixture('',mirror,transpose);
      const before=structuredClone(level),result=deckPairs(sheet,level);
      expect(level).toEqual(before);
      expect(result.loungers).toHaveLength(1);
      expect(result.tables).toHaveLength(1);
      const [a,b,c,d]=result.loungers[0];
      expect([a,b,c,d]).toEqual([point(-28.5,51.5),point(-12.5,51.5),point(-12.5,13.5),point(-28.5,13.5)]);
      const [u,,v]=result.tables[0],target=point(-2,42);
      expect(Math.abs((u.x+v.x-2*target.x)*10)).toBeLessThan(.8);
      expect(Math.abs((u.y+v.y-2*target.y)*2.5)).toBeLessThan(.8);
      expect(Math.abs((u.x-v.x)*20)).toBeCloseTo(10,0);
      expect(deckPairs(sheet,{...level,...result})).toEqual(none);
      expect(deckPairs(sheet,{...level,tables:result.tables})).toEqual(none);
      expect(deckPairs(sheet,{...level,loungers:result.loungers})).toEqual(none);
      expect(deckPairs(sheet,{...level,sliders:[...level.sliders!,...level.sliders!]})).toEqual(result);
    }
  });
  it('never supplies a missing symbol, copies a neighbour or accepts a solid, partial or square table',()=>{
    for(const mode of ['seat','disc','arc','frame','solid','square','axis','short','thick']){
      const {sheet,level}=fixture(mode);
      expect(deckPairs(sheet,level),mode).toEqual(none);
    }
  });
  it('rejects openings, other furniture, absent slab and malformed inputs',()=>{
    const {sheet,level,point,line}=fixture();
    const cut=line(-8,40,9,40),q=[point(-27,20),point(-23,20),point(-23,24),point(-27,24)];
    for(const conflict of [{rails:[]},{sliders:[]},{structuralWalls:[]},{doors:[cut]},{posts:[cut]},
      {footprints:[]},{footprints:[...level.footprints!,...level.footprints!]},{chairs:[q]},
      {loungers:[[point(1,2)]]},{sliders:[line(0,NaN,2,0)]}]){
      expect(deckPairs(sheet,{...level,...conflict})).toEqual(none);
    }
    expect(deckPairs({...sheet,pixels:new Uint32Array()},level)).toEqual(none);
    sheet.pixels.fill(0xffffffff);
    expect(deckPairs(sheet,level)).toEqual(none);
  });
});
