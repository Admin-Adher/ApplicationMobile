import {describe,expect,it} from 'vitest';
import {landingEdge} from '../vercel-app/app/web/plan-reserve-workspace/volume-landing-edge';
import {prepareVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(angle=0,mode='clear'){
  const width=800,height=700,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const at=(x:number,y:number)=>({x:(400.5+x*c-y*s)*100/width,y:(350.5+y*c+x*s)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  const rect=(x:number,y:number,u:number,v:number)=>[at(x,y),at(u,y),at(u,v),at(x,v)];
  const label=(x:number,y:number,t:string):[number,number,string]=>[at(x,y).x,at(x,y).y,t];
  const lines=[label(40,-5,'12'),label(40,5,'73.B15.06')];
  const outline=[at(4,110),at(4,3),at(17,3),at(24,7),at(28,14),at(42,17),at(56,9),at(59,-5),
    at(42,-22),at(42,-34),at(42,-75),at(70,-75),at(70,-215),at(4,-215),at(4,-240),at(-135,-240),at(-135,110)];
  const level:VolumeLevel={width,height,id:'one',label:'',pins:[],rooms:[],footprints:[outline],
    structuralWalls:[line(0,-80,0,110),line(68,-197,68,-126)],stairs:[],stairRuns:[]};
  for(let y=-260;y<150;y++)for(let x=-270;x<=260;x++){
    const u=x*c+y*s,v=y*c-x*s;
    const steps=mode!=='missing'&&u>=39&&u<=70&&v>=-196&&v<=-152&&Math.abs(v+195-Math.round((v+195)/6)*6)<1;
    const crossbar=(mode!=='broken'||u<20||u>36)&&u>=0&&u<=70&&Math.abs(v+75)<1.5;
    if(steps||crossbar||mode==='filled'||Math.abs(u)<2&&mode!=='absent')pixels[(350+y)*width+400+x]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,at,lines,line,rect};
}

describe('Exterior landing against a section reference',()=>{
  for(const angle of [0,.28,-.45,Math.PI/2]){
    it('preserves the landing, omits the symbol and counts only visible intervals at '+angle,()=>{
      const {sheet,level,lines,at}=sample(angle);
      const next=landingEdge(sheet,level,lines);
      expect(next.structuralWalls).toEqual(level.structuralWalls!.slice(0,1));
      expect(next.rails).toEqual(level.structuralWalls!.slice(1));
      expect(next.stairRuns).toEqual([{steps:7}]);
      expect(next.footprints![0]).toHaveLength(10);
      expect(next.footprints![0].at(-1)!.x).toBeCloseTo(at(4,-75).x);
      expect(next.footprints![0].at(-1)!.y).toBeCloseTo(at(4,-75).y);
      expect(prepareVolumes([next],next.id)[0].footprints).toHaveLength(1);
      expect(landingEdge(sheet,next,lines)).toBe(next);
      expect(level.footprints![0]).toHaveLength(17);
    });
  }
  it('requires a paired reference, steps, a clear exterior and a continuous printed edge',()=>{
    for(const mode of ['missing','broken','filled','absent']){
      const {level,sheet,lines}=sample(0,mode);
      expect(landingEdge(sheet,level,lines)).toBe(level);
    }
    const {sheet,level,lines}=sample();
    expect(landingEdge(sheet,level,lines.slice(0,1))).toBe(level);
  });
  it('preserves other accesses, furniture, existing stairs and slab rings',()=>{
    const {sheet,level,lines,line,rect}=sample();
    const item=rect(15,-40,30,-20);
    for(const extra of [{doors:[line(10,-16,16,-14)]},{beds:[item]},{stairs:[item]},
      {footprints:[...level.footprints!,item]}]){
      const other={...level,...extra};
      expect(landingEdge(sheet,other,lines)).toBe(other);
    }
  });
});
