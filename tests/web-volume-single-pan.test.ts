import {describe,expect,it} from 'vitest';
import {singlePanSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-single-pan';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];

function drawing(turn=0,omit='',compact=false){
  const width=140,height=140,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function point(u:number,v:number){
    for(let i=0;i<turn;i++)[u,v]=[-v,u];
    return {x:70+u,y:64+v};
  }
  function mark(x:number,y:number){
    const p=point(x,y);
    pixels[p.y*width+p.x]=0xff000000;
  }
  const gap=compact?2:5;
  for(let u=-34;u<=34;u++){
    if(omit!=='wall')for(let j=0;j<3;j++)mark(u,-gap-j);
    if(Math.abs(u)>7)continue;
    if(omit!=='lid')mark(u,0);
    if(omit!=='hinges'&&Math.abs(u)===3)mark(u,-1);
    if(omit==='rectangle')mark(u,18);
    else mark(u,11+Math.round(Math.sqrt(49-u*u)));
  }
  for(const sign of [-1,1])for(let v=0;v<=18;v++){
    const u=omit==='rectangle'?7:Math.round(Math.sqrt(49-Math.max(0,v-11)**2));
    mark(sign*u,v);
  }
  if(omit==='drain')mark(0,11);
  if(omit==='second')for(let i=-5;i<=5;i++)for(let j=-7;j<=7;j++){
    if(Math.abs(i)===5||Math.abs(j)===7)mark(i+26,j+9);
  }
  const pct=(u:number,v:number)=>{
    const p=point(u,v);
    return {x:p.x*100/width,y:p.y*100/height};
  };
  const level:VolumeLevel={id:'a',label:'floor',width,height,pins:[],footprints:[box(2,2,96,96)],
    structuralWalls:[{a:pct(-34,-gap-1),b:pct(34,-gap-1)}],
    rooms:[{kind:'room',label:'WC',id:'r',x:50,y:50,polygon:box(10,10,80,80)}]};
  return {sheet:{width,height,pixels},level};
}

describe('Isolated toilet on a matching raster',()=>{
  it.each([0,1,2,3])('places the observed hinge side against the wall after %d quarter turns',turn=>{
    for(const compact of [false,true]){
      const {sheet,level}=drawing(turn,'',compact);
      const items=singlePanSymbols(sheet,level);
      expect(items.map(q=>q[0])).toEqual(['wcBowl']);
      const [a,b,,d]=items[0][1];
      expect((b[0]-a[0])*(d[1]-a[1])-(b[1]-a[1])*(d[0]-a[0])).toBeGreaterThan(0);
      expect([d[1]-a[1],a[0]-d[0],a[1]-d[1],d[0]-a[0]][turn]).toBeGreaterThan(0);
    }
  });
  it.each(['wall','hinges','lid','drain','rectangle','second'])('rejects ambiguous or incomplete marks (%s)',omit=>{
    const {sheet,level}=drawing(0,omit);
    expect(singlePanSymbols(sheet,level)).toEqual([]);
  });
  it('requires an unambiguous owner, wall, intact floor and unoccupied space',()=>{
    const {sheet,level}=drawing(),r=level.rooms[0],q=box(48,50,3,3);
    for(const changes of [
      {purpose:'ceiling' as const},{rooms:[{...r,label:'Kitchen'}]},{rooms:[{...r,candidate:true as const}]},
      {rooms:[{...r,inferred:true as const}]},{rooms:[r,{...r,id:'b'}]},{structuralWalls:[]},
      {structuralWalls:[{a:{x:20,y:14},b:{x:80,y:14}}]},{footprints:[box(2,2,96,96),q]},
      {doors:[{a:q[0],b:q[1]}]},{toilets:[q]},{fittings:[{kind:'wcBowl' as const,room:'WC',ring:q}]},
      {width:180},
    ])expect(singlePanSymbols(sheet,{...level,...changes})).toEqual([]);
  });
});

