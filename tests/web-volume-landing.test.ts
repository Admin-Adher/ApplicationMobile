import {describe,expect,it} from 'vitest';
import {landingMarks} from '../vercel-app/app/web/plan-reserve-workspace/volume-landing';

function approach(mode='',flip=false){
  const width=2000,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(400.5+(flip?y:x))*100/width,y:(150.5+(flip?x:y))*100/height});
  const door={a:point(0,0),b:point(24,0)};
  const mark={a:point(-1,-14),b:point(mode==='long'?85:25,-14)};
  const walls=[mark,{a:point(-2,-14),b:point(-2,20)},{a:point(26,-14),b:point(26,21)}];
  if(mode==='missing')walls.pop();
  if(mode==='partition')walls.push({a:point(8,-15),b:point(8,0)});
  if(mode==='ambiguous')walls.push({a:point(0,-12),b:point(24,-12)});
  for(let i=-1;i<=25;i++)for(let j=-20;j<=2;j++){
    if((j===-14&&mode!=='no mark')||(mode==='solid'&&j>=-15&&j<=-13)||
       (mode==='double'&&j===-10)||(mode==='clutter'&&j===-7&&i>8)){
      const p=point(i,j);
      pixels[Math.floor(p.y*height/100)*width+Math.floor(p.x*width/100)]=0xff090909;
    }
  }
  return {sheet:{width,height,pixels},walls,door,mark};
}

describe('A thin landing line in front of a verified doorway',()=>{
  it('only removes the independent crossbar, including on a rotated plan',()=>{
    for(const flip of [true,false]){
      const {sheet,walls,door,mark}=approach('',flip);
      expect(landingMarks(sheet,walls,[door])).toEqual([mark]);
      expect(landingMarks(sheet,walls,[{a:door.b,b:door.a}])).toEqual([mark]);
      expect(landingMarks(sheet,walls,[])).toEqual([]);
      expect(landingMarks(sheet,walls.slice(1),[door])).toEqual([]);
    }
  });
  it.each(['missing','long','partition','solid','no mark','double','clutter','ambiguous'])('keeps uncertain geometry (%s)',mode=>{
    const {sheet,walls,door}=approach(mode);
    expect(landingMarks(sheet,walls,[door])).toEqual([]);
  });
});
