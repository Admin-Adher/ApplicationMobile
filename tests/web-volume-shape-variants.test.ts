import {describe,expect,it} from 'vitest';
import {variantsFor} from '../vercel-app/lib/volume-shape-kinds';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {evaluateShapes} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-evaluation';
import {shapeExamples} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';
import type {ShapeKind,ShapeSample} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-store';

const families=[
  ['doorFrames',['hingedDoor','doubleLeafDoor','slidingDoor','pocketDoor','foldingDoor']],
  ['glazingFaces',['fixedWindow','hingedWindow','slidingWindow','frenchDoor','slidingBay']],
  ['wallFaces',['facadeWall','interiorWall','partyWall']],
  ['partitionFaces',['solidPartition','glassPartition','lowPartition']],
  ['stairs',['straightStair','quarterStair','halfStair','angledLandingStair']],
] as const;

function drawing(){
  const width=200,height=200,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const sheet={width,height,pixels};
  const box=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
  const line=(y:number,offsets:number[])=>{
    for(const dy of offsets)for(let x=40;x<160;x++)pixels[(y*2+dy)*width+x]=0xff000000;
    return {a:{x:20,y},b:{x:80,y}};
  };
  for(let y=128;y<180;y++)for(let x=78;x<122;x++)
    if((y-128)%5===0||x===78||x===121)pixels[y*width+x]=0xff000000;
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],footprints:[box(2,2,96,96)],
    structuralWalls:[line(18,[-2,-1,0,1,2]),line(28,[0])],
    sliders:[{...line(44,[-2,1]),panels:4}],doors:[line(55,[-3,-2,2])],
    stairs:[box(39,64,22,26)],stairRuns:[{steps:10,arrival:true,ascent:-1,inferred:true}]};
  const original=structuredClone(level);
  const examples=shapeExamples(sheet,level);
  const index=(family:ShapeKind)=>examples.findIndex(e=>e.sample.kind===family);
  const sample=(family:ShapeKind,kind:ShapeKind):ShapeSample=>({
    kind,values:[...examples[index(family)].sample.values],
  });
  function run(training:ShapeSample[]){
    const result=evaluateShapes({sheet,level,rooms:[],training,locked:false});
    expect(level).toEqual(original);
    expect(result.added).toHaveLength(0);
    expect(result.examples).toEqual(examples);
    return result;
  }
  return {index,sample,run,examples};
}

describe('Architectural subtypes on measured shapes',()=>{
  for(const [family,subtypes] of families){
    it(`recognises each compatible ${family} subtype without changing the measured family`,()=>{
      const {examples,index,sample,run}=drawing();
      const i=index(family);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(examples[i].sample.values).toHaveLength(24);
      for(const subtype of subtypes){
        expect(variantsFor(family).includes(subtype)).toBe(true);
        const result=run([sample(family,subtype)]);
        expect(result.variants[i]).toBe(subtype);
        expect(result.known.includes(i)).toBe(true);
        expect(result.examples[i].sample.kind).toBe(family);
      }
    });
  }

  it('keeps base samples usable and rejects an identical descriptor from an incompatible family',()=>{
    const {index,sample,run,examples}=drawing();
    expect(examples.map(e=>e.sample.kind).sort()).toEqual(families.map(([kind])=>kind).sort());
    const door=index('doorFrames');
    const base=run([sample('doorFrames','doorFrames')]);
    expect(base.known.includes(door)).toBe(true);
    expect(base.variants[door]).toBeUndefined();
    const wrong=run([sample('doorFrames','slidingWindow')]);
    expect(wrong.variants[door]).toBeUndefined();
    expect(wrong.known.includes(door)).toBe(false);
  });

  it('leaves competing door subtypes undecided in either order and preserves an independent stair match',()=>{
    const {index,sample,run}=drawing();
    const a=sample('doorFrames','hingedDoor'),b=sample('doorFrames','foldingDoor');
    const stair=sample('stairs','straightStair');
    for(const training of [[a,b,stair],[stair,b,a]]){
      const result=run(training);
      expect(result.variants[index('doorFrames')]).toBeUndefined();
      expect(result.variants[index('stairs')]).toBe('straightStair');
      expect(result.known.includes(index('stairs'))).toBe(true);
    }
    const cleared=run([]);
    expect(cleared.variants[index('stairs')]).toBeUndefined();
    expect(cleared.known).toHaveLength(0);
  });
});
