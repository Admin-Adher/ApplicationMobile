import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {initialCamera,prepareVolumes,projectVolumes} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {terraceBasins} from '../vercel-app/app/web/plan-reserve-workspace/volume-terrace-basins';

const rect=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const slab=rect(2,2,90,90);
const base:VolumeLevel={id:'synthetic',width:2000,height:1000,label:'',pins:[],rooms:[],
  structuralWalls:[{a:slab[0],b:slab[1]}],footprints:[slab],doors:[],beds:Array(12).fill(rect(5,5,1,1)),
  sliders:[{a:{x:25,y:30},b:{x:25+147.74/20,y:30},panels:4}],
  measuredFloors:{outline:slab,patches:[]},kitchens:Array(3).fill({top:rect(10,12,2,1),sink:rect(11,12,1,1),seats:[]})};
function synthetic(divider:boolean,dashed:boolean){
  const pixels=new Uint32Array(2000000).fill(0xffffffff);
  function stroke(u:number,v:number,x:number,y:number,dash=false){
    for(let i=0;i<Math.max(x-u,y-v);i++)if(!dash||i%12<6)pixels[(300+v+(x===u?i:0))*2000+500+u+(v===y?i:0)]=0xff000000;
  }
  stroke(0,-4,148,-4);stroke(0,3,148,3);
  stroke(6,83,142,83);stroke(6,149,142,149);stroke(6,83,6,149);stroke(142,83,142,149);
  if(divider)stroke(113,83,113,149);
  if(dashed)for(const d of [0,3]){
    for(const a of [3+d,53-d])stroke(a,15+d,a,65-d,true);
    for(const b of [15+d,65-d])stroke(3+d,b,53-d,b,true);
  }
  return {pixels,width:2000,height:1000};
}
describe('Staggered terrace fronts',()=>{
  it('does not turn a dashed area or an ordinary rectangle into a pool',()=>{
    expect(terraceBasins(synthetic(false,true),base)).toBe(base);
  });
  it('does not invent a buried room or fittings on a plain deck',()=>{
    const l=terraceBasins(synthetic(true,false),base);
    expect(l.terracePools).toHaveLength(1);expect(l.plantRoomsBelow).toHaveLength(0);expect(l.poolFittings).toHaveLength(0);
  });
  it('leaves the slab intact and projects the room separately from the water',()=>{
    const scan=synthetic(true,true),l=terraceBasins(scan,base);
    expect(l.footprints).toEqual(base.footprints);expect(l.plantRoomsBelow).toHaveLength(1);
    expect(terraceBasins(scan,l)).toBe(l);
    const floors=prepareVolumes([l],l.id);
    for(const yaw of [-40,145]){
      const [v]=projectVolumes(floors,{...initialCamera,yaw},725,520,l.id,false,false);
      expect(v.terracePools).toHaveLength(1);expect(v.poolShelves).toHaveLength(1);
      expect(v.plantRoomsBelow).toHaveLength(1);expect(v.footprints).toHaveLength(1);
    }
  });
});
