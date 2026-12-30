import {describe,expect,it} from 'vitest';
import {doorSpans} from '../vercel-app/app/web/plan-reserve-workspace/volume-doors';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(omit='',vertical=false,reverse=false){
  const width=2000,height=480,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(t:number,d:number)=>300+(vertical?d:t);
  const y=(t:number,d:number)=>220+(vertical?t:d);
  const point=(t:number,d:number)=>({x:(x(t,d)+.5)/20,y:(y(t,d)+.5)/4.8});
  const extent=22;
  for(let t=-70;t<=70;t++)for(let d=-26;d<=26;d++){
    const u=Math.abs(t),v=Math.abs(d);
    const seam=d===0&&omit!=='seam';
    const cross=omit!=='cross'&&(t===0&&v<=12||u>=1&&u<=3&&v===u+1);
    const mitre=d>=2&&d<=9&&u===extent-d&&(t<0||omit!=='mitre');
    const jamb=d>=1&&d<=11&&u>=extent&&u<=extent+7&&(t>0||omit!=='jamb');
    const blocked=omit==='blocked'&&d>0&&d<=11;
    if(seam||cross||mitre||jamb||blocked)pixels[y(t,d)*width+x(t,d)]=0xff111111;
  }
  const ends=reverse?[70,-70]:[-70,70];
  const wall={a:point(ends[0],0),b:point(ends[1],0)};
  const level:VolumeLevel={id:'a',label:'L',width,height,rooms:[],pins:[],structuralWalls:[wall],
    footprints:[[point(-90,-60),point(90,-60),point(90,60),point(-90,60)]]};
  return {sheet:{width,height,pixels},wall,point,level};
}

describe('Cased doorway crossing a floor finish line',()=>{
  it('keeps both jambs and frees the threshold on either axis',()=>{
    for(const vertical of [false,true])for(const reverse of [false,true]){
      const {sheet,level,point}=drawing('',vertical,reverse);
      const {level:updated}=auditVolume(sheet,level);
      expect(updated.doors).toHaveLength(1);
      expect(updated.structuralWalls).toHaveLength(2);
      const door=updated.doors![0];
      expect(door.a.x).toBeCloseTo(point(reverse?22:-22,0).x);
      expect(door.a.y).toBeCloseTo(point(reverse?22:-22,0).y);
      expect(updated.structuralWalls![0].b).toEqual(door.a);
      expect(updated.structuralWalls![1].a).toEqual(door.b);
      expect(auditVolume(sheet,updated).report.repaired).toBe(0);
    }
  });
  it('rejects a plain axis, a one-sided detail, a solid wall or a missing sill',()=>{
    for(const omit of ['cross','mitre','jamb','blocked','seam']){
      const {sheet,wall}=drawing(omit);
      expect(doorSpans(sheet,wall),omit).toEqual([]);
    }
  });
  it('leaves protected lines, floor edges and stairs intact',()=>{
    const {sheet,level,wall,point}=drawing();
    const cut=[point(-6,-4),point(6,-4),point(6,4),point(-6,4)];
    const crossing={a:point(0,-24),b:point(0,24)};
    for(const extra of [{stairs:[cut]},{beds:[cut]},{footprints:[...level.footprints!,cut]},
      {sliders:[crossing]},{structuralWalls:[wall,crossing]}]){
      const result=auditVolume(sheet,{...level,...extra});
      expect(result.level.doors).toBeUndefined();
      expect(result.level.structuralWalls).toContain(wall);
    }
  });
});
