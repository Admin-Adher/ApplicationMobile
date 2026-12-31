import {describe,expect,it} from 'vitest';
import type {Interior} from '../lib/copilot/plan-intelligence';
import {prepareVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {recoverTerraces} from '../vercel-app/app/web/plan-reserve-workspace/volume-recess-terrace';

function scene(angle=0,mode='clear'){
  const width=800,height=700,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),w=96,d=52;
  const at=(x:number,y:number)=>({x:(400.5+x*c-y*s)*100/width,y:(300.5+y*c+x*s)*100/height});
  const rect=(x:number,y:number,u:number,v:number)=>[at(x,y),at(u,y),at(u,v),at(x,v)];
  const line=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  for(let y=-150;y<height/2;y++)for(let x=-150;x<=150;x++){
    const u=x*c+y*s,v=y*c-x*s;
    const edge=(u>=-7&&u<=w+7&&(v>=-7.9&&v<=-.8||v>=d-.7&&v<=d+5))||
      (v>=-7&&v<=d+4&&(u>=-6&&u<=1||u>=w-1&&u<=w+5));
    if((mode==='break'&&u<0&&v>8&&v<25)||(mode==='blank'&&v<0))continue;
    if(edge||mode==='filled')pixels[(y+300)*width+400+x]=0xff000000;
  }
  const level:VolumeLevel={width,height,id:'one',label:'',pins:[],rooms:[],
    footprints:[rect(-40,-132,131,0)],structuralWalls:[line(-2,-2,w+2,-2)]};
  const areas:Interior[]=[{...at(35,25),clue:'closed',terrace:true,polygon:rect(0,0,w,d)},
    {...at(38,25),clue:'closed',terrace:true,supplement:true,polygon:rect(1,1,w-1,d-1)}];
  return {sheet:{width,height,pixels},level,areas,rect,line};
}

describe('Observed exterior recesses',()=>{
  for(const angle of [0,.13,.5,Math.PI/2]){
    it('splices one supported recess, preserves a solid threshold and stops after one pass '+angle,()=>{
      const {sheet,level,areas}=scene(angle);
      const next=recoverTerraces(sheet,level,areas);
      expect(next.decks).toHaveLength(1);
      expect(next.footprints).toHaveLength(1);
      expect(next.structuralWalls).toBe(level.structuralWalls);
      expect(next.sliders).toBeUndefined();
      expect(next.rooms).toBe(level.rooms);
      expect(level.footprints![0]).toHaveLength(4);
      expect(prepareVolumes([next],next.id)[0].decks).toHaveLength(1);
      expect(recoverTerraces(sheet,next,areas)).toBe(next);
    });
  }
  it('refuses incomplete sides, a missing threshold and a full hatch',()=>{
    for(const mode of ['break','blank','filled']){
      const {sheet,level,areas}=scene(0,mode);
      expect(recoverTerraces(sheet,level,areas)).toBe(level);
    }
  });
  it('preserves passages, objects, existing slabs, courtyards and an adjacent roof',()=>{
    const {sheet,level,areas,rect,line}=scene();
    const obstacle=rect(9,8,55,38);
    for(const item of [{passages:[line(8,50,53,50)]},{stairs:[obstacle]},{roofPatches:[obstacle]},
      {footprints:[...level.footprints!,obstacle]},{footprints:[rect(-75,-185,182,117),level.footprints![0].slice().reverse()]}]){
      const other={...level,...item};
      expect(recoverTerraces(sheet,other,areas)).toBe(other);
    }
  });
  it('does not use a single contour, a fragment or a mismatched sheet',()=>{
    const {sheet,level,areas}=scene();
    expect(recoverTerraces(sheet,level,[areas[0]])).toBe(level);
    expect(recoverTerraces(sheet,level,[areas[0],{...areas[1],fragment:true}])).toBe(level);
    expect(recoverTerraces({...sheet,width:7},level,areas)).toBe(level);
  });
});
