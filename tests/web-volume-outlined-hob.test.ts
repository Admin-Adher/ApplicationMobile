import {describe,expect,it} from 'vitest';
import {shapeExamples,shapeMatcher} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';
import {initialCamera,prepareVolumes,projectVolumes} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {traceOutdoor} from '../vercel-app/app/web/plan-reserve-workspace/volume-outdoor';

type Variant='grate'|'outline'|'section'|'panels'|'plain'|'no frame'|'no core'|'no corner'|'no sink'|'no stool';
const slab=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
function drawing(variant:Variant,angle=0,sign=1){
  const width=320,height=260,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  for(let y=45;y<215;y++)for(let x=75;x<245;x++){
    const u=((x+.5-160)*c+(y+.5-130)*s)*sign/22,v=((y+.5-130)*c-(x+.5-160)*s)/22;
    const rim=(a:number,b:number,w:number,h:number)=>Math.abs(Math.max(Math.abs(u-a)-w,Math.abs(v-b)-h))<.037;
    let mark=rim(0,.3,2.38,.66);
    if(Math.abs(u)<2.38&&Math.abs(v-.3)<.66&&Math.abs((u+v)*4-Math.round((u+v)*4))<.135)mark=true;
    if(Math.abs(u-1.77)<.54&&Math.abs(v)<.32){
      mark=variant!=='no sink'&&(rim(1.77,0,.49,.27)||Math.abs(u-1.77)<.04||Math.hypot(Math.abs(u-1.77)-.24,v)<.087);
    }
    for(const d of [1,-1])for(const offset of [1.22,1.87]){
      if(variant==='no stool'&&d===1&&offset>1.3)continue;
      if(rim(-offset,.3+d*.93,.23,.19))mark=true;
    }
    const a=Math.abs(u+.07),b=Math.abs(v);
    if(a<.61&&b<.39){
      const corner=a>.19&&Math.abs(b-.15-(a-.19)*.54)<.034;
      mark=(variant!=='no frame'&&rim(-.07,0,.58,.36))||
        (variant!=='panels'&&variant!=='no core'&&rim(-.07,0,.19,.15))||
        (variant!=='panels'&&variant!=='plain'&&!(variant==='no corner'&&u>0&&v<0)&&corner);
    }
    if((variant==='section'||variant==='panels')&&a<.04)mark=true;
    if(variant==='grate'&&a<.61&&b<.39)mark=Math.abs(u)<.5&&b<.29;
    if(mark)pixels[y*width+x]=0xff000000;
  }
  const sheet={width,height,pixels};
  const items=traceOutdoor(sheet,[],[],[slab]).kitchens??[];
  return {sheet,level:{id:'s',label:'',width,height,rooms:[],pins:[],structuralWalls:[],footprints:[slab],kitchens:items}};
}
function kitchens(variant:Variant,angle=0,sign=1){
  return drawing(variant,angle,sign).level.kitchens;
}

describe('outlined cooktop on a kitchen island',()=>{
  it('measures both frames and four diagonals with or without a section line',()=>{
    for(const angle of [0,.15,Math.PI/2])for(const sign of [-1,1])for(const variant of ['outline','section'] as const){
      const groups=kitchens(variant,angle,sign);
      expect(groups).toHaveLength(1);
      expect(groups[0].seats).toHaveLength(4);
      expect(groups[0].hobStyle).toBe('outlined');
      expect(groups[0].hob).toHaveLength(4);
      for(const point of groups[0].hob??[]){
        const x=point.x*3.2-160,y=point.y*2.6-130;
        const a=Math.abs((x*Math.cos(angle)+y*Math.sin(angle))*sign+.07*22);
        const b=Math.abs(y*Math.cos(angle)-x*Math.sin(angle));
        expect(Math.max(Math.abs(a-.58*22),Math.abs(b-.36*22))<2).toBe(true);
      }
    }
  });
  it('does not promote panel divisions, plain frames or incomplete symbols',()=>{
    for(const variant of ['panels','plain','no frame','no core','no corner'] as const){
      const groups=kitchens(variant);
      expect(groups).toHaveLength(1);
      expect(groups[0].hob).toBeUndefined();
      expect(groups[0].hobStyle).toBeUndefined();
    }
  });
  it('requires an independently confirmed island',()=>{
    expect(kitchens('no sink')).toHaveLength(0);
    expect(kitchens('no stool')).toHaveLength(0);
  });
});

describe('Different cooktop symbols in the same family',()=>{
  it('preserves both descriptors and styles through classification and projection',()=>{
    const samples=(['grate','outline'] as const).map(style=>{
      const {sheet,level}=drawing(style);
      const samples=shapeExamples(sheet,level).filter(e=>e.sample.kind==='cooktops');
      expect(samples).toHaveLength(1);
      const [scene]=projectVolumes(prepareVolumes([level],'s'),initialCamera,600,400,'s',false,false);
      expect(scene.kitchens).toHaveLength(1);
      expect(scene.kitchens[0].hob).toHaveLength(4);
      expect(scene.kitchens[0].hobStyle).toBe(style==='outline'?'outlined':undefined);
      return samples[0].sample;
    });
    expect(samples[0].values).not.toEqual(samples[1].values);
    const matcher=shapeMatcher(samples);
    for(const sample of samples)expect(matcher.matches('cooktops',sample.values)).toBe(true);
    const {sheet,level}=drawing('panels');
    expect(shapeExamples(sheet,level).filter(e=>e.sample.kind==='cooktops')).toHaveLength(0);
  });
});
