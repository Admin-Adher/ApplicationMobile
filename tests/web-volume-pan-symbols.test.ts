import {describe,expect,it} from 'vitest';
import {livePanSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-pan-symbols';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];

// Synthetic arcs and straight strokes. No vector layer is supplied to the reader.
function drawing(turn=0,omit='',flip=false){
  const width=192,height=160,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function point(x:number,y:number){
    for(let i=0;i<turn;i++)[x,y]=[-y,x];
    return {x:x+width/2,y:y+height/2};
  }
  function mark(x:number,y:number){
    const p=point(x,y);
    pixels[p.x+width*p.y]=0xff000000;
  }
  if(omit!=='wall')for(let x=-38;x<=38;x++)for(let y=-23;y<=-21;y++)mark(x,y);
  for(const sign of [-1,1]){
    const left=sign<0;
    const bidet=left?omit!=='twoPans':omit==='twoBidets';
    if(omit==='missing'&&left)continue;
    for(let i=-11;i<=11;i++)for(let j=0;j<=30;j++){
      const u=i/17,v=j/17,x=Math.abs(u);
      const shell=Math.abs(Math.hypot(u,Math.max(0,v-1.04))-.5)<.05;
      let ink=shell;
      if(bidet){
        const inner=Math.hypot(u,Math.max(0,v-1.04,.75-v));
        if(omit!=='rim'&&Math.abs(inner-.35)<.055)ink=true;
        if(omit!=='tap'&&Math.hypot(x-.28,v-.22)<.077)ink=true;
        if(omit!=='spout'&&x<.07&&v<.66)ink=true;
        if(omit!=='drain'&&Math.hypot(x,v-1.02)<.075)ink=true;
      }else{
        if(omit!=='lid'&&x<.5&&Math.abs(v-.32)<.055)ink=true;
        if(omit!=='hinges'&&Math.hypot(x-.24,v-.25)<.08)ink=true;
      }
      if(ink)mark((flip?-1:1)*sign*15+i,j-20);
    }
  }
  const toPct=(x:number,y:number)=>{
    const p=point(x,y);
    return {x:100*p.x/width,y:100*p.y/height};
  };
  const level:VolumeLevel={id:'a',label:'floor',width,height,pins:[],footprints:[box(2,2,96,96)],
    structuralWalls:[{a:toPct(-38,-22),b:toPct(38,-22)}],
    rooms:[{kind:'room',label:'WC',id:'r',x:50,y:50,polygon:box(10,10,80,80)}]};
  return {sheet:{width,height,pixels},level};
}

describe('Paired live symbols on a raster without prepared fittings',()=>{
  it.each([0,1,2,3])('keeps both backs on the plumbing wall after %d quarter turns',turn=>{
    for(const mirror of [true,false]){
      const {sheet,level}=drawing(turn,'',mirror);
      const items=livePanSymbols(sheet,level);
      expect(items.map(q=>q[0])).toEqual(['bidetBowl','wcBowl']);
      for(const [,ring] of items){
        const [a,b,,d]=ring;
        expect((b[0]-a[0])*(d[1]-a[1])-(b[1]-a[1])*(d[0]-a[0])).toBeGreaterThan(0);
        expect([d[1]-a[1],a[0]-d[0],a[1]-d[1],d[0]-a[0]][turn]).toBeGreaterThan(0);
      }
    }
  });
  it.each(['missing','twoPans','twoBidets','wall','spout','tap','drain','lid','hinges','rim'])(
    'does not infer the missing companion or details (%s)',omit=>{
      const {sheet,level}=drawing(0,omit);
      expect(livePanSymbols(sheet,level)).toEqual([]);
    });
  it('rejects both items when only one is obstructed, or the room is not confirmed',()=>{
    const {sheet,level}=drawing(),room=level.rooms[0];
    const obstacle=box(41,40,2,2);
    for(const changes of [
      {purpose:'ceiling' as const},{footprints:[box(2,2,96,96),obstacle]},
      {doors:[{a:{x:42,y:40},b:{x:42,y:43}}]},{toilets:[obstacle]},
      {rooms:[{...room,label:'Office'}]},{rooms:[{...room,inferred:true as const}]},
      {rooms:[{...room,candidate:true as const}]},{rooms:[room,{...room,id:'b'}]},
      {fittings:[{kind:'wcBowl' as const,room:'WC',ring:obstacle}]},{width:level.height}
    ])expect(livePanSymbols(sheet,{...level,...changes})).toEqual([]);
  });
});
