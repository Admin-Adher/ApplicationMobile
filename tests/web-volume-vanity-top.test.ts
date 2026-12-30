import {describe,expect,it} from 'vitest';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {lightBuffer,vanityTops} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

const rect=(x:number,y:number,w=10,h=6)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const left=rect(20,30),right=rect(36,30);
function project(extra:Partial<VolumeLevel>={},yaw=0,elevation=45){
  const level:VolumeLevel={id:'a',label:'1',width:1000,height:1000,rooms:[],pins:[],
    footprints:[rect(5,5,90,90)],structuralWalls:[],basins:[left,right],...extra};
  return projectVolumes(prepareVolumes([level],'a'),{...initialCamera,yaw,elevation},640,480,'a',false)[0];
}

describe('Illustrative basin supports',()=>{
  it('joins only the aligned pair and keeps the separate hand basin at every camera angle',()=>{
    for(const [yaw,elevation] of [[0,18],[-27,37],[89,60],[154,89.98]]){
      const f=project({basins:[left,right,rect(55,53,6,10)]},yaw,elevation);
      const original=structuredClone(f.basins);
      const tops=vanityTops(f);
      expect(tops).toHaveLength(2);
      const length=([a,b]:typeof left)=>Math.hypot(a.x-b.x,(a.y-b.y)/Math.sin(f.tilt));
      expect(length(tops[0])/length(f.basins[0])).toBeCloseTo(2.84);
      expect(length(tops[1])/length(f.basins[2])).toBeCloseTo(1.24);
      expect(f.basins).toEqual(original);
    }
  });
  it('does not bridge a return, an opening, a WC or a break in the floor',()=>{
    const gap={a:{x:33,y:27},b:{x:33,y:32}};
    for(const extra of [{structuralWalls:[gap]},{openings:[gap]},{toilets:[rect(31,31,4,4)]},
      {footprints:[rect(5,5,90,90),rect(32,32,2,2)]}]){
      const f=project(extra,-42,24);
      expect(vanityTops(f)).toEqual(f.basins);
    }
    expect(vanityTops(project({basins:[],toilets:[left],bidets:[right]}))).toEqual([]);
  });
  it('rejects uncertain pairs, including mixed sizes, long spans and opposite taps',()=>{
    for(const basins of [[left,rect(42,30)],[left,rect(36,30,7,6)],[left,rect(36,32)],
      [left,[...right].reverse()],[left,right,rect(52,30)]]){
      expect(vanityTops(project({basins}))).toHaveLength(basins.length);
    }
  });
  it('supports both ceramics down to the floor without filling their bowls or changing the WC',()=>{
    function render(support:boolean){
      const pixels=new Uint8ClampedArray(128*120*4);
      const mesh=lightBuffer(128,120,pixels,80,Math.PI/4,false,true);
      if(support)mesh.vanity(rect(8,68,70,20));
      mesh.fixture(rect(12,70,24,16),'basins');
      mesh.fixture(rect(50,70,24,16),'basins');
      mesh.fixture(rect(90,64,18,24),'toilets');
      return (x:number,y:number)=>[...pixels.slice(4*(y*128+x),4*(y*128+x+1))];
    }
    const original=render(false),withTop=render(true);
    for(const x of [24,62,99]){
      expect(withTop(x,55)[3]).toBe(255);
      expect(withTop(x,55)).toEqual(original(x,55));
    }
    for(const y of [55,70,82]){
      expect(original(43,y)[3]).toBe(0);
      expect(withTop(43,y)[3]).toBe(255);
    }
  });
});
