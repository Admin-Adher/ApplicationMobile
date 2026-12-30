import {describe,it,expect} from 'vitest';
import {lateralAccess} from '../vercel-app/app/web/plan-reserve-workspace/volume-side-access';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mode='tracks',reversed=false){
  const width=2000,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const at=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const rect=(x:number,y:number,w:number,h:number)=>[at(x,y),at(x+w,y),at(x+w,y+h),at(x,y+h)];
  const wall={a:at(300.5,100.5),b:at(300.5,224.5)};
  if(reversed)[wall.a,wall.b]=[wall.b,wall.a];
  const halls=[{a:at(270.5,224.5),b:at(300.5,224.5)}];
  for(let y=100;y<=224;y++){
    const panel=(y>=150&&y<170&&mode!=='solid')||(y>=150&&mode==='one jamb');
    for(let i=-3;i<=3;i++)if(!panel||mode!=='blank'&&Math.abs(i)===2||mode!=='blank'&&Math.abs(i)===1)
      pixels[y*width+300+i]=0xff090909;
    if(mode==='blocked')for(let k=8;k<15;k++)pixels[y*width+300+k]=0xff050505;
  }
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],structuralWalls:[wall],footprints:[rect(210,30,260,280)],
    rooms:[],basins:[rect(345,145,8,10),rect(345,165,8,10)],baths:[rect(310,119,30,16)]};
  return {sheet:{width,height,pixels},level,wall,halls,at,rect};
}

describe('Opposite a vanity on an independently verified approach',()=>{
  it.each([false,true])('cuts only the thin run between distinct jambs, reversed %s',reverse=>{
    const {sheet,level,halls,wall}=sample('tracks',reverse);
    const {walls,gaps}=lateralAccess(sheet,level,halls);
    expect(gaps).toHaveLength(1);
    expect(walls).toEqual([{a:wall.a,b:gaps[0].a},{a:gaps[0].b,b:wall.b}]);
    expect(Math.abs(gaps[0].a.y-gaps[0].b.y)*5).toBeCloseTo(20);
    const updated={...level,structuralWalls:walls,halls,sideAccess:gaps};
    expect(lateralAccess(sheet,updated,halls).gaps).toHaveLength(0);
    const floors=prepareVolumes([updated],level.id);
    for(const kind of ['halls','sideAccess'] as const){
      const [view]=projectVolumes(floors,initialCamera,900,520,level.id,false,false,{id:level.id,kind,index:0});
      expect(view[kind]).toHaveLength(1);
      expect(view.doors.length+view.passages.length).toBe(0);
    }
  });
  it.each(['solid','one jamb','blank','blocked'])('leaves %s intact',mode=>{
    const {sheet,level,halls}=sample(mode);
    expect(lateralAccess(sheet,level,halls).gaps).toEqual([]);
  });
  it('requires an approach, two aligned fixtures, clear floor and no intervening barrier',()=>{
    const {sheet,level,halls,at,rect}=sample();
    expect(lateralAccess(sheet,level,[]).gaps).toEqual([]);
    for(const patch of [{baths:[]},{basins:level.basins!.slice(0,1)},
      {basins:[...level.basins!,rect(245,150,8,10)]},{stairs:[rect(300,147,10,20)]},
      {doors:[{a:at(294,155),b:at(311,156)}]},
      {footprints:[...level.footprints!,rect(296,150,9,20)]}]){
      expect(lateralAccess(sheet,{...level,...patch},halls).gaps).toEqual([]);
    }
  });
});
