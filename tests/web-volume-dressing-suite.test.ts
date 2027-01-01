import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {dressingSuite} from '../vercel-app/app/web/plan-reserve-workspace/volume-dressing-suite';

function example(mirror=1){
  const width=1600,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(800.5+mirror*x)/16,y:(200.5+y)/8});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(l,b),p(r,b),p(r,t)];
  const edge=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const fill=(x:number,y:number,r:number,b:number,color=0xff000000)=>{
    for(let i=x;i<=r;i++)for(let j=y;j<=b;j++)pixels[(200+j)*width+800+mirror*i]=color;
  };
  for(const y of [8,29,50,71,91])fill(-104,y,-89,y);
  fill(-89,8,-89,91);fill(-108,47,-98,57);fill(-62,46,-53,79);
  fill(-6,163,4,172);fill(-7,46,3,52);
  for(const y of [108,169])fill(-16,y-3,-9,y+3);
  for(const y of [4,7,92,95])fill(-104,y,-49,y);
  for(const y of [34,37,46,79])fill(-63,y,-49,y);
  fill(-49,45,-49,80);fill(-102,60,-102,221);fill(-6,97,-6,230);
  fill(-17,164,-17,219);fill(-16,219,-8,219);fill(-104,229,-6,235);
  const base:VolumeLevel={id:'synthetic',width,height,rooms:[],pins:[],label:'',
    openings:[{...edge(1,74,1,87),casement:true}],doors:[edge(-108,-19,-108,0),edge(-39,-1,-24,-1),edge(-39,45,-24,45)],
    slidingAccess:[edge(-46,5,-46,34)],serviceVoids:[rect(.7,0,4.4,74)],
    footprints:[[p(-140,-50),p(5,-50),p(5,86),p(5,129),p(-4,129),p(-4,93),p(-45,93),p(-45,96),p(-8,96),p(-8,236),p(-6,236),p(-6,280),p(-140,280)],
      [p(-85,3),p(-63,3),p(-63,6),p(-49,6),p(-49,45),p(-63,45),p(-63,49),p(-63,79),p(-49,79),p(-49,94),p(-64,94),p(-64,96),p(-87,96),p(-87,92),p(-103,92),p(-103,46),p(-103,7),p(-85,7)]],
    beds:[rect(-9,119,-52,158)],nightstands:[rect(-9,103,-17,113),rect(-9,164,-17,174)],consoles:[rect(-101,95,-91,221)],
    fittings:[{kind:'vanityDouble',room:'',ring:rect(0,0,-13,43.2)},{kind:'bathTub',room:'',ring:rect(-4,89,-44,69)}],
    structuralWalls:[edge(-108,0,-108,221),edge(-105,208,-105,237),edge(-109,234,-3,234),
      edge(-50,92,0,92),edge(-47,55,-47,96),edge(-63,45,-49,45),edge(0,87,0,108),edge(-47,46,-47,74),
      edge(-47,34,-47,43),edge(-47,0,-47,5),edge(-5,105,-5,174),edge(-101,96,-101,223)]};
  return {sheet:{width,height,pixels},base,p,edge,fill,rect};
}

describe('Dressing with a notched wardrobe and a long illuminated bedside',()=>{
  for(const sign of [-1,1])it('restores only the false cut and leaves the door stops clear, mirror '+sign,()=>{
    const {sheet,base,p}=example(sign),out=dressingSuite(sheet,base);
    expect(out.footprints).toHaveLength(1);
    expect(out.wardrobes).toHaveLength(4);
    expect(out.sliders).toHaveLength(1);
    expect(out.slidingAccess).toHaveLength(3);
    expect(out.bedsideLights).toHaveLength(2);
    expect(out.bedsideShelves![0][1].y).toBeCloseTo(p(-17,219.2).y,8);
    expect(out.beds![0][0].x).toBeCloseTo(p(-7.45,118).x,8);
    expect(out.wardrobes![1][2].x).toBeCloseTo(p(-97.3,50).x,8);
    expect(out.structuralWalls!.every(w=>w.widthPct!<1)).toBe(true);
    expect(out.doors![1]).toBe(base.doors![1]);
    expect(out.doors![2]).toBe(base.doors![2]);
    expect(dressingSuite(sheet,out)).toBe(out);
    expect(base.footprints).toHaveLength(2);
  });
  for(const obstacle of ['lamp','extra door','opening','front','stairs','courtyard','slab'])it('rejects '+obstacle,()=>{
    const {base,sheet,fill,edge,rect}=example();
    if(obstacle==='lamp')fill(-18,165,-8,174,0xffffffff);
    if(obstacle==='front')fill(-105,27,-88,31,0xffffffff);
    if(obstacle==='extra door')base.doors!.push(edge(-100,55,-90,55));
    if(obstacle==='opening')base.openings!.push(edge(-3,160,-3,176));
    if(obstacle==='stairs')base.stairs=[rect(-103,45,-90,65)];
    if(obstacle==='courtyard')base.footprints![1]=rect(-98,5,-50,95);
    if(obstacle==='slab')base.footprints!.shift();
    expect(dressingSuite(sheet,base)).toBe(base);
  });
});
