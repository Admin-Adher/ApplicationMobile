import {describe,expect,it} from 'vitest';
import {doorSpans} from '../vercel-app/app/web/plan-reserve-workspace/volume-doors';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import {prepareVolumes,projectVolumes,initialCamera,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function symbol(angle=0,mode='door'){
  const width=1600,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const pt=(t:number,d:number)=>({x:(400.5+c*t-s*d)*100/width,y:(200.5+s*t+c*d)*100/height});
  const wall={a:pt(-25,0),b:pt(62,0)};
  for(let col=300;col<500;col++)for(let row=100;row<300;row++){
    const t=(col-400)*c+(row-200)*s,d=(row-200)*c-(col-400)*s;
    const theta=Math.atan2(t,d),r=Math.hypot(t,d);
    const jamb=Math.abs(t-18)<1.1&&d>0&&d<=10.5;
    const leaf=Math.abs(t)<.95&&d>0&&d<=18.5;
    const stroke=Math.abs(d)<1.4;
    const arc=theta>0&&theta<1.6&&Math.abs(r-18)<.75&&
      (theta<.36||theta>.55&&theta<.98||theta>1.21);
    if((mode!=='leaf'&&leaf)||(mode!=='arc'&&arc)||(mode!=='jamb'&&jamb)||stroke)pixels[row*width+col]=0xff171717;
  }
  const level:VolumeLevel={id:'a',label:'L',width,height,rooms:[],pins:[],structuralWalls:[wall],
    footprints:[[pt(-50,-45),pt(85,-45),pt(85,65),pt(-50,65)]]};
  return {sheet:{width,height,pixels},wall,level,pt};
}
describe('Interior doors hidden by a continuous stroke',()=>{
  it.each([0,.28,-.45,Math.PI/2])('opens just the measured passage in either direction at angle %s',angle=>{
    const {sheet,wall,level}=symbol(angle);
    for(const segment of [wall,{a:wall.b,b:wall.a}]){
      const source={...level,structuralWalls:[segment]};
      const found=doorSpans(sheet,segment);
      expect(found).toHaveLength(1);
      expect((found[0].hi-found[0].lo)*87).toBeCloseTo(18,-1);
      const out=auditVolume(sheet,source);
      expect(out.report.issues).toEqual([{kind:'door',status:'corrected',count:1}]);
      expect(out.level.structuralWalls).toHaveLength(2);
      expect(out.level.structuralWalls![0].a).toEqual(segment.a);
      expect(out.level.structuralWalls![1].b).toEqual(segment.b);
      expect(out.level.doors).toEqual([{a:out.level.structuralWalls![0].b,b:out.level.structuralWalls![1].a}]);
      expect(source.structuralWalls).toEqual([segment]);
      expect(auditVolume(sheet,out.level).report.repaired).toBe(0);
      const floor=prepareVolumes([out.level],'a');
      const [view]=projectVolumes(floor,initialCamera,550,340,'a',false);
      expect(view.doors).toHaveLength(1);
      expect(view.openings).toHaveLength(0);
    }
  });
  it.each(['arc','leaf','jamb'])('keeps an ambiguous stroke without the %s',part=>{
    const {sheet,level}=symbol(0,part);
    const out=auditVolume(sheet,level);
    expect(out.level).toBe(level);
    expect(out.report.repaired).toEqual(0);
  });
  it('preserves both external and courtyard boundaries and the floor of a staircase',()=>{
    const {level,pt,sheet}=symbol();
    for(const extra of [
      {footprints:[[pt(-50,0),pt(85,0),pt(85,65),pt(-50,65)]]},
      {footprints:[...level.footprints!,[pt(7,-4),pt(7,-2),pt(10,-2),pt(10,-4)]]},
      {stairs:[[pt(4,1),pt(14,1),pt(14,45),pt(4,45)]]},
    ]){
      const source={...level,...extra};
      expect(auditVolume(sheet,source).level).toBe(source);
    }
  });
  it('reports the site without cutting when a conflicting interpretation is flagged',()=>{
    const {sheet,level}=symbol();
    const out=auditVolume(sheet,level,{watch:['door']});
    expect(out.level).toBe(level);
    expect(out.report.issues).toEqual([{kind:'door',status:'review',count:1}]);
    expect(out.report.sites?.[0].kind).toBe('door');
    expect(auditVolume(sheet,level,{conservative:true}).level).toBe(level);
  });
  it('does not draw a glazed pane or a solid wall over the threshold',()=>{
    const pixels=new Uint8ClampedArray(100*100*4);
    const mesh=lightBuffer(100,100,pixels,30,Math.PI/4,false,true);
    mesh.doorway({x:20,y:60},{x:70,y:60},6);
    mesh.finish();
    expect(pixels[4*(48*100+45)+3]).toBe(0);
    expect(pixels[4*(48*100+22)+3]).toBe(255);
    expect(pixels[4*(60*100+45)+3]).toBe(255);
  });
});
