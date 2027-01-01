import {describe,it,expect} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {prepareVolumes,projectVolumes,initialCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fixtureFinishes} from '../vercel-app/app/web/plan-reserve-workspace/volume-fixture-finishes';
import {courtyardSuite} from '../vercel-app/app/web/plan-reserve-workspace/volume-courtyard-suite';

const rect=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const q=rect(10,10,75,70);
const base:VolumeLevel={id:'synthetic',width:1200,height:800,label:'',pins:[],rooms:[],
  structuralWalls:[{a:q[0],b:q[1]}],footprints:[q],doors:[],beds:[],nightstands:[],consoles:[],
  fittings:[],baths:[],basins:[],insetCounters:[],kitchens:[{top:rect(20,30,7.84,3.25),sink:rect(20,30,1,1),hob:rect(24,30,1,1),seats:[]}]};
describe('Courtyard recognition and local finishes',()=>{
  it('does not complete a floor from an island and a blank scan',()=>{
    const pixels=new Uint32Array(960000).fill(0xffffffff);
    expect(courtyardSuite({width:1200,height:800,pixels},base)).toBe(base);
  });
  it('preserves independent room finishes when substituting a measured boundary',()=>{
    const unrelated=rect(1,1,5,4),measured=rect(20,22,10,7);
    const out=fixtureFinishes({...base,bathInsets:[unrelated,rect(18,19,14,12)],
      measuredFloors:{outline:q,patches:[{finish:'closet',points:measured}]}});
    expect(out).toEqual([{finish:'bath',points:unrelated},{finish:'closet',points:measured}]);
  });
  it('projects the grille and cut track separately from windows and doors',()=>{
    const l={...base,ventGrilles:[rect(12,13,1,4)],sliders:[{a:q[1],b:q[2],frameCut:true,panels:4,widthPct:.2}]};
    const floors=prepareVolumes([l],l.id);
    for(const yaw of [-30,125]){
      const [view]=projectVolumes(floors,{...initialCamera,yaw},725,520,l.id,false,false);
      expect(view.ventGrilles?.[0]).toHaveLength(4);
      expect(view.openings).toHaveLength(0);
      expect(view.sliders[0].frameCut).toBe(true);
      expect(view.doors).toHaveLength(0);
    }
  });
});
